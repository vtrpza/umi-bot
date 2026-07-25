import {
  IntegrationInputError,
  base64UrlDecode,
  base64UrlEncode,
  boundedString,
  hmacSha256,
  hexToFixedBytes,
  isRecord,
  parseJsonBody,
  readBoundedBody,
  secureTextEqual,
  timingSafeEqual,
  toIso,
  type CryptoBytes,
  type IntegrationEvent,
} from "./integration-events.ts";

const MAX_WEBHOOK_BYTES = 1024 * 1024;
const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1_000;
const GRAPH_VERSION = /^v\d{1,2}\.\d{1,2}$/;
const META_ID = /^\d{5,30}$/;
const PHONE = /^\d{7,20}$/;
const MESSAGE_ID = /^[A-Za-z0-9._~+/=-]{8,512}$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const MEDIA_SHA256 = /^[0-9a-f]{64}$/i;
const IMAGE_BYTES = 5 * 1024 * 1024;
const AUDIO_BYTES = 16 * 1024 * 1024;
const META_REQUEST_TIMEOUT_MS = 10_000;
const META_DOWNLOAD_TIMEOUT_MS = 30_000;

export type MetaMediaKind = "image" | "audio";

export type MetaMediaMetadata = {
  id: string;
  mimeType: string;
  sha256: string;
  caption: string | null;
};

export type MetaMessageEvent = IntegrationEvent & {
  provider: "meta";
  kind: "meta.message.received";
  wabaId: string;
  phoneNumberId: string;
  from: string;
  timestamp: string;
  messageType: string;
  text: string | null;
  contactName?: string;
  media: MetaMediaMetadata | null;
};

export type MetaStatusEvent = IntegrationEvent & {
  provider: "meta";
  kind: "meta.status.updated";
  wabaId: string;
  phoneNumberId: string;
  recipientId: string;
  timestamp: string;
  status: "sent" | "delivered" | "read" | "failed" | "deleted" | "unknown";
  providerStatus: string;
};

export type NormalizedMetaEvent = MetaMessageEvent | MetaStatusEvent;
export type ConversationMode = "bot" | "human" | "closed";

export class MetaApiError extends Error {
  readonly status: number;
  readonly outcome: "rejected" | "unknown";

  constructor(status: number, outcome: "rejected" | "unknown") {
    super("A Meta não concluiu a operação.");
    this.name = "MetaApiError";
    this.status = status;
    this.outcome = outcome;
  }
}

function validId(value: unknown, pattern: RegExp, maxLength = 512): string | null {
  const text = boundedString(value, maxLength);
  return text && pattern.test(text) ? text : null;
}

function unixTimestamp(value: unknown): string | null {
  const seconds = typeof value === "string" && /^\d{9,13}$/.test(value) ? Number(value) : Number.NaN;
  const milliseconds = seconds * 1_000;
  return milliseconds >= Date.UTC(2000, 0, 1) && milliseconds <= Date.UTC(2100, 0, 1)
    ? new Date(milliseconds).toISOString()
    : null;
}

function normalizedMimeType(value: unknown): string | null {
  const mimeType = boundedString(value, 120)?.toLowerCase() ?? null;
  return mimeType && /^[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;\s*codecs=opus)?$/.test(mimeType)
    ? mimeType
    : null;
}

function baseMimeType(value: string): string {
  return value.split(";", 1)[0].trim();
}

export function whatsAppMediaLimit(kind: MetaMediaKind, mimeType: string): number | null {
  const base = baseMimeType(mimeType);
  if (kind === "image") return ["image/jpeg", "image/png"].includes(base) ? IMAGE_BYTES : null;
  if (!["audio/aac", "audio/mp4", "audio/mpeg", "audio/amr", "audio/ogg"].includes(base)) return null;
  return base === "audio/ogg" && !/;\s*codecs=opus$/.test(mimeType) ? null : AUDIO_BYTES;
}

