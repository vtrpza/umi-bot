import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../db/schema";
import { isSuperUser } from "./access";

const SESSION_SECONDS = 60 * 60 * 24 * 7;

export class AuthConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigurationError";
  }
}

function required(value: string | undefined, name: string): string {
  const normalized = value?.trim();
  if (!normalized) throw new AuthConfigurationError(`${name} não está configurado.`);
  return normalized;
}

export function createAuth(env: Env, requestURL?: string) {
  if (!env.DB) throw new AuthConfigurationError("O binding D1 DB não está configurado.");

  const configuredBaseURL = env.APP_BASE_URL?.trim();
  if (!configuredBaseURL && env.ENVIRONMENT === "production") {
    throw new AuthConfigurationError("APP_BASE_URL não está configurado.");
  }
  const baseURL = (configuredBaseURL || (requestURL ? new URL(requestURL).origin : "")).replace(/\/$/, "");
  if (!baseURL) throw new AuthConfigurationError("APP_BASE_URL não está configurado.");
  const base = new URL(baseURL);
  if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") {
    throw new AuthConfigurationError("APP_BASE_URL precisa usar HTTPS.");
  }

  return betterAuth({
    appName: "Umi",
    baseURL,
    basePath: "/api/auth",
    secret: required(env.BETTER_AUTH_SECRET, "BETTER_AUTH_SECRET"),
    trustedOrigins: [base.origin],
    database: drizzleAdapter(drizzle(env.DB, { schema }), {
      provider: "sqlite",
      schema,
      transaction: false,
    }),
    socialProviders: {
      google: {
        clientId: required(env.GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID"),
        clientSecret: required(env.GOOGLE_CLIENT_SECRET, "GOOGLE_CLIENT_SECRET"),
      },
    },
    session: {
      expiresIn: SESSION_SECONDS,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    advanced: {
      useSecureCookies: false,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
      },
      cookies: {
        session_token: {
          name: "__Host-umi_session",
          attributes: {
            httpOnly: true,
            secure: true,
            sameSite: "lax",
            path: "/",
          },
        },
      },
      database: { generateId: "uuid" },
    },
  });
}

export type UmiSession = {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  image: string | null;
  isSuper: boolean;
};

export async function getUmiSession(request: Request, env: Env): Promise<UmiSession | null> {
  const session = await createAuth(env, request.url).api.getSession({ headers: request.headers });
  if (!session) return null;
  return {
    userId: session.user.id,
    email: session.user.email,
    emailVerified: session.user.emailVerified,
    name: session.user.name,
    image: session.user.image ?? null,
    isSuper: isSuperUser(session.user.email, session.user.emailVerified, env.SUPER_USER_EMAIL),
  };
}
