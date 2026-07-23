export type IntegrationEventKind =
  | "meta.message.received"
  | "meta.status.updated"
  | "meta.template.updated"
  | "baileys.message.received"
  | "baileys.status.updated"
  | "baileys.connection.updated"
  | "asaas.payment.updated"
  | "asaas.subscription.updated";

export type IntegrationEvent = {
  provider: "meta" | "baileys" | "asaas";
  eventKey: string;
  workspaceId?: string;
  kind: IntegrationEventKind;
  entityId: string;
  receivedAt: string;
};

export class IntegrationInputError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "IntegrationInputError";
    this.code = code;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

export function toIso(value: Date | number | string = Date.now()): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new IntegrationInputError("INVALID_DATE", "Data inválida.");
  }
  return date.toISOString();
}

export type CryptoBytes = ArrayBuffer | ArrayBufferView<ArrayBufferLike>;

function bytes(value: CryptoBytes): Uint8Array<ArrayBuffer> {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return Uint8Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
}

export async function hmacSha256(secret: string, data: CryptoBytes): Promise<Uint8Array<ArrayBuffer>> {
  if (!secret.trim()) {
    throw new IntegrationInputError("MISSING_SECRET", "Segredo de integração ausente.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(data)));
}

type TimingSafeSubtleCrypto = SubtleCrypto & {
  timingSafeEqual?: (left: BufferSource, right: BufferSource) => boolean;
};

export function timingSafeEqual(
  left: Uint8Array<ArrayBuffer>,
  right: Uint8Array<ArrayBuffer>,
): boolean {
  if (left.byteLength !== right.byteLength) return false;
  const subtle = crypto.subtle as TimingSafeSubtleCrypto;
  if (subtle.timingSafeEqual) return subtle.timingSafeEqual(left, right);

  // Node's Web Crypto does not expose timingSafeEqual. Production Workers do;
  // this fixed-length fallback keeps the pure helpers runnable in Node tests.
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index] ^ right[index];
  }
  return difference === 0;
}

export async function secureTextEqual(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  return timingSafeEqual(new Uint8Array(providedHash), new Uint8Array(expectedHash));
}

export function hexToFixedBytes(value: string, byteLength: number): {
  bytes: Uint8Array<ArrayBuffer>;
  valid: boolean;
} {
  const valid = value.length === byteLength * 2 && /^[0-9a-f]+$/i.test(value);
  const result = new Uint8Array(byteLength);
  if (valid) {
    for (let index = 0; index < byteLength; index += 1) {
      result[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
    }
  }
  return { bytes: result, valid };
}

export function base64UrlEncode(value: CryptoBytes): string {
  let binary = "";
  for (const byte of bytes(value)) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function base64UrlDecode(value: string, maxBytes = 2_048): Uint8Array<ArrayBuffer> | null {
  if (!value || value.length > Math.ceil((maxBytes * 4) / 3) + 4 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  try {
    const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(padded);
    if (binary.length > maxBytes) return null;
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<ArrayBuffer> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    throw new IntegrationInputError("INVALID_CONTENT_TYPE", "O webhook deve usar application/json.");
  }
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
    throw new IntegrationInputError("PAYLOAD_TOO_LARGE", "O webhook excede o limite permitido.");
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new IntegrationInputError("PAYLOAD_TOO_LARGE", "O webhook está vazio.");
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      throw new IntegrationInputError("PAYLOAD_TOO_LARGE", "O webhook excede o limite permitido.");
    }
    chunks.push(Uint8Array.from(value));
  }
  if (!totalBytes) {
    throw new IntegrationInputError("PAYLOAD_TOO_LARGE", "O webhook está vazio ou excede o limite permitido.");
  }
  const rawBytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    rawBytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return rawBytes.buffer;
}

export function parseJsonBody(rawBody: ArrayBuffer): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(rawBody)) as unknown;
  } catch {
    throw new IntegrationInputError("INVALID_JSON", "O webhook não contém JSON válido.");
  }
}

export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<{ rawBody: ArrayBuffer; value: unknown }> {
  const rawBody = await readBoundedBody(request, maxBytes);
  return { rawBody, value: parseJsonBody(rawBody) };
}

export function requireHttpsUrl(value: string, field: string): string {
  if (value.length > 2_048) {
    throw new IntegrationInputError("INVALID_URL", `${field} inválida.`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new IntegrationInputError("INVALID_URL", `${field} inválida.`);
  }
  const localDevelopment = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== "https:" && !localDevelopment)) {
    throw new IntegrationInputError("INVALID_URL", `${field} deve usar HTTPS.`);
  }
  return url.toString();
}