export function hasWhatsAppMediaSignature(bytes: Uint8Array, mimeType: string): boolean {
  const base = baseMimeType(mimeType);
  if (base === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (base === "image/png") {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (base === "audio/mp4") return bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  if (base === "audio/amr") return String.fromCharCode(...bytes.slice(0, 9)).startsWith("#!AMR");
  if (base === "audio/ogg") {
    return String.fromCharCode(...bytes.slice(0, 64)).startsWith("OggS")
      && String.fromCharCode(...bytes.slice(0, 64)).includes("OpusHead");
  }
  if (base === "audio/aac") return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;
  return base === "audio/mpeg"
    && ((bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33)
      || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0));
}

function messageMedia(message: Record<string, unknown>, kind: MetaMediaKind): MetaMediaMetadata | null {
  const value = message[kind];
  if (!isRecord(value)) return null;
  const id = validId(value.id, META_ID, 30);
  const mimeType = normalizedMimeType(value.mime_type);
  const sha256 = validId(value.sha256, MEDIA_SHA256, 64);
  const caption = kind === "image" && value.caption !== undefined
    ? boundedString(value.caption, 1_024)
    : null;
  return id && mimeType && sha256
    ? { id, mimeType, sha256: sha256.toLowerCase(), caption }
    : null;
}

export async function validateMetaWebhookChallenge(url: URL, verifyToken: string): Promise<string | null> {
  const mode = url.searchParams.get("hub.mode");
  const providedToken = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge");
  if (mode !== "subscribe" || !challenge || challenge.length > 512 || !verifyToken.trim()) return null;
  return (await secureTextEqual(providedToken, verifyToken)) ? challenge : null;
}

export async function verifyMetaWebhookSignature(
  rawBody: CryptoBytes,
  signatureHeader: string | null,
  appSecret: string,
): Promise<boolean> {
  const signature = signatureHeader?.startsWith("sha256=") ? signatureHeader.slice(7) : "";
  const supplied = hexToFixedBytes(signature, 32);
  const expected = await hmacSha256(appSecret, rawBody);
  return timingSafeEqual(supplied.bytes, expected) && supplied.valid;
}

export async function readVerifiedMetaWebhook(
  request: Request,
  appSecret: string,
  receivedAt: Date | number | string = Date.now(),
): Promise<NormalizedMetaEvent[]> {
  if (request.method !== "POST") {
    throw new IntegrationInputError("INVALID_METHOD", "O webhook da Meta exige POST.");
  }
  const rawBody = await readBoundedBody(request, MAX_WEBHOOK_BYTES);
  if (!(await verifyMetaWebhookSignature(rawBody, request.headers.get("x-hub-signature-256"), appSecret))) {
    throw new IntegrationInputError("INVALID_SIGNATURE", "Assinatura do webhook inválida.");
  }
  return normalizeMetaWebhook(parseJsonBody(rawBody), receivedAt);
}

export function normalizeMetaWebhook(
  value: unknown,
  receivedAt: Date | number | string = Date.now(),
): NormalizedMetaEvent[] {
  if (!isRecord(value) || value.object !== "whatsapp_business_account" || !Array.isArray(value.entry)) {
    throw new IntegrationInputError("INVALID_META_WEBHOOK", "Payload de webhook da Meta inválido.");
  }
  if (value.entry.length > 100) {
    throw new IntegrationInputError("INVALID_META_WEBHOOK", "Webhook da Meta contém eventos demais.");
  }

  const events: NormalizedMetaEvent[] = [];
  const receivedAtIso = toIso(receivedAt);
  for (const entry of value.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes) || entry.changes.length > 100) continue;
    const wabaId = validId(entry.id, META_ID, 30);
    if (!wabaId) continue;

    for (const change of entry.changes) {
      if (!isRecord(change) || change.field !== "messages" || !isRecord(change.value)) continue;
      const payload = change.value;
      const phoneNumberId = isRecord(payload.metadata)
        ? validId(payload.metadata.phone_number_id, META_ID, 30)
        : null;
      if (!phoneNumberId) continue;

      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const statuses = Array.isArray(payload.statuses) ? payload.statuses : [];
      if (messages.length + statuses.length > 200) continue;
      const contactNames = new Map<string, string>();
      if (Array.isArray(payload.contacts)) {
        for (const contact of payload.contacts) {
          if (!isRecord(contact)) continue;
          const waId = validId(contact.wa_id, PHONE, 20);
          const profile = isRecord(contact.profile) ? contact.profile : null;
          const name = profile ? boundedString(profile.name, 160) : null;
          if (waId && name) contactNames.set(waId, name);
        }
      }

      for (const message of messages) {
        if (!isRecord(message)) continue;
        const messageId = validId(message.id, MESSAGE_ID);
        const from = validId(message.from, PHONE, 20);
        const timestamp = unixTimestamp(message.timestamp);
        const messageType = validId(message.type, /^[a-z_]{1,40}$/, 40) ?? "unknown";
        if (!messageId || !from || !timestamp) continue;
        const text = messageType === "text" && isRecord(message.text)
          ? boundedString(message.text.body, 4_096)
          : null;
        const media = messageType === "image" || messageType === "audio"
          ? messageMedia(message, messageType)
          : null;
        const contactName = contactNames.get(from);
        events.push({
          provider: "meta",
          eventKey: `meta:message:${messageId}`,
          kind: "meta.message.received",
          entityId: messageId,
          receivedAt: receivedAtIso,
          wabaId,
          phoneNumberId,
          from,
          timestamp,
          messageType,
          text,
          ...(contactName ? { contactName } : {}),
          media,
        });
      }

      for (const item of statuses) {
        if (!isRecord(item)) continue;
        const messageId = validId(item.id, MESSAGE_ID);
        const recipientId = validId(item.recipient_id, PHONE, 20);
        const timestamp = unixTimestamp(item.timestamp);
        const providerStatus = validId(item.status, /^[a-z_]{1,40}$/, 40);
        if (!messageId || !recipientId || !timestamp || !providerStatus) continue;
        const status = ["sent", "delivered", "read", "failed", "deleted"].includes(providerStatus)
          ? providerStatus as MetaStatusEvent["status"]
          : "unknown";
        events.push({
          provider: "meta",
          eventKey: `meta:status:${messageId}:${providerStatus}:${timestamp}`,
          kind: "meta.status.updated",
          entityId: messageId,
          receivedAt: receivedAtIso,
          wabaId,
          phoneNumberId,
          recipientId,
          timestamp,
          status,
          providerStatus,
        });
      }
    }
  }
  return events;
}

