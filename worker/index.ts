/** Single Cloudflare Worker entry point for pages, APIs, webhooks, queues and cron. */
import handler from "vinext/server/app-router-entry";
import { AuthConfigurationError, createAuth, getUmiSession } from "./auth";
import { handlePrivateApi } from "./api";
import {
  handleIntegrationHttp,
  processIntegrationBatch,
  runScheduledMaintenance,
} from "./integration-router";
import type { IntegrationEvent } from "./integration-events";

export { ContainerProxy } from "@cloudflare/containers";
export { BaileysBridgeContainer } from "./baileys-container";

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: message, code }, { status });
}

function configuredOrigin(request: Request, env: Env): string {
  const configured = env.APP_BASE_URL?.trim();
  if (!configured) return new URL(request.url).origin;
  try {
    return new URL(configured).origin;
  } catch {
    return new URL(request.url).origin;
  }
}

function rejectsCrossSiteMutation(request: Request, env: Env): boolean {
  if (["GET", "HEAD", "OPTIONS"].includes(request.method)) return false;
  const origin = request.headers.get("origin");
  return Boolean(origin && origin !== configuredOrigin(request, env));
}

function isPrivateAppPath(path: string): boolean {
  return path === "/app" || (path.startsWith("/app/") && !/\.[a-z0-9]+$/iu.test(path));
}

function isAdminAppPath(path: string): boolean {
  return path === "/app/admin" || path.startsWith("/app/admin/");
}

async function isOnboarded(env: Env, userId: string): Promise<boolean> {
  if (!env.DB) return false;
  const row = await env.DB.prepare(
    "SELECT b.onboarded_at AS onboarded_at FROM bots b JOIN workspaces w ON w.id = b.workspace_id WHERE w.owner_id = ?1 LIMIT 1",
  ).bind(userId).first<{ onboarded_at: number | null }>();
  return Boolean(row?.onboarded_at);
}

function secureResponse(response: Response, request: Request, env: Env): Response {
  const headers = new Headers(response.headers);
  const path = new URL(request.url).pathname;
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  headers.set("content-security-policy", "base-uri 'self'; frame-ancestors 'none'; object-src 'none'");
  if (new URL(request.url).protocol === "https:" && env.ENVIRONMENT === "production") {
    headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  }
  if (path.startsWith("/api/") || path.startsWith("/webhooks/") || isPrivateAppPath(path)) {
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex, nofollow");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);

  try {
    if (rejectsCrossSiteMutation(request, env)) {
      return secureResponse(jsonError(403, "ORIGIN_REJECTED", "Origem não autorizada."), request, env);
    }

    if (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/")) {
      const response = await createAuth(env, request.url).handler(request);
      return secureResponse(response, request, env);
    }

    const integrationResponse = await handleIntegrationHttp(request, env);
    if (integrationResponse) return secureResponse(integrationResponse, request, env);

    const privateResponse = await handlePrivateApi(request, env);
    if (privateResponse) return secureResponse(privateResponse, request, env);

    if (isPrivateAppPath(url.pathname)) {
      const session = await getUmiSession(request, env);
      if (!session) {
        const login = new URL("/login", url);
        login.searchParams.set("callbackURL", `${url.pathname}${url.search}`);
        return secureResponse(Response.redirect(login, 302), request, env);
      }
      if (isAdminAppPath(url.pathname) && !session.isSuper) {
        return secureResponse(Response.redirect(new URL("/app", url), 302), request, env);
      }
      if (!session.isSuper) {
        const onboarded = await isOnboarded(env, session.userId);
        if (!onboarded && url.pathname !== "/app/onboarding") {
          return secureResponse(Response.redirect(new URL("/app/onboarding", url), 302), request, env);
        }
        if (onboarded && url.pathname === "/app/onboarding") {
          return secureResponse(Response.redirect(new URL("/app", url), 302), request, env);
        }
      }
    }

    return secureResponse(await handler.fetch(request, env, ctx), request, env);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      console.error(JSON.stringify({ event: "auth_configuration_error" }));
      return secureResponse(
        jsonError(503, "AUTH_NOT_CONFIGURED", "A autenticação não está configurada neste ambiente."),
        request,
        env,
      );
    }
    console.error(JSON.stringify({ event: "request_failed", path: url.pathname }));
    return secureResponse(jsonError(500, "INTERNAL_ERROR", "Não foi possível concluir a solicitação."), request, env);
  }
}

const worker = {
  fetch,
  async queue(batch: MessageBatch<IntegrationEvent>, env: Env): Promise<void> {
    await processIntegrationBatch(batch, env);
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runScheduledMaintenance(env));
  },
} satisfies ExportedHandler<Env, IntegrationEvent>;

export default worker;
