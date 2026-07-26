import { getContainer, type Container } from "@cloudflare/containers";
import {
  MetaApiError,
  hasWhatsAppMediaSignature,
  sendWhatsAppMedia,
  sendWhatsAppText,
  whatsAppMediaLimit,
} from "./meta";

export type WhatsAppProvider = "meta" | "baileys";

/** Meta Cloud API is fully dormant until "second notice" (set WHATSAPP_PROVIDER=meta). */
export function metaEnabled(env: Env): boolean {
  return env.WHATSAPP_PROVIDER?.trim() === "meta";
}

export type WhatsAppConnection = {
  id: string;
  provider: WhatsAppProvider;
  phoneNumberId: string;
};

export class WhatsAppTransportError extends Error {
  constructor(
    readonly outcome: "rejected" | "unknown",
    readonly status = 0,
  ) {
    super("O WhatsApp não concluiu a operação.");
    this.name = "WhatsAppTransportError";
  }
}

function bridge(env: Env) {
  if (!env.BAILEYS_BRIDGE) {
    throw new WhatsAppTransportError("rejected", 503);
  }
  return getContainer(
    env.BAILEYS_BRIDGE as unknown as DurableObjectNamespace<Container<Env>>,
    "singleton",
  );
}

async function bridgeJson<T>(env: Env, path: string, init?: RequestInit, timeoutMs = 20_000): Promise<T> {
  let response: Response;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Request is RPC-streamable. Passing FormData/AbortSignal in the RPC init
    // object is not, and also bypasses the Container fetch override that injects
    // the bridge secret before startup.
    const requestInit = { ...init };
    delete requestInit.signal;
    const request = bridge(env).fetch(new Request(`http://container${path}`, requestInit));
    response = await Promise.race([
      request,
      new Promise<Response>((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error("Bridge request timed out");
          error.name = "TimeoutError";
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    console.error(JSON.stringify({
      event: "baileys_bridge_fetch_failed",
      timed_out: error instanceof Error && error.name === "TimeoutError",
      name: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message.slice(0, 300) : "unknown",
    }));
    throw new WhatsAppTransportError("unknown");
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    console.error(JSON.stringify({
      event: "baileys_bridge_rejected",
      status: response.status,
      detail,
    }));
    throw new WhatsAppTransportError(response.status >= 500 ? "unknown" : "rejected", response.status);
  }
  return response.json<T>();
}

export async function startBaileysSession(env: Env, connectionId: string) {
  return bridgeJson<{
    status: "pending" | "connected" | "reconnecting" | "failed";
    qr: string | null;
    pairingCode: string | null;
    displayPhone: string | null;
    error: string | null;
  }>(env, `/sessions/${encodeURIComponent(connectionId)}/start`, { method: "POST" });
}

export async function baileysSessionStatus(env: Env, connectionId: string) {
  return bridgeJson<{
    status: "pending" | "connected" | "reconnecting" | "failed";
    qr: string | null;
    pairingCode: string | null;
    displayPhone: string | null;
    error: string | null;
  }>(env, `/sessions/${encodeURIComponent(connectionId)}`);
}

export async function requestBaileysPairingCode(env: Env, connectionId: string, phone: string) {
  return bridgeJson<{ pairingCode: string }>(
    env,
    `/sessions/${encodeURIComponent(connectionId)}/pair`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone }) },
  );
}

export async function destroyBaileysSession(env: Env, connectionId: string, notify = true): Promise<void> {
  await bridgeJson(env, `/sessions/${encodeURIComponent(connectionId)}`, {
    method: "DELETE",
    headers: notify ? undefined : { "x-umi-suppress-event": "1" },
  });
}

export async function sendWhatsAppTextTransport(input: {
  env: Env;
  connection: WhatsAppConnection;
  to: string;
  text: string;
  lastInboundAt: number;
  replyToMessageId?: string;
  fetcher?: typeof fetch;
}): Promise<{ messageId: string }> {
  if (input.connection.provider === "meta") {
    if (!metaEnabled(input.env)) throw new WhatsAppTransportError("rejected", 410);
    try {
      return await sendWhatsAppText({
        apiVersion: input.env.META_GRAPH_VERSION?.trim() ?? "",
        phoneNumberId: input.connection.phoneNumberId,
        accessToken: input.env.META_SYSTEM_USER_TOKEN?.trim() ?? "",
        to: input.to,
        text: input.text,
        lastInboundAt: input.lastInboundAt,
        replyToMessageId: input.replyToMessageId,
      }, input.fetcher);
    } catch (error) {
      if (error instanceof MetaApiError) throw new WhatsAppTransportError(error.outcome, error.status);
      throw error;
    }
  }
  return bridgeJson(input.env, `/sessions/${encodeURIComponent(input.connection.id)}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "text", to: input.to, text: input.text }),
  });
}

export async function sendWhatsAppMediaTransport(input: {
  env: Env;
  connection: WhatsAppConnection;
  to: string;
  type: "image" | "audio";
  file: Blob;
  lastInboundAt: number;
  replyToMessageId?: string;
  caption?: string;
  voice?: boolean;
}): Promise<{ messageId: string; mediaId: string }> {
  if (input.connection.provider === "meta") {
    if (!metaEnabled(input.env)) throw new WhatsAppTransportError("rejected", 410);
    try {
      return await sendWhatsAppMedia({
        apiVersion: input.env.META_GRAPH_VERSION?.trim() ?? "",
        phoneNumberId: input.connection.phoneNumberId,
        accessToken: input.env.META_SYSTEM_USER_TOKEN?.trim() ?? "",
        to: input.to,
        type: input.type,
        file: input.file,
        lastInboundAt: input.lastInboundAt,
        replyToMessageId: input.replyToMessageId,
        caption: input.caption,
        voice: input.voice,
      });
    } catch (error) {
      if (error instanceof MetaApiError) throw new WhatsAppTransportError(error.outcome, error.status);
      throw error;
    }
  }
  const limit = whatsAppMediaLimit(input.type, input.file.type);
  const signature = new Uint8Array(await input.file.slice(0, 64).arrayBuffer());
  if (!limit || input.file.size > limit || !hasWhatsAppMediaSignature(signature, input.file.type)) {
    throw new WhatsAppTransportError("rejected", 400);
  }
  const form = new FormData();
  form.set("metadata", JSON.stringify({
    type: input.type,
    to: input.to,
    caption: input.caption,
    voice: input.voice,
  }));
  form.set("file", input.file, input.type === "image" ? "image" : "audio");
  const sent = await bridgeJson<{ messageId: string }>(
    input.env,
    `/sessions/${encodeURIComponent(input.connection.id)}/messages`,
    { method: "POST", body: form },
  );
  return { ...sent, mediaId: sent.messageId };
}
