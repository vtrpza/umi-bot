import { IntegrationInputError } from "./integration-events.ts";

const AUTH_PREFIX = "baileys-auth/";
const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AUTH_KEY = /^[A-Za-z0-9._~!$&'()+,;=:@%-]{1,512}$/;

function bytesToBase64(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function encryptionKey(secret: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = base64ToBytes(secret.trim());
  } catch {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_KEY", "A chave de autenticação do WhatsApp é inválida.");
  }
  if (raw.byteLength !== 32) {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_KEY", "A chave de autenticação do WhatsApp deve ter 32 bytes.");
  }
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptBaileysAuth(
  plaintext: Uint8Array<ArrayBuffer>,
  secret: string,
  connectionId: string,
  key: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({
    name: "AES-GCM",
    iv,
    additionalData: new TextEncoder().encode(`${connectionId}:${key}`),
  }, await encryptionKey(secret), plaintext));
  return new TextEncoder().encode(JSON.stringify({ v: 1, iv: bytesToBase64(iv), data: bytesToBase64(data) }));
}

export async function decryptBaileysAuth(
  ciphertext: Uint8Array<ArrayBuffer>,
  secret: string,
  connectionId: string,
  key: string,
): Promise<Uint8Array<ArrayBuffer>> {
  let envelope: unknown;
  try {
    envelope = JSON.parse(new TextDecoder().decode(ciphertext));
  } catch {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_STATE", "O estado de autenticação está corrompido.");
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_STATE", "O estado de autenticação está corrompido.");
  }
  const { v, iv, data } = envelope as Record<string, unknown>;
  if (v !== 1 || typeof iv !== "string" || typeof data !== "string") {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_STATE", "O estado de autenticação está corrompido.");
  }
  try {
    return new Uint8Array(await crypto.subtle.decrypt({
      name: "AES-GCM",
      iv: base64ToBytes(iv),
      additionalData: new TextEncoder().encode(`${connectionId}:${key}`),
    }, await encryptionKey(secret), base64ToBytes(data)));
  } catch {
    throw new IntegrationInputError("INVALID_BAILEYS_AUTH_STATE", "O estado de autenticação não pôde ser aberto.");
  }
}

function authPath(connectionId: string, key: string): string {
  return `${AUTH_PREFIX}${connectionId}/${key}`;
}

/** Shared-secret gate on umi.internal requests (P1-1). Allows dev without the secret. */
export function bridgeAuthorized(request: Request, env: Env): boolean {
  const expected = env.BAILEYS_BRIDGE_TOKEN?.trim();
  if (!expected) return true;
  return request.headers.get("authorization") === `Bearer ${expected}`;
}

async function deletePrefix(bucket: R2Bucket, connectionId: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: `${AUTH_PREFIX}${connectionId}/`, cursor });
    if (page.objects.length) await bucket.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function deleteBaileysAuthState(env: Env, connectionId: string): Promise<void> {
  if (!CONNECTION_ID.test(connectionId)) {
    throw new IntegrationInputError("INVALID_CONNECTION", "A conexão do WhatsApp é inválida.");
  }
  if (!env.MEDIA) throw new IntegrationInputError("MEDIA_NOT_CONFIGURED", "O armazenamento de mídia não está configurado.");
  await deletePrefix(env.MEDIA, connectionId);
}

export async function handleBaileysAuthRequest(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/auth/")) return null;
  if (!bridgeAuthorized(request, env)) return Response.json({ code: "UNAUTHORIZED" }, { status: 401 });
  if (!env.MEDIA) return Response.json({ code: "MEDIA_NOT_CONFIGURED" }, { status: 503 });
  const secret = env.BAILEYS_AUTH_ENCRYPTION_KEY?.trim();
  if (!secret) return Response.json({ code: "BAILEYS_AUTH_NOT_CONFIGURED" }, { status: 503 });
  const [, , encodedId, ...keyParts] = url.pathname.split("/");
  const connectionId = decodeURIComponent(encodedId ?? "");
  const key = decodeURIComponent(keyParts.join("/"));
  if (!CONNECTION_ID.test(connectionId) || (key && !AUTH_KEY.test(key))) {
    return Response.json({ code: "INVALID_AUTH_PATH" }, { status: 400 });
  }
  if (request.method === "DELETE" && !key) {
    await deletePrefix(env.MEDIA, connectionId);
    return Response.json({ deleted: true });
  }
  if (!key) return Response.json({ code: "INVALID_AUTH_PATH" }, { status: 400 });
  const path = authPath(connectionId, key);
  if (request.method === "GET") {
    const object = await env.MEDIA.get(path);
    if (!object) return new Response(null, { status: 404 });
    const clear = await decryptBaileysAuth(
      new Uint8Array(await object.arrayBuffer()), secret, connectionId, key,
    );
    return new Response(clear, { headers: { "cache-control": "no-store", "content-type": "application/json" } });
  }
  if (request.method === "PUT") {
    const body = new Uint8Array(await request.arrayBuffer());
    if (!body.byteLength || body.byteLength > 2 * 1024 * 1024) {
      return Response.json({ code: "INVALID_AUTH_OBJECT" }, { status: 413 });
    }
    const encrypted = await encryptBaileysAuth(body, secret, connectionId, key);
    await env.MEDIA.put(path, encrypted, { customMetadata: { encrypted: "aes-256-gcm", version: "1" } });
    return Response.json({ saved: true });
  }
  if (request.method === "DELETE") {
    await env.MEDIA.delete(path);
    return Response.json({ deleted: true });
  }
  return new Response(null, { status: 405 });
}