export function routeInboundMessage(
  message: Pick<MetaMessageEvent, "messageType" | "text">,
  conversationMode: ConversationMode,
): { action: "reply" | "handoff" | "ignore"; reason: string } {
  if (conversationMode === "human") return { action: "ignore", reason: "human_active" };
  if (!["text", "image", "audio"].includes(message.messageType)) {
    return { action: "handoff", reason: "unsupported_media" };
  }
  if (!message.text) return { action: "handoff", reason: `invalid_${message.messageType}` };
  if (/\bHUMANO\b/iu.test(message.text)) {
    return { action: "handoff", reason: "human_requested" };
  }
  return {
    action: "reply",
    reason: conversationMode === "closed" ? "conversation_reopened" : message.messageType,
  };
}

export function isWithinCustomerServiceWindow(
  lastInboundAt: Date | number | string | null,
  now = Date.now(),
): boolean {
  if (lastInboundAt === null) return false;
  const inbound = lastInboundAt instanceof Date ? lastInboundAt.getTime() : new Date(lastInboundAt).getTime();
  const delta = now - inbound;
  return Number.isFinite(delta) && delta >= -5 * 60_000 && delta <= SERVICE_WINDOW_MS;
}

type SendTextInput = {
  apiVersion: string;
  phoneNumberId: string;
  accessToken: string;
  to: string;
  text: string;
  lastInboundAt: Date | number | string;
  replyToMessageId?: string;
  now?: number;
};

type ValidSend = {
  apiVersion: string;
  phoneNumberId: string;
  accessToken: string;
  to: string;
  replyToMessageId: string | null;
};

function validSend(input: Omit<SendTextInput, "text">): ValidSend {
  const apiVersion = validId(input.apiVersion, GRAPH_VERSION, 16);
  const phoneNumberId = validId(input.phoneNumberId, META_ID, 30);
  const to = validId(input.to, PHONE, 20);
  const accessToken = boundedString(input.accessToken, 4_096);
  const replyToMessageId = input.replyToMessageId
    ? validId(input.replyToMessageId, MESSAGE_ID)
    : null;
  if (!apiVersion || !phoneNumberId || !to || !accessToken || (input.replyToMessageId && !replyToMessageId)) {
    throw new IntegrationInputError("INVALID_META_SEND", "Dados de envio para a Meta inválidos.");
  }
  if (!isWithinCustomerServiceWindow(input.lastInboundAt, input.now ?? Date.now())) {
    throw new IntegrationInputError("SERVICE_WINDOW_CLOSED", "A janela de atendimento de 24 horas encerrou.");
  }
  return { apiVersion, phoneNumberId, accessToken, to, replyToMessageId };
}

async function postWhatsAppMessage(
  input: ValidSend,
  body: Record<string, unknown>,
  fetcher: typeof fetch,
): Promise<{ messageId: string }> {
  if (input.replyToMessageId) body.context = { message_id: input.replyToMessageId };
  let response: Response;
  try {
    response = await fetcher(`https://graph.facebook.com/${input.apiVersion}/${input.phoneNumberId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${input.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(META_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!response.ok) throw new MetaApiError(response.status, "rejected");
  const value = await response.json() as unknown;
  const messageId = isRecord(value) && Array.isArray(value.messages) && isRecord(value.messages[0])
    ? validId(value.messages[0].id, MESSAGE_ID)
    : null;
  if (!messageId) throw new MetaApiError(502, "unknown");
  return { messageId };
}

export async function sendWhatsAppText(
  input: SendTextInput,
  fetcher: typeof fetch = fetch,
): Promise<{ messageId: string }> {
  const text = boundedString(input.text, 4_096);
  if (!text) {
    throw new IntegrationInputError("INVALID_META_SEND", "Dados de envio para a Meta inválidos.");
  }
  const valid = validSend(input);
  return postWhatsAppMessage(valid, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: valid.to,
    type: "text",
    text: { preview_url: false, body: text },
  }, fetcher);
}

export type SendWhatsAppMediaInput = Omit<SendTextInput, "text"> & (
  | { type: "image"; file: Blob; caption?: string }
  | { type: "audio"; file: Blob; voice?: boolean }
);

function mediaFileName(kind: MetaMediaKind, mimeType: string): string {
  const extension = new Map([
    ["image/jpeg", "jpg"], ["image/png", "png"], ["audio/aac", "aac"],
    ["audio/mp4", "m4a"], ["audio/mpeg", "mp3"], ["audio/amr", "amr"], ["audio/ogg", "ogg"],
  ]).get(baseMimeType(mimeType));
  return `${kind}.${extension ?? "bin"}`;
}

export async function sendWhatsAppMedia(
  input: SendWhatsAppMediaInput,
  fetcher: typeof fetch = fetch,
): Promise<{ messageId: string; mediaId: string }> {
  const valid = validSend(input);
  const mimeType = normalizedMimeType(input.file.type);
  const maxBytes = mimeType ? whatsAppMediaLimit(input.type, mimeType) : null;
  const caption = input.type === "image" && input.caption !== undefined
    ? boundedString(input.caption, 1_024)
    : null;
  if (
    !mimeType || !maxBytes || !input.file.size || input.file.size > maxBytes
    || (input.type === "image" && input.caption !== undefined && !caption)
  ) {
    throw new IntegrationInputError("INVALID_META_MEDIA", "Mídia para envio inválida ou fora do limite.");
  }
  const signature = new Uint8Array(await input.file.slice(0, 64).arrayBuffer());
  if (!hasWhatsAppMediaSignature(signature, mimeType)) {
    throw new IntegrationInputError("INVALID_META_MEDIA", "O conteúdo da mídia não corresponde ao tipo informado.");
  }

  const form = new FormData();
  form.set("messaging_product", "whatsapp");
  form.set("file", input.file, mediaFileName(input.type, mimeType));
  let uploaded: Response;
  try {
    uploaded = await fetcher(`https://graph.facebook.com/${valid.apiVersion}/${valid.phoneNumberId}/media`, {
      method: "POST",
      headers: { authorization: `Bearer ${valid.accessToken}` },
      body: form,
      signal: AbortSignal.timeout(META_DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!uploaded.ok) throw new MetaApiError(uploaded.status, "rejected");
  const uploadBody = await uploaded.json() as unknown;
  const mediaId = isRecord(uploadBody) ? validId(uploadBody.id, META_ID, 30) : null;
  if (!mediaId) throw new MetaApiError(502, "unknown");

  const media: Record<string, unknown> = { id: mediaId };
  if (caption) media.caption = caption;
  if (input.type === "audio" && input.voice === true) media.voice = true;
  const sent = await postWhatsAppMessage(valid, {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: valid.to,
    type: input.type,
    [input.type]: media,
  }, fetcher);
  return { ...sent, mediaId };
}

async function boundedMediaBody(response: Response, maxBytes: number): Promise<ArrayBuffer> {
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (!Number.isFinite(contentLength) || contentLength < 0 || contentLength > maxBytes) {
    throw new IntegrationInputError("MEDIA_TOO_LARGE", "A mídia excede o limite permitido.");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new MetaApiError(502, "unknown");
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new IntegrationInputError("MEDIA_TOO_LARGE", "A mídia excede o limite permitido.");
    }
    chunks.push(Uint8Array.from(value));
  }
  if (!total) throw new MetaApiError(502, "unknown");
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result.buffer;
}

function trustedMediaUrl(value: unknown): string | null {
  const text = boundedString(value, 2_048);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && (url.hostname === "lookaside.fbsbx.com" || url.hostname.endsWith(".fbcdn.net"))
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

export async function downloadWhatsAppMedia(
  input: {
    apiVersion: string;
    phoneNumberId: string;
    accessToken: string;
    type: MetaMediaKind;
    media: MetaMediaMetadata;
  },
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; mimeType: string; sha256: string; bytes: number; file: Blob }> {
  const apiVersion = validId(input.apiVersion, GRAPH_VERSION, 16);
  const phoneNumberId = validId(input.phoneNumberId, META_ID, 30);
  const accessToken = boundedString(input.accessToken, 4_096);
  const mediaId = validId(input.media.id, META_ID, 30);
  const mimeType = normalizedMimeType(input.media.mimeType);
  const sha256 = validId(input.media.sha256, MEDIA_SHA256, 64)?.toLowerCase() ?? null;
  const maxBytes = mimeType ? whatsAppMediaLimit(input.type, mimeType) : null;
  if (!apiVersion || !phoneNumberId || !accessToken || !mediaId || !mimeType || !sha256 || !maxBytes) {
    throw new IntegrationInputError("INVALID_META_MEDIA", "Metadados da mídia inválidos.");
  }

  const metadataUrl = new URL(`https://graph.facebook.com/${apiVersion}/${mediaId}`);
  metadataUrl.searchParams.set("phone_number_id", phoneNumberId);
  let metadataResponse: Response;
  try {
    metadataResponse = await fetcher(metadataUrl, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(META_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!metadataResponse.ok) throw new MetaApiError(metadataResponse.status, "rejected");
  const metadata = await metadataResponse.json() as unknown;
  const fileSize = isRecord(metadata) && /^\d{1,12}$/.test(String(metadata.file_size ?? ""))
    ? Number(metadata.file_size)
    : Number.NaN;
  const mediaUrl = isRecord(metadata) ? trustedMediaUrl(metadata.url) : null;
  if (
    !isRecord(metadata) || metadata.messaging_product !== "whatsapp" || metadata.id !== mediaId
    || normalizedMimeType(metadata.mime_type) !== mimeType
    || String(metadata.sha256).toLowerCase() !== sha256
    || !Number.isSafeInteger(fileSize) || fileSize < 1 || fileSize > maxBytes || !mediaUrl
  ) {
    throw new MetaApiError(502, "unknown");
  }

  let mediaResponse: Response;
  try {
    mediaResponse = await fetcher(mediaUrl, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(META_DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!mediaResponse.ok) throw new MetaApiError(mediaResponse.status, "rejected");
  const responseMime = normalizedMimeType(mediaResponse.headers.get("content-type"));
  if (!responseMime || baseMimeType(responseMime) !== baseMimeType(mimeType)) throw new MetaApiError(502, "unknown");
  const body = await boundedMediaBody(mediaResponse, maxBytes);
  if (body.byteLength !== fileSize) throw new MetaApiError(502, "unknown");
  if (!hasWhatsAppMediaSignature(new Uint8Array(body, 0, Math.min(64, body.byteLength)), mimeType)) {
    throw new IntegrationInputError("INVALID_META_MEDIA", "O conteúdo da mídia não corresponde ao tipo informado.");
  }
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", body)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  if (digest !== sha256) throw new MetaApiError(502, "unknown");
  return { id: mediaId, mimeType, sha256, bytes: body.byteLength, file: new Blob([body], { type: mimeType }) };
}

type EmbeddedSignupState = {
  v: 1;
  workspaceId: string;
  nonce: string;
  expiresAt: number;
};

export async function startEmbeddedSignup(
  workspaceId: string,
  configId: string,
  signingSecret: string,
  now = Date.now(),
): Promise<{
  state: string;
  nonce: string;
  loginOptions: {
    config_id: string;
    response_type: "code";
    override_default_response_type: true;
    state: string;
    extras: { setup: Record<string, never>; sessionInfoVersion: "3" };
  };
}> {
  if (!WORKSPACE_ID.test(workspaceId) || !META_ID.test(configId)) {
    throw new IntegrationInputError("INVALID_EMBEDDED_SIGNUP", "Configuração do Embedded Signup inválida.");
  }
  const nonce = crypto.randomUUID();
  const payload: EmbeddedSignupState = { v: 1, workspaceId, nonce, expiresAt: now + 10 * 60_000 };
  const encoded = base64UrlEncode(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = base64UrlEncode(await hmacSha256(signingSecret, new TextEncoder().encode(encoded)));
  const state = `${encoded}.${signature}`;
  return {
    state,
    nonce,
    loginOptions: {
      config_id: configId,
      response_type: "code",
      override_default_response_type: true,
      state,
      extras: { setup: {}, sessionInfoVersion: "3" },
    },
  };
}

async function verifyEmbeddedSignupState(
  state: string,
  expectedWorkspaceId: string,
  signingSecret: string,
  now: number,
): Promise<EmbeddedSignupState | null> {
  const [encoded, suppliedSignature, extra] = state.split(".");
  if (!encoded || !suppliedSignature || extra) return null;
  const supplied = base64UrlDecode(suppliedSignature, 32);
  const expected = await hmacSha256(signingSecret, new TextEncoder().encode(encoded));
  if (!supplied || supplied.byteLength !== 32 || !timingSafeEqual(supplied, expected)) return null;
  const payloadBytes = base64UrlDecode(encoded, 1_024);
  if (!payloadBytes) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as unknown;
    if (
      !isRecord(payload) || payload.v !== 1 || payload.workspaceId !== expectedWorkspaceId
      || !WORKSPACE_ID.test(expectedWorkspaceId) || typeof payload.nonce !== "string"
      || !/^[0-9a-f-]{36}$/i.test(payload.nonce) || typeof payload.expiresAt !== "number"
      || payload.expiresAt < now || payload.expiresAt > now + 10 * 60_000
    ) return null;
    return payload as EmbeddedSignupState;
  } catch {
    return null;
  }
}

export async function completeEmbeddedSignup(
  input: { state: string; code: string; wabaId: string; phoneNumberId: string },
  expectedWorkspaceId: string,
  signingSecret: string,
  now = Date.now(),
): Promise<{ workspaceId: string; nonce: string; code: string; wabaId: string; phoneNumberId: string }> {
  const state = await verifyEmbeddedSignupState(input.state, expectedWorkspaceId, signingSecret, now);
  const code = boundedString(input.code, 4_096);
  const wabaId = validId(input.wabaId, META_ID, 30);
  const phoneNumberId = validId(input.phoneNumberId, META_ID, 30);
  if (!state || !code || !wabaId || !phoneNumberId) {
    throw new IntegrationInputError("INVALID_EMBEDDED_SIGNUP", "Conclusão do Embedded Signup inválida.");
  }
  return { workspaceId: state.workspaceId, nonce: state.nonce, code, wabaId, phoneNumberId };
}

export async function exchangeEmbeddedSignupCode(
  input: { apiVersion: string; appId: string; appSecret: string; code: string; redirectUri?: string },
  fetcher: typeof fetch = fetch,
): Promise<{ accessToken: string }> {
  const apiVersion = validId(input.apiVersion, GRAPH_VERSION, 16);
  const appId = validId(input.appId, META_ID, 30);
  const appSecret = boundedString(input.appSecret, 512);
  const code = boundedString(input.code, 4_096);
  if (!apiVersion || !appId || !appSecret || !code) {
    throw new IntegrationInputError("INVALID_TOKEN_EXCHANGE", "Dados para troca do código Meta inválidos.");
  }
  const url = new URL(`https://graph.facebook.com/${apiVersion}/oauth/access_token`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("client_secret", appSecret);
  url.searchParams.set("code", code);
  if (input.redirectUri) {
    let redirectUri: URL;
    try {
      redirectUri = new URL(input.redirectUri);
    } catch {
      throw new IntegrationInputError("INVALID_TOKEN_EXCHANGE", "URL de retorno Meta inválida.");
    }
    if (redirectUri.protocol !== "https:" || redirectUri.username || redirectUri.password) {
      throw new IntegrationInputError("INVALID_TOKEN_EXCHANGE", "URL de retorno Meta inválida.");
    }
    url.searchParams.set("redirect_uri", redirectUri.toString());
  }
  let response: Response;
  try {
    response = await fetcher(url, { method: "GET" });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!response.ok) throw new MetaApiError(response.status, "rejected");
  const value = await response.json() as unknown;
  const accessToken = isRecord(value) ? boundedString(value.access_token, 4_096) : null;
  if (!accessToken) throw new MetaApiError(502, "unknown");
  return { accessToken };
}

export async function subscribeWhatsAppBusinessAccount(
  input: { apiVersion: string; wabaId: string; accessToken: string },
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const apiVersion = validId(input.apiVersion, GRAPH_VERSION, 16);
  const wabaId = validId(input.wabaId, META_ID, 30);
  const accessToken = boundedString(input.accessToken, 4_096);
  if (!apiVersion || !wabaId || !accessToken) {
    throw new IntegrationInputError("INVALID_WABA_SUBSCRIPTION", "Dados da WABA inválidos.");
  }
  let response: Response;
  try {
    response = await fetcher(`https://graph.facebook.com/${apiVersion}/${wabaId}/subscribed_apps`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}` },
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!response.ok) throw new MetaApiError(response.status, "rejected");
  const value = await response.json() as unknown;
  if (!isRecord(value) || value.success !== true) throw new MetaApiError(502, "unknown");
}
