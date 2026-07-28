import { AuthConfigurationError, getUmiSession, type UmiSession } from "./auth";
import { isSuperUser } from "./access";
import {
  ASAAS_PLANS,
  AsaasApiError,
  createHostedCheckout,
  getAsaasPlan,
  readVerifiedAsaasWebhook,
  type BillingPeriod,
  type NormalizedAsaasEvent,
  type PlanCode,
} from "./asaas";
import {
  IntegrationInputError,
  boundedString,
  isRecord,
  readBoundedJson,
  type IntegrationEvent,
} from "./integration-events";
import {
  MetaApiError,
  completeEmbeddedSignup,
  downloadWhatsAppMedia,
  exchangeEmbeddedSignupCode,
  readVerifiedMetaWebhook,
  routeInboundMessage,
  hasWhatsAppMediaSignature,
  startEmbeddedSignup,
  subscribeWhatsAppBusinessAccount,
  validateMetaWebhookChallenge,
  whatsAppMediaLimit,
} from "./meta";
import {
  WhatsAppTransportError,
  baileysSessionStatus,
  destroyBaileysSession,
  metaEnabled,
  requestBaileysPairingCode,
  sendWhatsAppMediaTransport,
  sendWhatsAppTextTransport,
  startBaileysSession,
  type WhatsAppProvider,
} from "./whatsapp";
import { bridgeAuthorized, deleteBaileysAuthState } from "./baileys-auth";
import {
  OpenAIError,
  deleteKnowledgeFile,
  deleteKnowledgeStore,
  supportsAudioTranscription,
  runAgentDecision,
  synthesizeSpeech,
  transcribeAudio,
  type AgentCatalogItem,
  type AgentLeadState,
  type AgentMessage,
  type AgentRunResult,
} from "./openai";
import { notifyWorkspace, type RealtimeResource } from "./realtime";

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};
const MAX_JSON_BYTES = 32 * 1024;
const DAY_MS = 24 * 60 * 60 * 1_000;
const TRIAL_MS = 14 * DAY_MS;
const GRACE_MS = 3 * DAY_MS;
const PROCESSING_LEASE_MS = 2 * 60 * 1_000;
const PROVIDER_ID = /^[A-Za-z0-9_&-]{5,200}$/;
const CURRENT_CONNECTION_AGENT_READY_SQL = `EXISTS (
  SELECT 1 FROM bots b
  WHERE b.workspace_id = whatsapp_connections.workspace_id
    AND b.onboarded_at IS NOT NULL
    AND trim(b.name) <> '' AND trim(b.company_name) <> '' AND trim(b.business_description) <> ''
    AND (
      (b.offering_type = 'services' AND EXISTS (
        SELECT 1 FROM knowledge_files k
        WHERE k.workspace_id = b.workspace_id AND k.bot_id = b.id AND k.status = 'ready'
      ))
      OR (b.offering_type = 'products' AND EXISTS (
        SELECT 1 FROM products p WHERE p.workspace_id = b.workspace_id
      ))
      OR (b.offering_type = 'both' AND EXISTS (
        SELECT 1 FROM knowledge_files k
        WHERE k.workspace_id = b.workspace_id AND k.bot_id = b.id AND k.status = 'ready'
      ) AND EXISTS (
        SELECT 1 FROM products p WHERE p.workspace_id = b.workspace_id
      ))
    )
)`;
const INTEGRATION_KINDS = new Set<IntegrationEvent["kind"]>([
  "meta.message.received",
  "meta.status.updated",
  "meta.template.updated",
  "baileys.message.received",
  "baileys.status.updated",
  "baileys.connection.updated",
  "asaas.payment.updated",
  "asaas.subscription.updated",
]);

type Database = D1DatabaseSession;

type WorkspaceRow = {
  id: string;
  owner_id: string;
  status: string;
  plan_code: string;
  trial_starts_at: number | null;
  trial_ends_at: number | null;
};

type ConnectionRow = {
  id: string;
  workspace_id: string;
  waba_id: string;
  phone_number_id: string;
  display_phone: string;
  provider: WhatsAppProvider;
  status: string;
  connected_at?: number | null;
};

type BillingRow = {
  id: string;
  workspace_id: string;
  asaas_customer_id: string | null;
  asaas_subscription_id: string | null;
  checkout_session_id: string | null;
  plan_code: PlanCode;
  billing_cycle: BillingPeriod;
  status: string;
  current_period_end: number | null;
  grace_ends_at: number | null;
  canceled_at: number | null;
  provider_updated_at: number | null;
};

type CheckoutRow = {
  id: string;
  workspace_id: string;
  asaas_checkout_id: string | null;
  external_reference: string;
  plan_code: PlanCode;
  billing_cycle: BillingPeriod;
  checkout_url: string | null;
  status: string;
  expires_at: number | null;
};

type InboundRow = {
  message_id: string;
  message_created_at: number;
  content_expires_at: number | null;
  body: string | null;
  message_type: string;
  provider_media_id: string | null;
  provider_media_sha256: string | null;
  media_key: string | null;
  media_type: string | null;
  provider_timestamp: number | null;
  conversation_id: string;
  contact_id: string;
  mode: "bot" | "human" | "closed";
  opted_out_at: number | null;
  disclosure_sent_at: number | null;
  audio_disclosure_sent_at: number | null;
  last_inbound_at: number | null;
  workspace_status: string;
  plan_code: string;
  trial_ends_at: number | null;
  owner_email: string;
  owner_email_verified: number | boolean;
  bot_name: string;
  company_name: string;
  business_description: string;
  tone: string;
  instructions: string;
  questions_json: string;
  privacy_url: string | null;
  vector_store_id: string | null;
  bot_status: string;
  connection_id: string;
  provider: WhatsAppProvider;
  phone_number_id: string;
};

type WhatsAppMessageEvent = {
  entityId: string;
  from: string;
  timestamp: string;
  messageType: string;
  text: string | null;
  contactName?: string;
  media: {
    id: string;
    mimeType: string;
    sha256: string;
    caption: string | null;
  } | null;
};

type CatalogRow = {
  id: string;
  sku: string | null;
  name: string;
  description: string | null;
  price_cents: number;
  currency: string;
  options_json: string | null;
  available: number | boolean;
  image_key: string;
  image_media_type: string;
};

type WebhookRow = {
  status: string;
  kind: string;
  attempts: number;
  updated_at: number;
};

type ExportCleanupRow = {
  workspace_id: string;
  owner_id: string;
  owner_email: string;
  bot_id: string | null;
  vector_store_id: string | null;
  connection_id: string | null;
  whatsapp_provider: WhatsAppProvider | null;
  waba_id: string | null;
  billing_status: string | null;
};

class RouterError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "RouterError";
  }
}

function json(value: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(value), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function fail(status: number, code: string, message: string, headers?: HeadersInit): Response {
  return json({ error: message, code }, status, headers);
}

function routePath(url: URL): string {
  return url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
}

function database(env: Env): Database {
  if (!env.DB) throw new AuthConfigurationError("O binding D1 DB não está configurado.");
  return env.DB.withSession("first-primary");
}

/** Removes every private object owned by one workspace without touching another prefix. */
export async function deleteWorkspaceMedia(env: Env, workspaceId: string): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(workspaceId)) {
    throw new IntegrationInputError("INVALID_WORKSPACE", "Workspace inválido para limpeza de mídia.");
  }
  if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
  const prefix = `workspace/${workspaceId}/`;
  let cursor: string | undefined;
  do {
    const page = await env.MEDIA.list({ prefix, cursor, limit: 1_000 });
    if (page.objects.length) await env.MEDIA.delete(page.objects.map((object) => object.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

type StringSecret =
  | "APP_BASE_URL"
  | "UMI_SIGNING_SECRET"
  | "META_APP_ID"
  | "META_APP_SECRET"
  | "META_CONFIG_ID"
  | "META_SYSTEM_USER_TOKEN"
  | "META_VERIFY_TOKEN"
  | "META_GRAPH_VERSION"
  | "ASAAS_API_KEY"
  | "ASAAS_WEBHOOK_TOKEN";

function required(env: Env, name: StringSecret): string {
  const value = env[name]?.trim();
  if (!value) throw new RouterError(503, "SERVICE_NOT_CONFIGURED", `${name} não está configurado.`);
  return value;
}

function eventQueue(env: Env): Queue<unknown> {
  if (!env.EVENT_QUEUE) throw new RouterError(503, "SERVICE_NOT_CONFIGURED", "A fila de integrações não está configurada.");
  return env.EVENT_QUEUE;
}

function assertSameOrigin(request: Request, env: Env): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  const origin = request.headers.get("origin");
  let expected: string;
  try {
    expected = new URL(env.APP_BASE_URL?.trim() || request.url).origin;
  } catch {
    throw new RouterError(503, "SERVICE_NOT_CONFIGURED", "APP_BASE_URL não está configurado.");
  }
  if (!origin || origin !== expected) {
    throw new RouterError(403, "INVALID_ORIGIN", "Origem da solicitação inválida.");
  }
}

async function bodyRecord(request: Request): Promise<Record<string, unknown>> {
  const { value } = await readBoundedJson(request, MAX_JSON_BYTES);
  if (!isRecord(value)) throw new RouterError(400, "INVALID_JSON", "O corpo precisa ser um objeto JSON.");
  return value;
}

async function privateWorkspace(
  request: Request,
  env: Env,
): Promise<{ db: Database; session: UmiSession; workspace: WorkspaceRow }> {
  assertSameOrigin(request, env);
  const session = await getUmiSession(request, env);
  if (!session) throw new RouterError(401, "UNAUTHORIZED", "Entre na sua conta para continuar.");
  const db = database(env);
  const workspace = await db.prepare(
    `SELECT id, owner_id, status, plan_code, trial_starts_at, trial_ends_at
     FROM workspaces WHERE owner_id = ?1 LIMIT 1`,
  ).bind(session.userId).first<WorkspaceRow>();
  if (!workspace) throw new RouterError(409, "WORKSPACE_NOT_PROVISIONED", "Abra sua conta antes de continuar.");
  return { db, session, workspace };
}

async function assertAgentReady(db: Database, workspaceId: string): Promise<void> {
  const agent = await db.prepare(
    `SELECT name, company_name, business_description, offering_type, onboarded_at,
       (SELECT count(*) FROM knowledge_files k
         WHERE k.workspace_id = b.workspace_id AND k.bot_id = b.id AND k.status = 'ready') AS ready_files,
       (SELECT count(*) FROM products p WHERE p.workspace_id = b.workspace_id) AS products
     FROM bots b WHERE b.workspace_id = ?1 LIMIT 1`,
  ).bind(workspaceId).first<{
    name: string;
    company_name: string;
    business_description: string;
    offering_type: "services" | "products" | "both" | null;
    onboarded_at: number | null;
    ready_files: number;
    products: number;
  }>();
  if (
    !agent?.onboarded_at || !agent.name.trim() || !agent.company_name.trim()
    || !agent.business_description.trim() || !agent.offering_type
  ) {
    throw new RouterError(
      409,
      "AGENT_NOT_READY",
      "Conclua a configuração e faça um teste do agente antes de conectar o WhatsApp.",
    );
  }
  const ready = agent.offering_type === "services"
    ? agent.ready_files > 0
    : agent.offering_type === "products"
      ? agent.products > 0
      : agent.ready_files > 0 && agent.products > 0;
  if (!ready) {
    throw new RouterError(
      409,
      "AGENT_NOT_READY",
      agent.offering_type === "services"
        ? "Adicione ao menos um material pronto antes de conectar o WhatsApp."
        : agent.offering_type === "products"
          ? "Adicione ao menos um produto antes de conectar o WhatsApp."
          : "Adicione ao menos um material pronto e um produto antes de conectar o WhatsApp.",
    );
  }
}

function methodNotAllowed(...methods: string[]): Response {
  return fail(405, "METHOD_NOT_ALLOWED", "Método não permitido.", { allow: methods.join(", ") });
}

function providerEnvironment(env: Env): "sandbox" | "production" {
  return env.ENVIRONMENT === "production" ? "production" : "sandbox";
}

function asaasBaseUrl(env: Env): string {
  return providerEnvironment(env) === "production" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3";
}

type SafeAsaasState = "confirmed" | "overdue" | "refunded" | "canceled";
type CurrentAsaasState = {
  state: SafeAsaasState;
  transitionAt: number;
  periodBaseAt: number;
};

function safeAsaasState(resource: "payments" | "subscriptions", status: string): SafeAsaasState | null {
  if (resource === "subscriptions") return ["INACTIVE", "EXPIRED"].includes(status) ? "canceled" : null;
  if (["RECEIVED", "CONFIRMED", "RECEIVED_IN_CASH"].includes(status)) return "confirmed";
  if (status === "OVERDUE") return "overdue";
  if (["REFUNDED", "REFUND_REQUESTED", "CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE"].includes(status)) {
    return "refunded";
  }
  return null;
}

async function currentAsaasState(
  env: Env,
  event: IntegrationEvent,
  expected: SafeAsaasState,
): Promise<CurrentAsaasState | null> {
  const resource = event.kind === "asaas.payment.updated" ? "payments" : "subscriptions";
  let response: Response;
  try {
    response = await fetch(`${asaasBaseUrl(env)}/${resource}/${encodeURIComponent(event.entityId)}`, {
      headers: { access_token: required(env, "ASAAS_API_KEY"), "user-agent": "Umi/1.0" },
    });
  } catch {
    throw new AsaasApiError(0);
  }
  const fallback = new Date(event.receivedAt).getTime();
  if (response.status === 404) {
    return expected === "canceled"
      ? { state: "canceled", transitionAt: fallback, periodBaseAt: fallback }
      : null;
  }
  if (!response.ok) throw new AsaasApiError(response.status);
  const value = await response.json() as unknown;
  const status = isRecord(value) ? boundedString(value.status, 80) : null;
  const state = status ? safeAsaasState(resource, status) : null;
  if (!state || !isRecord(value)) return null;
  const dateKeys = state === "confirmed"
    ? ["confirmedDate", "paymentDate", "clientPaymentDate", "dateCreated", "dueDate"]
    : state === "overdue"
      ? ["dueDate", "dateCreated"]
      : [];
  let periodBaseAt = fallback;
  for (const key of dateKeys) {
    const candidate = boundedString(value[key], 64);
    if (!candidate) continue;
    const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(candidate) ? `${candidate}T12:00:00.000Z` : candidate);
    if (Number.isFinite(parsed) && parsed >= Date.UTC(2000, 0, 1) && parsed <= Date.UTC(2100, 0, 1)) {
      periodBaseAt = parsed;
      break;
    }
  }
  return { state, transitionAt: fallback, periodBaseAt };
}

function displayPhone(value: unknown): string {
  if (typeof value !== "string") throw new RouterError(400, "INVALID_PHONE", "Número do WhatsApp inválido.");
  const digits = value.replace(/\D/g, "");
  if (!/^55\d{10,11}$/.test(digits)) {
    throw new RouterError(400, "INVALID_PHONE", "O piloto aceita somente números brasileiros.");
  }
  return `+${digits}`;
}

async function verifiedMetaPhone(
  apiVersion: string,
  wabaId: string,
  phoneNumberId: string,
  accessToken: string,
): Promise<string> {
  const url = new URL(`https://graph.facebook.com/${apiVersion}/${wabaId}/phone_numbers`);
  url.searchParams.set("fields", "id,display_phone_number");
  url.searchParams.set("limit", "100");
  let response: Response;
  try {
    response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!response.ok) throw new MetaApiError(response.status, "rejected");
  const value = await response.json() as unknown;
  const phones = isRecord(value) && Array.isArray(value.data) ? value.data : [];
  const match = phones.find((item) => isRecord(item) && item.id === phoneNumberId);
  if (!isRecord(match)) {
    throw new RouterError(400, "INVALID_PHONE_OWNERSHIP", "O número informado não pertence à conta WhatsApp selecionada.");
  }
  return displayPhone(match.display_phone_number);
}

function parseQuestions(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && Boolean(item.trim())).slice(0, 3)
      : [];
  } catch {
    return [];
  }
}

function parseProductOptions(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

function agentCatalogItem(row: CatalogRow): AgentCatalogItem {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description?.slice(0, 300) ?? null,
    priceCents: row.price_cents,
    currency: row.currency,
    options: parseProductOptions(row.options_json),
    available: Boolean(row.available),
  };
}

async function workspaceCatalog(db: Database, workspaceId: string): Promise<CatalogRow[]> {
  return (await db.prepare(
    `SELECT id, sku, name, description, price_cents, currency, options_json, available,
       image_key, image_media_type FROM products
     WHERE workspace_id = ?1 ORDER BY available DESC, updated_at DESC LIMIT 100`,
  ).bind(workspaceId).all<CatalogRow>()).results;
}

function brl(cents: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function productCaption(product: CatalogRow): string {
  const options = parseProductOptions(product.options_json);
  const visibleOptions = options.slice(0, 3);
  return [
    product.name,
    brl(product.price_cents),
    product.available ? "Disponível agora" : "Indisponível no momento",
    visibleOptions.length
      ? `Opções: ${visibleOptions.join(", ")}${options.length > visibleOptions.length ? ` (+${options.length - visibleOptions.length})` : ""}`
      : null,
  ].filter(Boolean).join("\n");
}

function agentDisclosure(env: Env, row: InboundRow): string {
  return `Sou o assistente virtual da ${row.company_name}, operado com IA. Posso errar. Não envie senhas ou dados de cartão. Digite HUMANO para falar com uma pessoa. Privacidade: ${row.privacy_url ?? new URL("/privacidade", required(env, "APP_BASE_URL")).toString()}`;
}

async function blobDataUrl(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return `data:${file.type};base64,${btoa(binary)}`;
}

function addPeriod(now: number, cycle: BillingPeriod): number {
  const date = new Date(now);
  if (cycle === "annual") date.setUTCFullYear(date.getUTCFullYear() + 1);
  else date.setUTCMonth(date.getUTCMonth() + 1);
  return date.getTime();
}

async function recordAudit(
  db: Database,
  workspaceId: string,
  kind: string,
  metadata: Record<string, string | number | boolean | null> = {},
  actorUserId: string | null = null,
  id = crypto.randomUUID(),
): Promise<void> {
  await db.prepare(
    `INSERT OR IGNORE INTO audit_events (id, workspace_id, actor_user_id, kind, metadata)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  ).bind(id, workspaceId, actorUserId, kind, JSON.stringify(metadata)).run();
}

async function persistWebhookEvent(
  db: Database,
  event: IntegrationEvent,
  workspaceId: string,
  storedKind: string = event.kind,
): Promise<string> {
  const receivedAt = new Date(event.receivedAt).getTime();
  await db.prepare(
    `INSERT INTO webhook_events
       (id, workspace_id, provider, event_id, kind, entity_id, status, received_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'received', ?7, ?7)
     ON CONFLICT(provider, event_id) DO NOTHING`,
  ).bind(
    crypto.randomUUID(), workspaceId, event.provider, event.eventKey,
    storedKind, event.entityId, receivedAt,
  ).run();
  return (await db.prepare(
    "SELECT status FROM webhook_events WHERE provider = ?1 AND event_id = ?2",
  ).bind(event.provider, event.eventKey).first<string>("status")) ?? "missing";
}

async function enqueueEvents(
  db: Database,
  queue: Queue<unknown>,
  events: IntegrationEvent[],
): Promise<void> {
  for (let offset = 0; offset < events.length; offset += 100) {
    const chunk = events.slice(offset, offset + 100);
    await queue.sendBatch(chunk.map((body) => ({ body, contentType: "json" as const })));
    await db.batch(chunk.map((event) => db.prepare(
      `UPDATE webhook_events SET status = 'queued', updated_at = unixepoch() * 1000
       WHERE provider = ?1 AND event_id = ?2 AND status IN ('received', 'failed')`,
    ).bind(event.provider, event.eventKey)));
  }
}

async function persistWhatsAppInbound(
  db: Database,
  event: WhatsAppMessageEvent,
  workspaceId: string,
  mediaKey: string | null = null,
): Promise<{ inserted: boolean; messageId: string }> {
  const existing = await db.prepare(
    "SELECT id FROM messages WHERE meta_message_id = ?1 LIMIT 1",
  ).bind(event.entityId).first<string>("id");
  if (existing) return { inserted: false, messageId: existing };
  const now = Date.now();
  const timestamp = new Date(event.timestamp).getTime();
  const conversation = await db.prepare(
    `INSERT INTO conversations
       (id, workspace_id, wa_contact_id, contact_name, opt_in_source, opt_in_purpose, opt_in_version,
        opt_in_at, last_inbound_at, window_expires_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'whatsapp_inbound', 'customer_service', 'mvp-2026-07-21', ?5, ?5, ?6, ?7)
     ON CONFLICT(workspace_id, wa_contact_id) DO UPDATE SET
       contact_name = coalesce(excluded.contact_name, conversations.contact_name),
       last_inbound_at = max(coalesce(conversations.last_inbound_at, 0), excluded.last_inbound_at),
       window_expires_at = max(coalesce(conversations.window_expires_at, 0), excluded.window_expires_at),
       updated_at = excluded.updated_at
     RETURNING id`,
  ).bind(
    crypto.randomUUID(), workspaceId, event.from, event.contactName ?? null, timestamp, timestamp + DAY_MS, now,
  ).first<string>("id");
  if (!conversation) throw new Error("conversation_upsert_failed");

  const messageId = crypto.randomUUID();
  const inserted = await db.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, meta_message_id, provider_media_id, provider_media_sha256, media_key, media_type,
        direction, type, body, status, provider_timestamp, content_expires_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'inbound', ?9, ?10, 'received', ?11, ?12,
       max(?13, coalesce((SELECT max(created_at) + 1 FROM messages
         WHERE workspace_id = ?2 AND conversation_id = ?3), ?13)),
       max(?13, coalesce((SELECT max(created_at) + 1 FROM messages
         WHERE workspace_id = ?2 AND conversation_id = ?3), ?13)))
     ON CONFLICT(meta_message_id) DO NOTHING`,
  ).bind(
    messageId, workspaceId, conversation, event.entityId,
    event.media?.id ?? null,
    event.media?.sha256 ?? null,
    mediaKey,
    event.media?.mimeType ?? null,
    event.messageType === "text"
      ? "text"
      : (event.messageType === "image" || event.messageType === "audio") && event.media
        ? event.messageType
        : "unsupported",
    event.messageType === "text" ? event.text : event.media?.caption ?? null,
    timestamp, now + DAY_MS, now,
  ).run();
  return { inserted: inserted.meta.changes === 1, messageId };
}

async function metaWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method === "GET") {
    const challenge = await validateMetaWebhookChallenge(
      new URL(request.url),
      required(env, "META_VERIFY_TOKEN"),
    );
    return challenge === null
      ? new Response("Forbidden", { status: 403 })
      : new Response(challenge, { headers: { "cache-control": "no-store", "content-type": "text/plain" } });
  }
  if (request.method !== "POST") return methodNotAllowed("GET", "POST");

  const db = database(env);
  const events = await readVerifiedMetaWebhook(request, required(env, "META_APP_SECRET"));
  const queue = eventQueue(env);
  const connections = new Map<string, ConnectionRow | null>();
  const queued: IntegrationEvent[] = [];

  for (const event of events) {
    const key = `${event.wabaId}:${event.phoneNumberId}`;
    let connection = connections.get(key);
    if (connection === undefined) {
      connection = await db.prepare(
        `SELECT id, workspace_id, waba_id, phone_number_id, display_phone, provider, status
         FROM whatsapp_connections
         WHERE waba_id = ?1 AND phone_number_id = ?2 AND provider = 'meta'
           AND status = 'connected' LIMIT 1`,
      ).bind(event.wabaId, event.phoneNumberId).first<ConnectionRow>();
      connections.set(key, connection);
    }
    if (!connection) continue;

    if (event.kind === "meta.message.received") {
      const persisted = await persistWhatsAppInbound(db, event, connection.workspace_id);
      if (persisted.inserted) await notifyWorkspace(env, connection.workspace_id, ["conversations", "messages"]);
    }
    const status = await persistWebhookEvent(
      db,
      event,
      connection.workspace_id,
      event.kind === "meta.status.updated" ? `${event.kind}:${event.status}` : event.kind,
    );
    if (status === "received" || status === "failed") {
      queued.push({
        provider: event.provider,
        eventKey: event.eventKey,
        workspaceId: connection.workspace_id,
        kind: event.kind,
        entityId: event.entityId,
        receivedAt: event.receivedAt,
      });
    }
  }

  if (queued.length) await enqueueEvents(db, queue, queued);
  if (connections.size) {
    await db.batch([...connections.values()].filter((item): item is ConnectionRow => Boolean(item)).map((item) =>
      db.prepare(
        `UPDATE whatsapp_connections SET last_webhook_at = unixepoch() * 1000,
         updated_at = unixepoch() * 1000 WHERE workspace_id = ?1`,
      ).bind(item.workspace_id)
    ));
  }
  return new Response("EVENT_RECEIVED", { status: 200 });
}

function asaasReferences(value: unknown, event: NormalizedAsaasEvent): {
  customerId: string | null;
  subscriptionId: string | null;
} {
  if (!isRecord(value)) return { customerId: null, subscriptionId: null };
  const entityValue = event.kind === "asaas.payment.updated" ? value.payment : value.subscription;
  if (!isRecord(entityValue)) return { customerId: null, subscriptionId: null };
  const customerId = boundedString(entityValue.customer, 200);
  const subscriptionValue = event.kind === "asaas.subscription.updated" ? entityValue.id : entityValue.subscription;
  const subscriptionId = boundedString(subscriptionValue, 200);
  return {
    customerId: customerId && PROVIDER_ID.test(customerId) ? customerId : null,
    subscriptionId: subscriptionId && PROVIDER_ID.test(subscriptionId) ? subscriptionId : null,
  };
}

async function asaasWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const rawCopy = request.clone();
  const event = await readVerifiedAsaasWebhook(request, required(env, "ASAAS_WEBHOOK_TOKEN"));
  if (!event) return new Response("EVENT_RECEIVED", { status: 200 });

  const db = database(env);
  const checkout = event.externalReference ? await db.prepare(
    `SELECT id, workspace_id, asaas_checkout_id, external_reference, plan_code,
       billing_cycle, checkout_url, status, expires_at
     FROM checkout_sessions WHERE external_reference = ?1 LIMIT 1`,
  ).bind(event.externalReference).first<CheckoutRow>() : null;
  if (!checkout) {
    return new Response("EVENT_RECEIVED", { status: 200 });
  }
  const workspaceId = checkout.workspace_id;

  const raw = await rawCopy.json().catch(() => null) as unknown;
  const refs = asaasReferences(raw, event);
  if ((refs.customerId || refs.subscriptionId) && checkout.status === "pending") {
    await db.prepare(
      `UPDATE billing_accounts SET
         asaas_customer_id = coalesce(?1, asaas_customer_id),
         asaas_subscription_id = coalesce(?2, asaas_subscription_id)
       WHERE workspace_id = ?3 AND checkout_session_id = ?4 AND status = 'pending'`,
    ).bind(refs.customerId, refs.subscriptionId, workspaceId, checkout.id).run();
  }

  const status = await persistWebhookEvent(
    db,
    event,
    workspaceId,
    `${event.kind}:${event.entitlementState}:${checkout.id}`,
  );
  if (status === "received" || status === "failed") {
    await enqueueEvents(db, eventQueue(env), [{
      provider: event.provider,
      eventKey: event.eventKey,
      workspaceId,
      kind: event.kind,
      entityId: event.entityId,
      receivedAt: event.receivedAt,
    }]);
  }
  return new Response("EVENT_RECEIVED", { status: 200 });
}

async function startMetaConnection(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (!session.isSuper && ["canceled", "export_only"].includes(workspace.status)) {
    throw new RouterError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
  await assertAgentReady(db, workspace.id);
  const signup = await startEmbeddedSignup(
    workspace.id,
    required(env, "META_CONFIG_ID"),
    required(env, "UMI_SIGNING_SECRET"),
  );
  await db.prepare(
    `INSERT INTO webhook_events
       (id, workspace_id, provider, event_id, kind, entity_id, status)
     VALUES (?1, ?2, 'meta', ?3, 'meta.signup.nonce', ?4, 'received')`,
  ).bind(crypto.randomUUID(), workspace.id, `signup:${signup.nonce}`, signup.nonce).run();
  await recordAudit(db, workspace.id, "meta.connect.started", {}, session.userId);
  return json({
    appId: required(env, "META_APP_ID"),
    state: signup.state,
    loginOptions: signup.loginOptions,
    connected: false,
  });
}

async function completeMetaConnection(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (!session.isSuper && ["canceled", "export_only"].includes(workspace.status)) {
    throw new RouterError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
  await assertAgentReady(db, workspace.id);
  const body = await bodyRecord(request);
  const completed = await completeEmbeddedSignup({
    state: typeof body.state === "string" ? body.state : "",
    code: typeof body.code === "string" ? body.code : "",
    wabaId: typeof body.wabaId === "string" ? body.wabaId : "",
    phoneNumberId: typeof body.phoneNumberId === "string" ? body.phoneNumberId : "",
  }, workspace.id, required(env, "UMI_SIGNING_SECRET"));
  const now = Date.now();
  const claimed = await db.prepare(
    `UPDATE webhook_events SET status = 'processing', attempts = attempts + 1, updated_at = ?1
     WHERE workspace_id = ?2 AND provider = 'meta' AND event_id = ?3
       AND entity_id = ?4 AND kind = 'meta.signup.nonce' AND status = 'received'
       AND received_at >= ?5`,
  ).bind(now, workspace.id, `signup:${completed.nonce}`, completed.nonce, now - 10 * 60_000).run();
  if (claimed.meta.changes !== 1) {
    throw new RouterError(409, "SIGNUP_STATE_USED", "Esta conexão expirou ou já foi concluída.");
  }

  const reservationId = crypto.randomUUID();
  let reserved = false;
  let subscriptionAttempted = false;
  try {
    let reservationChanges = 0;
    try {
      const reservation = await db.prepare(
        `INSERT INTO whatsapp_connections
           (id, workspace_id, waba_id, phone_number_id, display_phone, provider, status, updated_at)
         SELECT ?1, ?2, ?3, ?4, '', 'meta', 'pending', ?5 FROM workspaces
         WHERE id = ?2 AND (?6 = 1 OR status NOT IN ('canceled', 'export_only'))
         ON CONFLICT(workspace_id) DO UPDATE SET
           id = excluded.id, waba_id = excluded.waba_id,
           phone_number_id = excluded.phone_number_id, display_phone = '',
           provider = 'meta', status = 'pending', connected_at = NULL, updated_at = excluded.updated_at
         WHERE whatsapp_connections.status = 'disconnected'`,
      ).bind(
        reservationId,
        workspace.id,
        completed.wabaId,
        completed.phoneNumberId,
        now,
        session.isSuper ? 1 : 0,
      ).run();
      reservationChanges = reservation.meta.changes;
    } catch (error) {
      const collision = await db.prepare(
        `SELECT workspace_id FROM whatsapp_connections
         WHERE (waba_id = ?1 OR phone_number_id = ?2) AND workspace_id <> ?3 LIMIT 1`,
      ).bind(completed.wabaId, completed.phoneNumberId, workspace.id).first<string>("workspace_id");
      if (collision) {
        throw new RouterError(
          409,
          "WHATSAPP_ALREADY_CONNECTED",
          "Este WhatsApp já está conectado a outra conta.",
        );
      }
      throw error;
    }
    if (reservationChanges !== 1) {
      const current = await db.prepare(
        "SELECT status FROM whatsapp_connections WHERE workspace_id = ?1 LIMIT 1",
      ).bind(workspace.id).first<{ status: string }>();
      const inProgress = current?.status === "pending";
      throw new RouterError(
        409,
        inProgress ? "WHATSAPP_CONNECTION_IN_PROGRESS" : "WHATSAPP_ALREADY_CONNECTED",
        inProgress
          ? "Uma conexão do WhatsApp já está em andamento."
          : "Desconecte o WhatsApp atual antes de conectar outro número.",
      );
    }
    reserved = true;

    const systemUserToken = required(env, "META_SYSTEM_USER_TOKEN");
    const apiVersion = required(env, "META_GRAPH_VERSION");
    const access = await exchangeEmbeddedSignupCode({
      apiVersion,
      appId: required(env, "META_APP_ID"),
      appSecret: required(env, "META_APP_SECRET"),
      code: completed.code,
    });
    const phone = await verifiedMetaPhone(
      apiVersion,
      completed.wabaId,
      completed.phoneNumberId,
      access.accessToken,
    );
    await verifiedMetaPhone(
      apiVersion,
      completed.wabaId,
      completed.phoneNumberId,
      systemUserToken,
    );

    subscriptionAttempted = true;
    await subscribeWhatsAppBusinessAccount({
      apiVersion,
      wabaId: completed.wabaId,
      accessToken: access.accessToken,
    });

    const [connection] = await db.batch([
      db.prepare(
        `UPDATE whatsapp_connections
         SET display_phone = ?1, status = 'connected', connected_at = ?2, updated_at = ?2
         WHERE id = ?3 AND workspace_id = ?4 AND waba_id = ?5
            AND phone_number_id = ?6 AND status = 'pending'
            AND ${CURRENT_CONNECTION_AGENT_READY_SQL}`,
      ).bind(phone, now, reservationId, workspace.id, completed.wabaId, completed.phoneNumberId),
      db.prepare(
        `UPDATE usage_monthly SET test_replies = 0, updated_at = ?1
         WHERE workspace_id = ?2
           AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND status = 'trial_pending')
           AND EXISTS (SELECT 1 FROM whatsapp_connections
             WHERE id = ?3 AND workspace_id = ?2 AND status = 'connected')`,
      ).bind(now, workspace.id, reservationId),
      db.prepare(
        `UPDATE workspaces SET status = 'trialing', plan_code = 'trial',
           trial_starts_at = ?1, trial_ends_at = ?2, updated_at = ?1
         WHERE id = ?3 AND status = 'trial_pending'
           AND EXISTS (SELECT 1 FROM whatsapp_connections
             WHERE id = ?4 AND workspace_id = ?3 AND status = 'connected')`,
      ).bind(now, now + TRIAL_MS, workspace.id, reservationId),
      db.prepare(
        `UPDATE bots SET status = 'active', updated_at = ?1
         WHERE workspace_id = ?2
           AND EXISTS (SELECT 1 FROM whatsapp_connections
             WHERE id = ?3 AND workspace_id = ?2 AND status = 'connected')`,
      ).bind(now, workspace.id, reservationId),
      db.prepare(
        `UPDATE webhook_events SET status = 'processed', processed_at = ?1, updated_at = ?1
         WHERE workspace_id = ?2 AND provider = 'meta' AND event_id = ?3
           AND EXISTS (SELECT 1 FROM whatsapp_connections
             WHERE id = ?4 AND workspace_id = ?2 AND status = 'connected')`,
      ).bind(now, workspace.id, `signup:${completed.nonce}`, reservationId),
      db.prepare(
        `INSERT OR IGNORE INTO audit_events
           (id, workspace_id, actor_user_id, kind, metadata)
         SELECT ?1, ?2, ?3, 'meta.connect.completed', '{}'
         WHERE EXISTS (SELECT 1 FROM whatsapp_connections
           WHERE id = ?4 AND workspace_id = ?2 AND status = 'connected')`,
      ).bind(crypto.randomUUID(), workspace.id, session.userId, reservationId),
    ]);
    if (connection.meta.changes !== 1) {
      throw new RouterError(
        409,
        "WHATSAPP_STATE_CHANGED",
        "A conexão mudou durante a solicitação.",
      );
    }
    return json({ connected: true, displayPhone: phone });
  } catch (error) {
    let compensationError: unknown = null;
    if (subscriptionAttempted) {
      try {
        await unsubscribeMeta(env, completed.wabaId);
      } catch (caught) {
        compensationError = caught;
        console.error(JSON.stringify({
          event: "meta_signup_compensation_failed",
          name: caught instanceof Error ? caught.name : "unknown",
        }));
      }
    }

    if (reserved) {
      try {
        if (compensationError) {
          await db.prepare(
            `UPDATE whatsapp_connections SET status = 'failed', updated_at = unixepoch() * 1000
             WHERE id = ?1 AND workspace_id = ?2 AND waba_id = ?3
               AND phone_number_id = ?4 AND status IN ('pending', 'connected')`,
          ).bind(
            reservationId,
            workspace.id,
            completed.wabaId,
            completed.phoneNumberId,
          ).run();
        } else {
          await db.prepare(
            `DELETE FROM whatsapp_connections
             WHERE id = ?1 AND workspace_id = ?2 AND waba_id = ?3 AND phone_number_id = ?4`,
          ).bind(
            reservationId,
            workspace.id,
            completed.wabaId,
            completed.phoneNumberId,
          ).run();
        }
      } catch (caught) {
        console.error(JSON.stringify({
          event: "meta_signup_local_cleanup_failed",
          name: caught instanceof Error ? caught.name : "unknown",
        }));
      }
    }

    const errorCode = compensationError
      ? "META_COMPENSATION_FAILED"
      : error instanceof RouterError
        ? error.code
        : error instanceof Error
          ? error.name
          : "unknown";
    try {
      await db.prepare(
        `UPDATE webhook_events SET status = 'failed', error_code = ?1, updated_at = unixepoch() * 1000
         WHERE workspace_id = ?2 AND provider = 'meta' AND event_id = ?3`,
      ).bind(errorCode, workspace.id, `signup:${completed.nonce}`).run();
    } catch (caught) {
      console.error(JSON.stringify({
        event: "meta_signup_nonce_update_failed",
        name: caught instanceof Error ? caught.name : "unknown",
      }));
    }
    if (compensationError) throw compensationError;
    throw error;
  }
}

async function disconnectMeta(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  const current = await db.prepare(
    `SELECT waba_id FROM whatsapp_connections
     WHERE workspace_id = ?1 AND status <> 'disconnected' LIMIT 1`,
  ).bind(workspace.id).first<string>("waba_id");
  if (!current) throw new RouterError(404, "WHATSAPP_NOT_CONNECTED", "Nenhum WhatsApp conectado.");
  await unsubscribeMeta(env, current);
  const [connection] = await db.batch([
    db.prepare(
      `UPDATE whatsapp_connections SET status = 'disconnected', updated_at = unixepoch() * 1000
       WHERE workspace_id = ?1 AND status <> 'disconnected'`,
    ).bind(workspace.id),
    db.prepare(
      "UPDATE bots SET status = 'paused', updated_at = unixepoch() * 1000 WHERE workspace_id = ?1",
    ).bind(workspace.id),
  ]);
  if (!connection.meta.changes) throw new RouterError(409, "WHATSAPP_STATE_CHANGED", "A conexão mudou durante a solicitação.");
  await recordAudit(db, workspace.id, "meta.connect.disconnected", {}, session.userId);
  return json({ connected: false });
}

function newConnectionProvider(env: Env): WhatsAppProvider {
  const provider = env.WHATSAPP_PROVIDER?.trim() || "baileys";
  if (provider !== "meta" && provider !== "baileys") {
    throw new RouterError(503, "WHATSAPP_PROVIDER_INVALID", "A conexão do WhatsApp não está configurada.");
  }
  return provider;
}

async function startWhatsAppConnection(request: Request, env: Env): Promise<Response> {
  if (newConnectionProvider(env) === "meta") {
    const response = await startMetaConnection(request, env);
    return json({ method: "embedded_signup", ...await response.json<Record<string, unknown>>() });
  }
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (!session.isSuper && ["canceled", "export_only"].includes(workspace.status)) {
    throw new RouterError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
  await assertAgentReady(db, workspace.id);
  const existing = await db.prepare(
    `SELECT id, provider, status FROM whatsapp_connections WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspace.id).first<{ id: string; provider: WhatsAppProvider; status: string }>();
  if (existing && existing.status !== "disconnected" && existing.status !== "failed") {
    if (existing.provider !== "baileys") {
      throw new RouterError(409, "WHATSAPP_ALREADY_CONNECTED", "Desconecte o WhatsApp atual antes de conectar outro número.");
    }
    const state = await startBaileysSession(env, existing.id);
    return json({ method: "qr", ...state });
  }
  const active = await db.prepare(
    `SELECT count(*) AS count FROM whatsapp_connections
     WHERE provider = 'baileys' AND status IN ('pending', 'connected')`,
  ).first<number>("count");
  if ((active ?? 0) >= 10) {
    throw new RouterError(503, "WHATSAPP_CAPACITY_REACHED", "A capacidade de conexões está temporariamente esgotada.");
  }
  const id = crypto.randomUUID();
  const placeholder = `baileys:${id}`;
  const reserved = await db.prepare(
    `INSERT INTO whatsapp_connections
       (id, workspace_id, waba_id, phone_number_id, display_phone, provider, status, updated_at)
     VALUES (?1, ?2, ?3, ?3, '', 'baileys', 'pending', unixepoch() * 1000)
     ON CONFLICT(workspace_id) DO UPDATE SET id = excluded.id, waba_id = excluded.waba_id,
       phone_number_id = excluded.phone_number_id, display_phone = '', provider = 'baileys',
       status = 'pending', connected_at = NULL, updated_at = excluded.updated_at
     WHERE whatsapp_connections.status IN ('disconnected', 'failed')`,
  ).bind(id, workspace.id, placeholder).run();
  if (reserved.meta.changes !== 1) {
    throw new RouterError(409, "WHATSAPP_STATE_CHANGED", "A conexão mudou durante a solicitação.");
  }
  try {
    const state = await startBaileysSession(env, id);
    await recordAudit(db, workspace.id, "baileys.connect.started", {}, session.userId);
    await notifyWorkspace(env, workspace.id, ["account", "connection"]);
    return json({ method: "qr", ...state });
  } catch (error) {
    const rejected = error instanceof WhatsAppTransportError
      && (error.outcome === "rejected" || error.status === 503);
    if (rejected) {
      await db.prepare(
        "DELETE FROM whatsapp_connections WHERE id = ?1 AND workspace_id = ?2 AND status = 'pending'",
      ).bind(id, workspace.id).run();
      await deleteBaileysAuthState(env, id).catch(() => undefined);
    }
    if (error instanceof WhatsAppTransportError && error.status === 503) {
      throw new RouterError(503, "WHATSAPP_CAPACITY_REACHED", "A capacidade de conexões está temporariamente esgotada.");
    }
    if (error instanceof WhatsAppTransportError && error.outcome === "unknown") {
      return json({ method: "qr", status: "reconnecting", qr: null, displayPhone: null, error: null });
    }
    throw error;
  }
}

async function whatsappConnectionStatus(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const { db, workspace } = await privateWorkspace(request, env);
  const connection = await db.prepare(
    `SELECT id, provider, status, display_phone FROM whatsapp_connections
     WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspace.id).first<{
    id: string;
    provider: WhatsAppProvider;
    status: string;
    display_phone: string;
  }>();
  if (!connection || connection.status === "disconnected") {
    return json({ method: newConnectionProvider(env) === "meta" ? "embedded_signup" : "qr", status: "disconnected", connected: false });
  }
  if (connection.status === "failed") {
    return json({
      method: connection.provider === "meta" ? "embedded_signup" : "qr",
      status: "failed",
      connected: false,
      error: "Não foi possível concluir a conexão. Tente novamente.",
    });
  }
  if (connection.provider === "meta") {
    if (!metaEnabled(env)) return json({ method: "qr", status: "disconnected", connected: false });
    return json({ method: "embedded_signup", status: connection.status, connected: connection.status === "connected", displayPhone: connection.display_phone || null });
  }
  const state = await baileysSessionStatus(env, connection.id);
  return json({ method: "qr", ...state, connected: state.status === "connected" });
}

async function completeWhatsAppConnection(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, workspace } = await privateWorkspace(request, env);
  const provider = await db.prepare(
    "SELECT provider FROM whatsapp_connections WHERE workspace_id = ?1 LIMIT 1",
  ).bind(workspace.id).first<WhatsAppProvider>("provider");
  if (provider !== "baileys") {
    if (!metaEnabled(env)) throw new RouterError(410, "META_DISABLED", "A integração Meta está temporariamente desativada.");
    return completeMetaConnection(request, env);
  }
  const connection = await db.prepare(
    `SELECT status, display_phone FROM whatsapp_connections
     WHERE workspace_id = ?1 AND provider = 'baileys' LIMIT 1`,
  ).bind(workspace.id).first<{ status: string; display_phone: string }>();
  if (connection?.status !== "connected") {
    throw new RouterError(409, "WHATSAPP_CONNECTION_PENDING", "Conclua a leitura do QR para conectar o WhatsApp.");
  }
  return json({ connected: true, displayPhone: connection.display_phone || null });
}

async function pairWhatsAppConnection(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (!session.isSuper && ["canceled", "export_only"].includes(workspace.status)) {
    throw new RouterError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
  const body = await bodyRecord(request);
  const phone = typeof body.phone === "string" ? body.phone.replace(/\D/g, "") : "";
  if (!/^55\d{10,11}$/.test(phone)) {
    throw new IntegrationInputError("INVALID_PHONE", "Informe um número brasileiro válido com DDD.");
  }
  const connection = await db.prepare(
    `SELECT id, provider, status FROM whatsapp_connections WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspace.id).first<{ id: string; provider: WhatsAppProvider; status: string }>();
  if (!connection || connection.provider !== "baileys" || !["pending", "connected"].includes(connection.status)) {
    throw new RouterError(409, "WHATSAPP_PAIR_SESSION_REQUIRED", "Inicie a conexão antes de solicitar o código.");
  }
  const result = await requestBaileysPairingCode(env, connection.id, phone);
  await recordAudit(db, workspace.id, "baileys.connect.pair_requested", {}, session.userId);
  return json(result);
}

async function disconnectWhatsApp(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  const connection = await db.prepare(
    `SELECT id, provider FROM whatsapp_connections
     WHERE workspace_id = ?1 AND status <> 'disconnected' LIMIT 1`,
  ).bind(workspace.id).first<{ id: string; provider: WhatsAppProvider }>();
  if (!connection) throw new RouterError(404, "WHATSAPP_NOT_CONNECTED", "Nenhum WhatsApp conectado.");
  if (connection.provider === "meta" && metaEnabled(env)) return disconnectMeta(request, env);
  if (connection.provider === "baileys") await destroyBaileysSession(env, connection.id);
  await db.batch([
    db.prepare(
      `UPDATE whatsapp_connections SET status = 'disconnected', updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2`,
    ).bind(connection.id, workspace.id),
    db.prepare(
      "UPDATE bots SET status = 'paused', updated_at = unixepoch() * 1000 WHERE workspace_id = ?1",
    ).bind(workspace.id),
  ]);
  await recordAudit(db, workspace.id, "baileys.connect.disconnected", {}, session.userId);
  await notifyWorkspace(env, workspace.id, ["account", "connection"]);
  return json({ connected: false });
}

async function createCheckout(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (session.isSuper) {
    throw new RouterError(403, "SUPER_BILLING_DISABLED", "A cobrança não se aplica à conta super.");
  }
  if (["canceled", "export_only"].includes(workspace.status)) {
    throw new RouterError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
  const body = await bodyRecord(request);
  const planCode = typeof body.planCode === "string" ? body.planCode : "";
  const billingPeriod = body.billingPeriod;
  const plan = getAsaasPlan(planCode);
  if (billingPeriod !== "monthly" && billingPeriod !== "annual") {
    throw new RouterError(400, "INVALID_BILLING_PERIOD", "Período de cobrança inválido.");
  }
  const now = Date.now();
  const reusable = await db.prepare(
    `SELECT id, workspace_id, asaas_checkout_id, external_reference, plan_code, billing_cycle,
       checkout_url, status, expires_at FROM checkout_sessions
     WHERE workspace_id = ?1 AND plan_code = ?2 AND billing_cycle = ?3
       AND status = 'pending' AND checkout_url IS NOT NULL AND expires_at > ?4 LIMIT 1`,
  ).bind(workspace.id, plan.code, billingPeriod, now).first<CheckoutRow>();
  if (reusable?.checkout_url) return json({ checkoutUrl: reusable.checkout_url, reused: true });
  const existingBilling = await db.prepare(
    `SELECT id, workspace_id, asaas_customer_id, asaas_subscription_id, checkout_session_id, plan_code,
       billing_cycle, status, current_period_end, grace_ends_at, canceled_at, provider_updated_at
     FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspace.id).first<BillingRow>();
  if (existingBilling && existingBilling.status !== "canceled") {
    throw new RouterError(
      409,
      existingBilling.status === "pending" ? "CHECKOUT_ALREADY_PENDING" : "PLAN_CHANGE_REQUIRES_SUPPORT",
      existingBilling.status === "pending"
        ? "Já existe um checkout em andamento."
        : "A troca de plano assistida evita duas assinaturas simultâneas.",
    );
  }
  if (existingBilling?.status === "canceled" && (existingBilling.current_period_end ?? 0) > Date.now()) {
    throw new RouterError(409, "PLAN_CHANGE_REQUIRES_SUPPORT", "O plano atual permanece válido até o fim do período pago.");
  }
  const checkoutId = crypto.randomUUID();
  const unresolved = await db.prepare(
    `SELECT 1 AS found FROM checkout_sessions WHERE workspace_id = ?1
       AND status = 'pending' AND checkout_url IS NULL LIMIT 1`,
  ).bind(workspace.id).first<number>("found");
  if (unresolved) {
    throw new RouterError(
      409,
      "CHECKOUT_RECONCILIATION_REQUIRED",
      "Já existe uma criação de checkout pendente de confirmação.",
    );
  }
  const base = new URL(required(env, "APP_BASE_URL"));
  const localBase = base.protocol === "http:" && ["localhost", "127.0.0.1"].includes(base.hostname);
  if (base.username || base.password || (base.protocol !== "https:" && !localBase)) {
    throw new RouterError(503, "SERVICE_NOT_CONFIGURED", "APP_BASE_URL precisa usar HTTPS.");
  }
  const apiKey = required(env, "ASAAS_API_KEY");
  const billingClaim = await db.prepare(
    `INSERT INTO billing_accounts
       (id, workspace_id, plan_code, billing_cycle, checkout_session_id, status, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, 'pending', ?6 FROM workspaces
     WHERE id = ?7 AND status NOT IN ('canceled', 'export_only')
     ON CONFLICT(workspace_id) DO UPDATE SET
       plan_code = excluded.plan_code, billing_cycle = excluded.billing_cycle,
       checkout_session_id = excluded.checkout_session_id,
       status = 'pending', asaas_subscription_id = NULL,
       current_period_end = NULL, grace_ends_at = NULL, canceled_at = NULL,
       provider_updated_at = NULL, updated_at = excluded.updated_at
     WHERE billing_accounts.status = 'canceled'`,
  ).bind(crypto.randomUUID(), workspace.id, plan.code, billingPeriod, checkoutId, now, workspace.id).run();
  if (billingClaim.meta.changes !== 1) {
    throw new RouterError(409, "CHECKOUT_ALREADY_PENDING", "Já existe uma cobrança ou assinatura em andamento.");
  }

  let checkout: Awaited<ReturnType<typeof createHostedCheckout>>;
  let providerStarted = false;
  try {
    await db.prepare(
      `INSERT INTO checkout_sessions
         (id, workspace_id, external_reference, plan_code, billing_cycle, status, expires_at, updated_at)
       VALUES (?1, ?2, ?1, ?3, ?4, 'pending', ?5, ?6)`,
    ).bind(checkoutId, workspace.id, plan.code, billingPeriod, now + 60 * 60_000, now).run();
    providerStarted = true;
    checkout = await createHostedCheckout({
      environment: providerEnvironment(env),
      apiKey,
      workspaceId: checkoutId,
      planCode: plan.code,
      billingPeriod,
      successUrl: new URL("/app?billing=success", base).toString(),
      cancelUrl: new URL("/app?billing=canceled", base).toString(),
      expiredUrl: new URL("/app?billing=expired", base).toString(),
    });
  } catch (error) {
    const rejected = error instanceof IntegrationInputError
      || (error instanceof AsaasApiError && error.status >= 400 && error.status < 500);
    const releaseClaim = !providerStarted || rejected;
    const statements = [db.prepare(
      `UPDATE checkout_sessions SET status = ?1, expires_at = ?2, updated_at = ?3
       WHERE id = ?4 AND checkout_url IS NULL`,
    ).bind(releaseClaim ? "failed" : "pending", now + 60 * 60_000, now, checkoutId)];
    if (releaseClaim) {
      statements.push(existingBilling
        ? db.prepare(
          `UPDATE billing_accounts SET plan_code = ?1, billing_cycle = ?2, status = ?3,
           current_period_end = ?4, grace_ends_at = ?5, canceled_at = ?6,
           asaas_subscription_id = ?7, checkout_session_id = ?8, provider_updated_at = ?9,
           updated_at = ?10 WHERE workspace_id = ?11 AND status = 'pending'`,
        ).bind(
          existingBilling.plan_code, existingBilling.billing_cycle, existingBilling.status,
          existingBilling.current_period_end, existingBilling.grace_ends_at,
          existingBilling.canceled_at, existingBilling.asaas_subscription_id,
          existingBilling.checkout_session_id, existingBilling.provider_updated_at, now, workspace.id,
        )
        : db.prepare(
          "DELETE FROM billing_accounts WHERE workspace_id = ?1 AND status = 'pending'",
        ).bind(workspace.id));
    }
    await db.batch(statements);
    await recordAudit(
      db,
      workspace.id,
      rejected ? "billing.checkout.failed" : "billing.checkout.unknown",
      { planCode: plan.code, billingPeriod },
      session.userId,
    );
    if (!providerStarted) {
      throw new RouterError(409, "CHECKOUT_IN_PROGRESS", "Já existe um checkout em criação.");
    }
    throw error;
  }
  await db.batch([
    db.prepare(
      `UPDATE checkout_sessions SET asaas_checkout_id = ?1, checkout_url = ?2,
       expires_at = ?3, updated_at = ?4 WHERE workspace_id = ?5 AND id = ?6
       AND status = 'pending' AND checkout_url IS NULL`,
    ).bind(checkout.checkoutId, checkout.checkoutUrl, now + 60 * 60_000, now, workspace.id, checkoutId),
  ]);
  await recordAudit(db, workspace.id, "billing.checkout.created", { planCode: plan.code, billingPeriod }, session.userId);
  return json({ checkoutUrl: checkout.checkoutUrl, reused: false });
}

async function billingStatus(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (session.isSuper) {
    throw new RouterError(403, "SUPER_BILLING_DISABLED", "A cobrança não se aplica à conta super.");
  }
  const [billing, checkout] = await Promise.all([
    db.prepare(
      `SELECT id, workspace_id, asaas_customer_id, asaas_subscription_id, checkout_session_id, plan_code,
       billing_cycle, status, current_period_end, grace_ends_at, canceled_at, provider_updated_at
       FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
    ).bind(workspace.id).first<BillingRow>(),
    db.prepare(
      `SELECT id, asaas_checkout_id, external_reference, plan_code, billing_cycle,
       checkout_url, status, expires_at FROM checkout_sessions
       WHERE workspace_id = ?1 ORDER BY updated_at DESC LIMIT 1`,
    ).bind(workspace.id).first<CheckoutRow>(),
  ]);
  return json({
    workspace: { status: workspace.status, planCode: workspace.plan_code },
    billing: billing ? {
      planCode: billing.plan_code,
      billingPeriod: billing.billing_cycle,
      status: billing.status,
      currentPeriodEnd: billing.current_period_end,
      graceEndsAt: billing.grace_ends_at,
    } : null,
    checkout: checkout ? {
      planCode: checkout.plan_code,
      billingPeriod: checkout.billing_cycle,
      status: checkout.status,
      expiresAt: checkout.expires_at,
    } : null,
  });
}

async function deleteAsaasSubscription(env: Env, subscriptionId: string): Promise<void> {
  if (!PROVIDER_ID.test(subscriptionId)) {
    throw new IntegrationInputError("INVALID_SUBSCRIPTION", "Assinatura Asaas inválida.");
  }
  let response: Response;
  try {
    response = await fetch(`${asaasBaseUrl(env)}/subscriptions/${subscriptionId}`, {
      method: "DELETE",
      headers: { access_token: required(env, "ASAAS_API_KEY"), "user-agent": "Umi/1.0" },
    });
  } catch {
    throw new AsaasApiError(0);
  }
  if (!response.ok && response.status !== 404) throw new AsaasApiError(response.status);
}

/** Stops external recurring/message delivery before the account owner is deleted. */
export async function prepareWorkspaceDeletion(env: Env, workspaceId: string): Promise<void> {
  const db = database(env);
  const workspaceBefore = await db.prepare(
    "SELECT status FROM workspaces WHERE id = ?1 LIMIT 1",
  ).bind(workspaceId).first<string>("status");
  if (!workspaceBefore) {
    throw new IntegrationInputError("WORKSPACE_NOT_FOUND", "A conta não está disponível para exclusão.");
  }
  const billingBefore = await db.prepare(
    `SELECT status, billing_cycle, asaas_subscription_id
     FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspaceId).first<{
    status: string;
    billing_cycle: BillingPeriod;
    asaas_subscription_id: string | null;
  }>();
  if (billingBefore?.status === "pending") {
    throw new IntegrationInputError(
      "BILLING_PENDING",
      "A cobrança pendente precisa ser resolvida antes da exclusão.",
    );
  }
  if (billingBefore && billingBefore.status !== "canceled"
    && billingBefore.billing_cycle === "monthly"
    && (!billingBefore.asaas_subscription_id || !PROVIDER_ID.test(billingBefore.asaas_subscription_id))) {
    throw new IntegrationInputError(
      "SUBSCRIPTION_PENDING",
      "A assinatura ainda não possui identificador para cancelamento seguro.",
    );
  }
  const claimTime = Date.now();
  let claimed = false;
  if (workspaceBefore !== "canceled" && workspaceBefore !== "export_only") {
    const result = await db.prepare(
      `UPDATE workspaces SET status = 'canceled', updated_at = ?1
       WHERE id = ?2 AND status = ?3`,
    ).bind(claimTime, workspaceId, workspaceBefore).run();
    if (result.meta.changes !== 1) {
      throw new IntegrationInputError("WORKSPACE_CHANGED", "A conta mudou durante a exclusão. Tente novamente.");
    }
    claimed = true;
  }
  const [billing, whatsapp] = await Promise.all([
    db.prepare(
      `SELECT status, billing_cycle, asaas_subscription_id
       FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
    ).bind(workspaceId).first<{
      status: string;
      billing_cycle: BillingPeriod;
      asaas_subscription_id: string | null;
    }>(),
    db.prepare(
      `SELECT id, provider, waba_id FROM whatsapp_connections
       WHERE workspace_id = ?1 AND status <> 'disconnected' LIMIT 1`,
    ).bind(workspaceId).first<{ id: string; provider: WhatsAppProvider; waba_id: string }>(),
  ]);
  if (billing?.status === "pending") {
    if (claimed) {
      await db.prepare(
        `UPDATE workspaces SET status = ?1, updated_at = unixepoch() * 1000
         WHERE id = ?2 AND status = 'canceled' AND updated_at = ?3`,
      ).bind(workspaceBefore, workspaceId, claimTime).run();
    }
    throw new IntegrationInputError(
      "BILLING_PENDING",
      "A cobrança pendente precisa ser resolvida antes da exclusão.",
    );
  }
  if (billing && billing.status !== "canceled" && billing.billing_cycle === "monthly"
    && (!billing.asaas_subscription_id || !PROVIDER_ID.test(billing.asaas_subscription_id))) {
    if (claimed) {
      await db.prepare(
        `UPDATE workspaces SET status = ?1, updated_at = unixepoch() * 1000
         WHERE id = ?2 AND status = 'canceled' AND updated_at = ?3`,
      ).bind(workspaceBefore, workspaceId, claimTime).run();
    }
    throw new IntegrationInputError(
      "SUBSCRIPTION_PENDING",
      "A assinatura ainda não possui identificador para cancelamento seguro.",
    );
  }
  if (billing && billing.status !== "canceled" && billing.billing_cycle === "monthly") {
    await deleteAsaasSubscription(env, billing.asaas_subscription_id!);
  }
  if (whatsapp?.provider === "meta") await unsubscribeMeta(env, whatsapp.waba_id);
  if (whatsapp?.provider === "baileys") {
    try {
      await destroyBaileysSession(env, whatsapp.id);
    } catch {
      console.error(JSON.stringify({ event: "baileys_remote_logout_unknown", connectionId: whatsapp.id }));
    }
    await deleteBaileysAuthState(env, whatsapp.id);
  }
  await db.batch([
    db.prepare(
      `UPDATE billing_accounts SET status = 'canceled', canceled_at = coalesce(canceled_at, ?1),
       updated_at = ?1 WHERE workspace_id = ?2 AND status NOT IN ('refunded', 'chargeback')`,
    ).bind(Date.now(), workspaceId),
    db.prepare(
      `UPDATE whatsapp_connections SET status = 'disconnected', updated_at = ?1
       WHERE workspace_id = ?2`,
    ).bind(Date.now(), workspaceId),
    db.prepare(
      "UPDATE bots SET status = 'paused', updated_at = ?1 WHERE workspace_id = ?2",
    ).bind(Date.now(), workspaceId),
  ]);
}

async function cancelBilling(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return methodNotAllowed("POST");
  const { db, session, workspace } = await privateWorkspace(request, env);
  if (session.isSuper) {
    throw new RouterError(403, "SUPER_BILLING_DISABLED", "A cobrança não se aplica à conta super.");
  }
  const billing = await db.prepare(
    `SELECT id, workspace_id, asaas_customer_id, asaas_subscription_id, checkout_session_id, plan_code,
       billing_cycle, status, current_period_end, grace_ends_at, canceled_at, provider_updated_at
     FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(workspace.id).first<BillingRow>();
  if (!billing) throw new RouterError(404, "SUBSCRIPTION_NOT_FOUND", "Assinatura não encontrada.");
  if (billing.status === "canceled") return json({ canceled: true, currentPeriodEnd: billing.current_period_end });
  if (billing.billing_cycle === "monthly") {
    if (!billing.asaas_subscription_id || !PROVIDER_ID.test(billing.asaas_subscription_id)) {
      throw new RouterError(409, "SUBSCRIPTION_PENDING", "A assinatura ainda está sendo confirmada pelo Asaas.");
    }
    await deleteAsaasSubscription(env, billing.asaas_subscription_id);
  }
  const now = Date.now();
  await db.batch([
    db.prepare(
      `UPDATE billing_accounts SET status = 'canceled', canceled_at = ?1,
       updated_at = ?1 WHERE workspace_id = ?2`,
    ).bind(now, workspace.id),
    db.prepare(
      `UPDATE workspaces SET status = CASE
         WHEN ?1 IS NULL OR ?1 <= ?2 THEN 'export_only' ELSE status END,
       export_until = CASE WHEN ?1 IS NULL OR ?1 <= ?2 THEN ?3 ELSE export_until END,
       updated_at = ?2 WHERE id = ?4`,
    ).bind(billing.current_period_end, now, now + 30 * DAY_MS, workspace.id),
  ]);
  await recordAudit(db, workspace.id, "billing.subscription.canceled", {}, session.userId);
  return json({ canceled: true, currentPeriodEnd: billing.current_period_end });
}

function validBridgeString(value: unknown, max: number): string | null {
  return boundedString(value, max);
}

async function bridgePayload(request: Request): Promise<{ value: Record<string, unknown>; file: Blob | null }> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > 17 * 1024 * 1024) {
    throw new IntegrationInputError("PAYLOAD_TOO_LARGE", "A mídia excede o limite permitido.");
  }
  if (contentType.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const metadata = form.get("metadata");
    const file = form.get("file");
    if (typeof metadata !== "string" || metadata.length > MAX_JSON_BYTES) {
      throw new IntegrationInputError("INVALID_BAILEYS_EVENT", "O evento interno é inválido.");
    }
    let value: unknown;
    try {
      value = JSON.parse(metadata);
    } catch {
      throw new IntegrationInputError("INVALID_BAILEYS_EVENT", "O evento interno é inválido.");
    }
    if (!isRecord(value) || !(file instanceof Blob)) {
      throw new IntegrationInputError("INVALID_BAILEYS_EVENT", "O evento interno é inválido.");
    }
    return { value, file };
  }
  const { value } = await readBoundedJson(request, MAX_JSON_BYTES);
  if (!isRecord(value)) throw new IntegrationInputError("INVALID_BAILEYS_EVENT", "O evento interno é inválido.");
  return { value, file: null };
}

async function activateBaileysConnection(
  db: Database,
  env: Env,
  connection: ConnectionRow,
  displayPhone: string,
  occurredAt: number,
  eventKey: string,
): Promise<boolean> {
  const now = Date.now();
  const latestGuard = (entity: number, time: number, key: number) => `NOT EXISTS (
    SELECT 1 FROM webhook_events
    WHERE provider = 'baileys' AND entity_id = ?${entity}
      AND kind LIKE 'baileys.connection.updated:%'
      AND (received_at > ?${time} OR (received_at = ?${time} AND event_id > ?${key}))
  )`;
  const restoreEstablishedConnection = async (): Promise<true> => {
    const restored = await db.prepare(
      `UPDATE whatsapp_connections SET display_phone = ?1, status = 'connected', updated_at = ?2
       WHERE id = ?3 AND provider = 'baileys' AND connected_at IS NOT NULL
         AND status IN ('pending', 'connected') AND ${latestGuard(3, 4, 5)}`,
    ).bind(displayPhone, now, connection.id, occurredAt, eventKey).run();
    if (restored.meta.changes !== 1) throw new Error("baileys_connection_state_changed");
    await recordAudit(
      db,
      connection.workspace_id,
      "baileys.reconnect.automation_paused",
      {},
      null,
      `baileys-reconnect-paused:${eventKey}`,
    );
    return true;
  };
  const rejectActivation = async (error: RouterError): Promise<false> => {
    await db.batch([
      db.prepare(
        `UPDATE whatsapp_connections SET status = 'failed', updated_at = ?1
         WHERE id = ?2 AND provider = 'baileys' AND status IN ('pending', 'connected', 'failed')
           AND ${latestGuard(2, 3, 4)}`,
      ).bind(now, connection.id, occurredAt, eventKey),
      db.prepare(
        `UPDATE bots SET status = 'paused', updated_at = max(?1, updated_at + 1)
         WHERE workspace_id = ?2
           AND EXISTS (SELECT 1 FROM whatsapp_connections WHERE id = ?3 AND status = 'failed')`,
      ).bind(now, connection.workspace_id, connection.id),
      db.prepare(
        `INSERT OR IGNORE INTO audit_events (id, workspace_id, kind, metadata)
         VALUES (?1, ?2, 'baileys.connect.rejected', ?3)`,
      ).bind(
        `baileys-readiness:${eventKey}`,
        connection.workspace_id,
        JSON.stringify({ code: error.code }),
      ),
    ]);
    let cleanupFailure: unknown = null;
    try {
      await destroyBaileysSession(env, connection.id, false);
    } catch (cleanupError) {
      if (!(cleanupError instanceof WhatsAppTransportError && cleanupError.status === 404)) {
        cleanupFailure = cleanupError;
        console.error(JSON.stringify({
          event: "baileys_rejected_session_cleanup_failed",
          name: cleanupError instanceof Error ? cleanupError.name : "unknown",
        }));
      }
    }
    try {
      await deleteBaileysAuthState(env, connection.id);
    } catch (cleanupError) {
      cleanupFailure ??= cleanupError;
      console.error(JSON.stringify({
        event: "baileys_rejected_auth_cleanup_failed",
        name: cleanupError instanceof Error ? cleanupError.name : "unknown",
      }));
    }
    if (cleanupFailure) {
      await db.prepare(
        `UPDATE webhook_events SET status = 'failed', kind = 'baileys.connection.updated:cleanup',
         error_code = 'BAILEYS_CLEANUP_REQUIRED', updated_at = ?1
         WHERE provider = 'baileys' AND event_id = ?2 AND workspace_id = ?3`,
      ).bind(now, eventKey, connection.workspace_id).run();
      try {
        await enqueueEvents(db, eventQueue(env), [{
          provider: "baileys",
          eventKey,
          workspaceId: connection.workspace_id,
          kind: "baileys.connection.updated",
          entityId: connection.id,
          receivedAt: new Date(occurredAt).toISOString(),
        }]);
      } catch {
        // The failed webhook remains eligible for the scheduled recovery pass.
      }
      throw cleanupFailure;
    }
    await db.prepare(
      `UPDATE webhook_events SET status = 'processed', error_code = 'AGENT_NOT_READY',
       processed_at = ?1, updated_at = ?1
       WHERE provider = 'baileys' AND event_id = ?2 AND workspace_id = ?3`,
    ).bind(now, eventKey, connection.workspace_id).run();
    console.warn(JSON.stringify({ event: "baileys_activation_rejected", code: error.code }));
    return false;
  };
  if (connection.status === "failed" && connection.connected_at == null) {
    return rejectActivation(new RouterError(409, "AGENT_NOT_READY", "A configuração do agente não está pronta."));
  }
  try {
    await assertAgentReady(db, connection.workspace_id);
  } catch (error) {
    if (!(error instanceof RouterError) || error.code !== "AGENT_NOT_READY") throw error;
    if (connection.connected_at != null) return restoreEstablishedConnection();
    return rejectActivation(error);
  }
  const [updated] = await db.batch([
    db.prepare(
      `UPDATE whatsapp_connections SET display_phone = ?1, status = 'connected',
       connected_at = coalesce(connected_at, ?2), updated_at = ?2
       WHERE id = ?3 AND provider = 'baileys' AND (
         status IN ('pending', 'connected')
         OR (status = 'disconnected' AND EXISTS (
           SELECT 1 FROM webhook_events
           WHERE provider = 'baileys' AND entity_id = ?3
             AND kind LIKE 'baileys.connection.updated:%'
             AND (received_at < ?4 OR (received_at = ?4 AND event_id < ?5))
         ))
        ) AND ${latestGuard(3, 4, 5)}
          AND ${CURRENT_CONNECTION_AGENT_READY_SQL}`,
    ).bind(displayPhone, now, connection.id, occurredAt, eventKey),
    db.prepare(
      `UPDATE usage_monthly SET test_replies = 0, updated_at = ?1
       WHERE workspace_id = ?2
         AND EXISTS (SELECT 1 FROM workspaces WHERE id = ?2 AND status = 'trial_pending')
         AND EXISTS (SELECT 1 FROM whatsapp_connections WHERE id = ?3 AND status = 'connected')
         AND ${latestGuard(3, 4, 5)}`,
    ).bind(now, connection.workspace_id, connection.id, occurredAt, eventKey),
    db.prepare(
      `UPDATE workspaces SET status = 'trialing', plan_code = 'trial',
       trial_starts_at = ?1, trial_ends_at = ?2, updated_at = ?1
       WHERE id = ?3 AND status = 'trial_pending'
         AND EXISTS (SELECT 1 FROM whatsapp_connections WHERE id = ?4 AND status = 'connected')
         AND ${latestGuard(4, 5, 6)}`,
    ).bind(now, now + TRIAL_MS, connection.workspace_id, connection.id, occurredAt, eventKey),
    db.prepare(
      `UPDATE bots SET status = 'active', updated_at = ?1 WHERE workspace_id = ?2
       AND EXISTS (SELECT 1 FROM whatsapp_connections WHERE id = ?3 AND status = 'connected')
       AND ${latestGuard(3, 4, 5)}`,
    ).bind(now, connection.workspace_id, connection.id, occurredAt, eventKey),
  ]);
  if (!updated.meta.changes) {
    try {
      await assertAgentReady(db, connection.workspace_id);
    } catch (error) {
      if (!(error instanceof RouterError) || error.code !== "AGENT_NOT_READY") throw error;
      if (connection.connected_at != null) return restoreEstablishedConnection();
      return rejectActivation(error);
    }
    throw new Error("baileys_connection_state_changed");
  }
  await recordAudit(
    db,
    connection.workspace_id,
    "baileys.connect.completed",
    {},
    null,
    `baileys-connected:${connection.id}`,
  );
  return true;
}

function bridgeConnection(value: Record<string, unknown>): string | null {
  const connectionId = validBridgeString(value.connectionId, 64);
  return connectionId && /^[0-9a-f-]{36}$/i.test(connectionId) ? connectionId : null;
}

/** Binding-only endpoint used by the Container for auth-independent state and events. */
export async function handleBaileysInternalRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (!bridgeAuthorized(request, env)) return fail(401, "UNAUTHORIZED", "Token do bridge ausente ou inválido.");
  const db = database(env);
  if (url.pathname === "/sessions" && request.method === "GET") {
    const rows = await db.prepare(
      `SELECT id FROM whatsapp_connections
       WHERE provider = 'baileys' AND status IN ('pending', 'connected') ORDER BY created_at LIMIT 10`,
    ).all<{ id: string }>();
    return json({ sessions: rows.results.map((row) => row.id) });
  }
  if (url.pathname !== "/events" || request.method !== "POST") {
    return fail(404, "NOT_FOUND", "Recurso interno não encontrado.");
  }
  try {
    const { value, file } = await bridgePayload(request);
    const connectionId = bridgeConnection(value);
    const type = value.type;
    if (!connectionId || !["message", "status", "connection"].includes(String(type))) {
      throw new IntegrationInputError("INVALID_BAILEYS_EVENT", "O evento interno é inválido.");
    }
    const connection = await db.prepare(
      `SELECT id, workspace_id, waba_id, phone_number_id, display_phone, provider, status, connected_at
       FROM whatsapp_connections WHERE id = ?1 AND provider = 'baileys' LIMIT 1`,
    ).bind(connectionId).first<ConnectionRow>();
    if (!connection) return fail(404, "WHATSAPP_CONNECTION_NOT_FOUND", "A conexão não existe.");
    const rawOccurredAt = type === "connection" ? validBridgeString(value.occurredAt, 64) : null;
    const occurredAtMs = rawOccurredAt ? new Date(rawOccurredAt).getTime() : NaN;
    const eventSequence = type === "connection" && Number.isInteger(value.eventSequence)
      ? Number(value.eventSequence)
      : 0;
    if (type === "connection" && rawOccurredAt && !Number.isFinite(occurredAtMs)) {
      throw new IntegrationInputError("INVALID_BAILEYS_CONNECTION", "O horário interno é inválido.");
    }
    const receivedAt = Number.isFinite(occurredAtMs)
      ? new Date(occurredAtMs).toISOString()
      : new Date().toISOString();
    let staleConnectionEvent = type === "connection"
      && (!Number.isFinite(occurredAtMs) || eventSequence < 1);
    let persistedConnectionState: string | null = null;
    let event: IntegrationEvent;
    let storedKind: string;

    if (type === "message") {
      const rawMessageId = validBridgeString(value.messageId, 300);
      const from = validBridgeString(value.from, 20);
      const timestamp = validBridgeString(value.timestamp, 64);
      const messageType = validBridgeString(value.messageType, 20);
      const text = value.text === null || value.text === undefined ? null : validBridgeString(value.text, 4_096);
      const contactName = validBridgeString(value.contactName, 160);
      if (!rawMessageId || !from || !/^55\d{10,11}$/.test(from) || !timestamp
        || !Number.isFinite(new Date(timestamp).getTime()) || !messageType
        || !["text", "image", "audio", "unsupported"].includes(messageType)) {
        throw new IntegrationInputError("INVALID_BAILEYS_MESSAGE", "A mensagem interna é inválida.");
      }
      if (messageType === "text" && !text) {
        throw new IntegrationInputError("INVALID_BAILEYS_MESSAGE", "A mensagem interna é inválida.");
      }
      const entityId = `${connectionId}:${rawMessageId}`;
      let media: WhatsAppMessageEvent["media"] = null;
      let mediaKey: string | null = null;
      if (messageType === "image" || messageType === "audio") {
        const mimeType = file?.type.toLowerCase() ?? "";
        const limit = whatsAppMediaLimit(messageType, mimeType);
        if (!file || !limit || file.size > limit) {
          throw new IntegrationInputError("INVALID_BAILEYS_MEDIA", "A mídia recebida é inválida.");
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!hasWhatsAppMediaSignature(bytes.subarray(0, 64), mimeType)) {
          throw new IntegrationInputError("INVALID_BAILEYS_MEDIA", "A assinatura da mídia é inválida.");
        }
        const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
          byte.toString(16).padStart(2, "0")
        ).join("");
        mediaKey = `workspace/${connection.workspace_id}/messages/${crypto.randomUUID()}/inbound`;
        if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
        await env.MEDIA.put(mediaKey, bytes, {
          httpMetadata: { contentType: mimeType },
          customMetadata: { sha256, source: "baileys" },
        });
        media = { id: entityId, mimeType, sha256, caption: messageType === "image" ? text : null };
      } else if (file) {
        throw new IntegrationInputError("INVALID_BAILEYS_MEDIA", "A mensagem não aceita mídia.");
      }
      try {
        const persisted = await persistWhatsAppInbound(db, {
          entityId,
         from,
         timestamp,
         messageType,
         text,
         ...(contactName ? { contactName } : {}),
         media,
        }, connection.workspace_id, mediaKey);
        if (persisted.inserted) await notifyWorkspace(env, connection.workspace_id, ["conversations", "messages"]);
        if (!persisted.inserted && mediaKey && env.MEDIA) await env.MEDIA.delete(mediaKey);
      } catch (error) {
        if (mediaKey && env.MEDIA) await env.MEDIA.delete(mediaKey);
        throw error;
      }
      event = {
        provider: "baileys",
        eventKey: `baileys:message:${entityId}`,
        workspaceId: connection.workspace_id,
        kind: "baileys.message.received",
        entityId,
        receivedAt,
      };
      storedKind = event.kind;
    } else if (type === "status") {
      const rawMessageId = validBridgeString(value.messageId, 300);
      const status = validBridgeString(value.status, 20);
      const timestamp = validBridgeString(value.timestamp, 64);
      if (!rawMessageId || !status || !timestamp
        || !["sent", "delivered", "read", "failed"].includes(status)
        || !Number.isFinite(new Date(timestamp).getTime())) {
        throw new IntegrationInputError("INVALID_BAILEYS_STATUS", "O recibo interno é inválido.");
      }
      const entityId = `${connectionId}:${rawMessageId}`;
      event = {
        provider: "baileys",
        eventKey: `baileys:status:${entityId}:${status}:${timestamp}`,
        workspaceId: connection.workspace_id,
        kind: "baileys.status.updated",
        entityId,
        receivedAt,
      };
      storedKind = `${event.kind}:${status}`;
    } else {
      const status = validBridgeString(value.status, 20);
      const rawPhone = validBridgeString(value.displayPhone, 32) ?? "";
      const displayPhone = /^55\d{10,11}$/.test(rawPhone) ? rawPhone : "";
      if (!status || !["pending", "connected", "reconnecting", "failed", "logged_out"].includes(status)) {
        throw new IntegrationInputError("INVALID_BAILEYS_CONNECTION", "O estado interno é inválido.");
      }
      const disconnectCode = Number(value.disconnectCode);
      if (status === "reconnecting" && Number.isInteger(disconnectCode) && disconnectCode >= 100 && disconnectCode <= 599) {
        console.warn(JSON.stringify({ event: "baileys_connection_closed", code: disconnectCode }));
      }
      event = {
        provider: "baileys",
        eventKey: `baileys:connection:${connectionId}:${Number.isFinite(occurredAtMs) ? occurredAtMs : Date.now()}:${String(eventSequence).padStart(12, "0")}:${status}`,
        workspaceId: connection.workspace_id,
        kind: "baileys.connection.updated",
        entityId: connectionId,
        receivedAt,
      };
      storedKind = `${event.kind}:${status}`;
      persistedConnectionState = await persistWebhookEvent(db, event, connection.workspace_id, storedKind);
      if (Number.isFinite(occurredAtMs)) {
        const latest = await db.prepare(
          `SELECT received_at, event_id FROM webhook_events
           WHERE provider = 'baileys' AND entity_id = ?1 AND kind LIKE 'baileys.connection.updated:%'
           ORDER BY received_at DESC, event_id DESC LIMIT 1`,
        ).bind(connectionId).first<{ received_at: number; event_id: string }>();
        staleConnectionEvent = Boolean(latest && (
          latest.received_at > occurredAtMs
          || (latest.received_at === occurredAtMs && latest.event_id > event.eventKey)
        ));
      }
      if (
        !staleConnectionEvent && status === "connected"
        && (persistedConnectionState === "received" || persistedConnectionState === "failed")
      ) {
        const activated = await activateBaileysConnection(
          db,
          env,
          connection,
          displayPhone,
          occurredAtMs,
          event.eventKey,
        );
        if (!activated) persistedConnectionState = "processed";
      }
      if (!staleConnectionEvent && (status === "pending" || status === "reconnecting")) {
        await db.prepare(
          `UPDATE whatsapp_connections SET status = 'pending', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND provider = 'baileys' AND status IN ('pending', 'connected')
             AND NOT EXISTS (
               SELECT 1 FROM webhook_events
               WHERE provider = 'baileys' AND entity_id = ?1
                 AND kind LIKE 'baileys.connection.updated:%'
                 AND (received_at > ?2 OR (received_at = ?2 AND event_id > ?3))
             )`,
        ).bind(connectionId, occurredAtMs, event.eventKey).run();
      }
      if (!staleConnectionEvent && (status === "failed" || status === "logged_out")) {
        await db.batch([
          db.prepare(
            `UPDATE whatsapp_connections SET status = ?1, updated_at = unixepoch() * 1000
             WHERE id = ?2 AND NOT EXISTS (
               SELECT 1 FROM webhook_events
               WHERE provider = 'baileys' AND entity_id = ?2
                 AND kind LIKE 'baileys.connection.updated:%'
                 AND (received_at > ?3 OR (received_at = ?3 AND event_id > ?4))
             )`,
          ).bind(status === "logged_out" ? "disconnected" : "failed", connectionId, occurredAtMs, event.eventKey),
          db.prepare(
            `UPDATE bots SET status = 'paused', updated_at = unixepoch() * 1000
             WHERE workspace_id = ?1 AND EXISTS (
               SELECT 1 FROM whatsapp_connections
               WHERE id = ?2 AND status = ?3
             )`,
          ).bind(connection.workspace_id, connectionId, status === "logged_out" ? "disconnected" : "failed"),
        ]);
      }
    }
    const state = persistedConnectionState ?? await persistWebhookEvent(db, event, connection.workspace_id, storedKind);
    if (state === "received" || state === "failed") await enqueueEvents(db, eventQueue(env), [event]);
    const liveResources: RealtimeResource[] = type === "connection"
      ? ["account", "connection"]
      : type === "status" ? ["messages"] : ["conversations", "messages"];
    await notifyWorkspace(env, connection.workspace_id, liveResources);
    return json({ accepted: true });
  } catch (error) {
    if (error instanceof IntegrationInputError) return fail(400, error.code, error.message);
    console.error(JSON.stringify({ event: "baileys_internal_event_failed", name: error instanceof Error ? error.name : "unknown" }));
    return fail(500, "INTERNAL_ERROR", "O evento interno não foi persistido.");
  }
}

const PRIVATE_ROUTES = new Set([
  "/api/whatsapp/connect/start",
  "/api/whatsapp/connect/status",
  "/api/whatsapp/connect/complete",
  "/api/whatsapp/connect/disconnect",
  "/api/whatsapp/connect/pair",
  "/api/meta/connect/start",
  "/api/meta/connect/complete",
  "/api/meta/connect/disconnect",
  "/api/billing/checkout",
  "/api/billing/status",
  "/api/billing/cancel",
]);

/** Routes integration webhooks and authenticated setup/billing endpoints. */
export async function handleIntegrationHttp(request: Request, env: Env): Promise<Response | null> {
  const path = routePath(new URL(request.url));
  if (path !== "/webhooks/meta" && path !== "/webhooks/asaas" && !PRIVATE_ROUTES.has(path)) return null;
  if (!metaEnabled(env) && (path === "/webhooks/meta" || path.startsWith("/api/meta/"))) {
    return fail(410, "META_DISABLED", "A integração Meta está temporariamente desativada.");
  }
  try {
    if (path === "/webhooks/meta") return await metaWebhook(request, env);
    if (path === "/webhooks/asaas") return await asaasWebhook(request, env);
    if (path === "/api/whatsapp/connect/start") return await startWhatsAppConnection(request, env);
    if (path === "/api/whatsapp/connect/status") return await whatsappConnectionStatus(request, env);
    if (path === "/api/whatsapp/connect/complete") return await completeWhatsAppConnection(request, env);
    if (path === "/api/whatsapp/connect/disconnect") return await disconnectWhatsApp(request, env);
    if (path === "/api/whatsapp/connect/pair") return await pairWhatsAppConnection(request, env);
    if (path === "/api/meta/connect/start") return await startMetaConnection(request, env);
    if (path === "/api/meta/connect/complete") return await completeMetaConnection(request, env);
    if (path === "/api/meta/connect/disconnect") return await disconnectMeta(request, env);
    if (path === "/api/billing/checkout") return await createCheckout(request, env);
    if (path === "/api/billing/status") return await billingStatus(request, env);
    if (path === "/api/billing/cancel") return await cancelBilling(request, env);
    return null;
  } catch (error) {
    if (error instanceof RouterError) return fail(error.status, error.code, error.message);
    if (error instanceof IntegrationInputError) {
      const status = ["INVALID_SIGNATURE", "INVALID_TOKEN"].includes(error.code) ? 401 : 400;
      return fail(status, error.code, error.message);
    }
    if (error instanceof AuthConfigurationError) {
      return fail(503, "SERVICE_NOT_CONFIGURED", "O serviço ainda não está configurado.");
    }
    if (error instanceof MetaApiError || error instanceof AsaasApiError || error instanceof WhatsAppTransportError) {
      return fail(502, "PROVIDER_ERROR", "O provedor não concluiu a solicitação.");
    }
    console.error(JSON.stringify({ event: "integration_http_error", name: error instanceof Error ? error.name : "unknown" }));
    return fail(500, "INTERNAL_ERROR", "Não foi possível concluir a solicitação.");
  }
}

function integrationEvent(value: unknown): IntegrationEvent | null {
  if (!isRecord(value)) return null;
  const provider = value.provider;
  const kind = value.kind;
  const eventKey = boundedString(value.eventKey, 1_024);
  const workspaceId = boundedString(value.workspaceId, 128);
  const entityId = boundedString(value.entityId, 512);
  const receivedAt = boundedString(value.receivedAt, 64);
  if (
    (provider !== "meta" && provider !== "baileys" && provider !== "asaas")
    || typeof kind !== "string" || !INTEGRATION_KINDS.has(kind as IntegrationEvent["kind"])
    || !eventKey || !workspaceId || !entityId || !receivedAt
    || !Number.isFinite(new Date(receivedAt).getTime())
    || !kind.startsWith(`${provider}.`)
  ) return null;
  return {
    provider,
    kind: kind as IntegrationEvent["kind"],
    eventKey,
    workspaceId,
    entityId,
    receivedAt,
  };
}

async function claimWebhook(db: Database, event: IntegrationEvent): Promise<
  | { action: "process"; attempts: number; storedKind: string }
  | { action: "done" | "busy" | "missing" }
> {
  const now = Date.now();
  const result = await db.prepare(
    `UPDATE webhook_events SET status = 'processing', attempts = attempts + 1,
       error_code = NULL, updated_at = ?1
     WHERE provider = ?2 AND event_id = ?3 AND (
       status IN ('received', 'queued', 'failed')
       OR (status = 'processing' AND updated_at < ?4)
     )`,
  ).bind(now, event.provider, event.eventKey, now - PROCESSING_LEASE_MS).run();
  const row = await db.prepare(
    `SELECT status, kind, attempts, updated_at FROM webhook_events
     WHERE provider = ?1 AND event_id = ?2 LIMIT 1`,
  ).bind(event.provider, event.eventKey).first<WebhookRow>();
  if (result.meta.changes === 1 && row) {
    return { action: "process", attempts: row.attempts, storedKind: row.kind };
  }
  if (!row) return { action: "missing" };
  if (row.status === "processed") return { action: "done" };
  return { action: "busy" };
}

async function markWebhookProcessed(db: Database, event: IntegrationEvent): Promise<void> {
  await db.prepare(
    `UPDATE webhook_events SET status = 'processed', processed_at = unixepoch() * 1000,
       result_json = NULL, result_expires_at = NULL, updated_at = unixepoch() * 1000
     WHERE provider = ?1 AND event_id = ?2`,
  ).bind(event.provider, event.eventKey).run();
}

function statusFromStoredKind(storedKind: string): string | null {
  const separator = storedKind.lastIndexOf(":");
  return separator < 0 ? null : storedKind.slice(separator + 1);
}

async function processWhatsAppStatus(db: Database, event: IntegrationEvent, storedKind: string): Promise<void> {
  const status = statusFromStoredKind(storedKind);
  if (!status || !["sent", "delivered", "read", "failed", "deleted", "unknown"].includes(status)) return;
  if (status === "deleted" || status === "unknown") return;
  const updated = await db.prepare(
    `UPDATE messages SET status = CASE
       WHEN ?1 = 'read' THEN 'read'
       WHEN ?1 = 'delivered' AND status IN ('pending', 'sent') THEN 'delivered'
       WHEN ?1 = 'sent' AND status = 'pending' THEN 'sent'
       WHEN ?1 = 'failed' AND status NOT IN ('delivered', 'read') THEN 'failed'
       ELSE status END,
       updated_at = unixepoch() * 1000
     WHERE workspace_id = ?2 AND meta_message_id = ?3`,
  ).bind(status, event.workspaceId, event.entityId).run();
  if (!updated.meta.changes && Date.now() - new Date(event.receivedAt).getTime() < PROCESSING_LEASE_MS) {
    throw new Error("message_status_dependency_pending");
  }
}

async function automaticHandoff(
  db: Database,
  workspaceId: string,
  conversationId: string,
  reason: string,
  eventId: string,
): Promise<void> {
  await db.batch([
    db.prepare(
      `UPDATE conversations SET mode = 'human', handoff_reason = ?3,
       updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2`,
    ).bind(conversationId, workspaceId, reason),
    db.prepare(
      `UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000
       WHERE workspace_id = ?1 AND conversation_id = ?2 AND direction = 'outbound'
         AND id LIKE 'out:%' AND status = 'pending'`,
    ).bind(workspaceId, conversationId),
    db.prepare(
      `INSERT INTO lead_records (id, workspace_id, conversation_id, stage)
       VALUES (?1, ?2, ?3, CASE WHEN ?4 = 'purchase_ready' THEN 'ready' ELSE 'handoff' END)
       ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET
         stage = CASE
           WHEN lead_records.stage = 'ready' OR ?4 = 'purchase_ready' THEN 'ready'
           ELSE 'handoff' END,
         updated_at = unixepoch() * 1000`,
    ).bind(crypto.randomUUID(), workspaceId, conversationId, reason),
  ]);
  await recordAudit(
    db,
    workspaceId,
    "conversation.auto_handoff",
    { conversationId, reason },
    null,
    `handoff:${eventId}`,
  );
}

async function addUsageOnce(
  db: Database,
  workspaceId: string,
  marker: string,
  values: { input?: number; output?: number; searches?: number; cost?: number; meta?: number },
): Promise<void> {
  if (await db.prepare("SELECT 1 AS found FROM audit_events WHERE id = ?1 LIMIT 1")
    .bind(marker).first<number>("found")) return;
  const month = new Date().toISOString().slice(0, 7);
  await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO usage_monthly (workspace_id, month) VALUES (?1, ?2)",
    ).bind(workspaceId, month),
    db.prepare(
      `UPDATE usage_monthly SET input_tokens = input_tokens + ?1,
       output_tokens = output_tokens + ?2, file_search_calls = file_search_calls + ?3,
       cost_micros_usd = cost_micros_usd + ?4, meta_messages = meta_messages + ?5,
       updated_at = unixepoch() * 1000 WHERE workspace_id = ?6 AND month = ?7`,
    ).bind(
      values.input ?? 0,
      values.output ?? 0,
      values.searches ?? 0,
      values.cost ?? 0,
      values.meta ?? 0,
      workspaceId,
      month,
    ),
    db.prepare(
      `INSERT OR IGNORE INTO audit_events (id, workspace_id, kind, metadata)
       VALUES (?1, ?2, 'usage.provider_cost_recorded', '{}')`,
    ).bind(marker, workspaceId),
  ]);
}

async function recordAgentUsage(
  db: Database,
  event: IntegrationEvent,
  result: AgentRunResult,
): Promise<void> {
  await addUsageOnce(db, event.workspaceId!, `usage-openai:${event.entityId}`, {
    input: result.usage.inputTokens,
    output: result.usage.outputTokens,
    searches: result.usage.fileSearchCalls,
    cost: result.usage.costMicrosUsd,
  });
}

function storedAgentResult(value: string | null): AgentRunResult | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.decision) || !isRecord(parsed.usage)) return null;
  const decision = parsed.decision;
  const usage = parsed.usage;
  const captured = Array.isArray(decision.capturedAnswers) ? decision.capturedAnswers : [];
  const productIds = Array.isArray(decision.productIds) ? decision.productIds : [];
  if (
    !["reply", "handoff", "ignore"].includes(String(decision.action))
    || (decision.replyText !== null && typeof decision.replyText !== "string")
    || typeof decision.reasonCode !== "string"
    || !["new", "collecting", "qualified", "handoff", "ready"].includes(String(decision.qualificationStage))
    || captured.length > 3
    || captured.some((item) => !isRecord(item) || !/^q[1-3]$/.test(String(item.questionId)) || typeof item.value !== "string")
    || productIds.length > 3
    || productIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))
    || new Set(productIds).size !== productIds.length
    || typeof decision.replyAsAudio !== "boolean"
    || (decision.summary !== null && typeof decision.summary !== "string")
    || !Array.isArray(parsed.sources) || parsed.sources.some((source) => typeof source !== "string")
    || typeof parsed.model !== "string"
    || [usage.inputTokens, usage.outputTokens, usage.fileSearchCalls, usage.costMicrosUsd]
      .some((number) => typeof number !== "number" || !Number.isFinite(number) || number < 0)
    || (decision.qualificationStage === "ready"
      && (decision.action !== "reply" || decision.reasonCode !== "purchase_ready"
        || productIds.length !== 0 || decision.replyAsAudio !== false))
    || (decision.reasonCode === "purchase_ready" && decision.qualificationStage !== "ready")
  ) return null;
  return parsed as AgentRunResult;
}

async function persistedAgentResult(
  db: Database,
  event: IntegrationEvent,
): Promise<AgentRunResult | null> {
  const value = await db.prepare(
    `SELECT result_json FROM webhook_events
     WHERE provider = ?1 AND event_id = ?2 AND workspace_id = ?3 LIMIT 1`,
  ).bind(event.provider, event.eventKey, event.workspaceId).first<string>("result_json");
  return storedAgentResult(value ?? null);
}

async function persistAgentResult(
  db: Database,
  event: IntegrationEvent,
  result: AgentRunResult,
): Promise<AgentRunResult> {
  await db.prepare(
    `UPDATE webhook_events SET result_json = coalesce(result_json, ?1),
       result_expires_at = coalesce(result_expires_at, ?2), updated_at = unixepoch() * 1000
     WHERE provider = ?3 AND event_id = ?4 AND workspace_id = ?5`,
  ).bind(JSON.stringify(result), Date.now() + DAY_MS, event.provider, event.eventKey, event.workspaceId).run();
  const stored = await persistedAgentResult(db, event);
  if (!stored) throw new Error("agent_result_persistence_failed");
  return stored;
}

async function reserveAiReply(
  db: Database,
  workspaceId: string,
  planCode: string,
  eventId: string,
  unlimited: boolean,
): Promise<boolean> {
  const month = new Date().toISOString().slice(0, 7);
  const limit = planCode === "trial"
    ? 100
    : Object.hasOwn(ASAAS_PLANS, planCode)
      ? ASAAS_PLANS[planCode as PlanCode].aiReplies
      : 0;
  if (!unlimited && !limit) return false;
  const marker = `usage:${eventId}`;
  if (await db.prepare(
    "SELECT 1 AS found FROM audit_events WHERE id = ?1 LIMIT 1",
  ).bind(marker).first<number>("found")) return true;
  const reservation = unlimited
    ? db.prepare(
      `UPDATE usage_monthly SET ai_replies = ai_replies + 1,
       updated_at = unixepoch() * 1000 WHERE workspace_id = ?1 AND month = ?2`,
    ).bind(workspaceId, month)
    : planCode === "trial"
    ? db.prepare(
      `UPDATE usage_monthly SET ai_replies = ai_replies + 1,
       updated_at = unixepoch() * 1000 WHERE workspace_id = ?1 AND month = ?2
       AND (SELECT coalesce(sum(ai_replies + test_replies), 0)
         FROM usage_monthly WHERE workspace_id = ?1) < ?3`,
    ).bind(workspaceId, month, limit)
    : db.prepare(
      `UPDATE usage_monthly SET ai_replies = ai_replies + 1,
       updated_at = unixepoch() * 1000 WHERE workspace_id = ?1 AND month = ?2
       AND ai_replies + test_replies < ?3`,
    ).bind(workspaceId, month, limit);
  const results = await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO usage_monthly (workspace_id, month) VALUES (?1, ?2)",
    ).bind(workspaceId, month),
    db.prepare(
      `INSERT OR IGNORE INTO audit_events (id, workspace_id, kind, metadata)
       VALUES (?1, ?2, 'usage.ai_reply_reserved', ?3)`,
    ).bind(marker, workspaceId, JSON.stringify({ month })),
    reservation,
  ]);
  const reserved = results[2].meta.changes === 1;
  if (!reserved) await db.prepare("DELETE FROM audit_events WHERE id = ?1").bind(marker).run();
  return reserved;
}

async function releaseAiReply(db: Database, workspaceId: string, eventId: string): Promise<void> {
  const marker = `usage:${eventId}`;
  const reservation = await db.prepare(
    "SELECT metadata FROM audit_events WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
  ).bind(marker, workspaceId).first<{ metadata: string }>();
  if (!reservation) return;
  let month = new Date().toISOString().slice(0, 7);
  try {
    const value = JSON.parse(reservation.metadata) as unknown;
    if (isRecord(value) && typeof value.month === "string" && /^\d{4}-\d{2}$/.test(value.month)) {
      month = value.month;
    }
  } catch {
    // The current month is the conservative fallback for legacy markers.
  }
  await db.batch([
    db.prepare(
      `UPDATE usage_monthly SET ai_replies = max(ai_replies - 1, 0),
       updated_at = unixepoch() * 1000 WHERE workspace_id = ?1 AND month = ?2`,
    ).bind(workspaceId, month),
    db.prepare("DELETE FROM audit_events WHERE id = ?1 AND workspace_id = ?2").bind(marker, workspaceId),
  ]);
}

async function saveLead(
  db: Database,
  workspaceId: string,
  row: InboundRow,
  stage: "new" | "collecting" | "qualified" | "handoff" | "ready",
  captured: Array<{ questionId: string; value: string }>,
  summary: string | null,
  preserveStage = false,
): Promise<void> {
  const answerText = await db.prepare(
    `SELECT answers FROM lead_records WHERE workspace_id = ?1 AND conversation_id = ?2`,
  ).bind(workspaceId, row.conversation_id).first<string>("answers");
  let answers: Record<string, string> = {};
  try {
    const value = JSON.parse(answerText ?? "{}") as unknown;
    if (isRecord(value)) {
      answers = Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
  } catch {
    answers = {};
  }
  for (const item of captured) answers[item.questionId] = item.value;
  await db.prepare(
    `INSERT INTO lead_records (id, workspace_id, conversation_id, stage, answers, summary)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET
       stage = CASE
         WHEN lead_records.stage = 'ready' THEN 'ready'
         WHEN ?7 THEN lead_records.stage
         ELSE excluded.stage END,
       answers = excluded.answers,
       summary = coalesce(excluded.summary, lead_records.summary),
       updated_at = unixepoch() * 1000`,
  ).bind(
    crypto.randomUUID(), workspaceId, row.conversation_id, stage, JSON.stringify(answers), summary,
    preserveStage ? 1 : 0,
  ).run();
}

async function leadStateForAgent(
  db: Database,
  workspaceId: string,
  conversationId: string,
  configuredQuestions: readonly string[],
): Promise<AgentLeadState | undefined> {
  const row = await db.prepare(
    `SELECT stage, answers, summary FROM lead_records
     WHERE workspace_id = ?1 AND conversation_id = ?2 LIMIT 1`,
  ).bind(workspaceId, conversationId).first<{ stage: string; answers: string; summary: string | null }>();
  if (!row) return undefined;
  let stage: AgentLeadState["stage"];
  switch (row.stage) {
    case "new":
    case "collecting":
    case "qualified":
    case "handoff":
    case "ready":
      stage = row.stage;
      break;
    default:
      return undefined;
  }
  let parsedAnswers: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(row.answers);
    if (isRecord(parsed)) {
      parsedAnswers = Object.fromEntries(
        Object.entries(parsed).filter(([key, value]) => {
          const index = Number(key.slice(1));
          return /^q[1-3]$/.test(key)
            && index <= configuredQuestions.length
            && typeof value === "string";
        }).map(([key, value]) => [key, String(value).slice(0, 500)]),
      );
    }
  } catch {
    parsedAnswers = {};
  }
  return {
    stage,
    answers: parsedAnswers,
    summary: row.summary?.slice(0, 800) ?? null,
  };
}

function isPurchaseReadyDecision(result: AgentRunResult): boolean {
  return result.decision.action === "reply"
    && result.decision.qualificationStage === "ready"
    && result.decision.reasonCode === "purchase_ready";
}

async function reconcilePurchaseReady(
  db: Database,
  event: IntegrationEvent,
  row: InboundRow,
  result: AgentRunResult,
  sendResult: WhatsAppReplyResult,
): Promise<void> {
  switch (sendResult.kind) {
    case "stale":
    case "blocked":
      return;
    case "sent":
    case "rejected":
    case "unknown": {
      const workspaceId = event.workspaceId!;
      const month = new Date().toISOString().slice(0, 7);
      const usageMarker = `usage-openai:${event.entityId}`;
      const capturedAnswers = Object.fromEntries(
        result.decision.capturedAnswers.map((item) => [item.questionId, item.value]),
      );
      const transitioned = await db.batch([
        db.prepare(
          `UPDATE conversations SET mode = 'human', handoff_reason = 'purchase_ready',
             updated_at = unixepoch() * 1000
           WHERE id = ?1 AND workspace_id = ?2 AND opted_out_at IS NULL`,
        ).bind(row.conversation_id, workspaceId),
        db.prepare(
          "INSERT OR IGNORE INTO usage_monthly (workspace_id, month) VALUES (?1, ?2)",
        ).bind(workspaceId, month),
        db.prepare(
          `UPDATE usage_monthly SET input_tokens = input_tokens + ?1,
             output_tokens = output_tokens + ?2, file_search_calls = file_search_calls + ?3,
             cost_micros_usd = cost_micros_usd + ?4, updated_at = unixepoch() * 1000
           WHERE workspace_id = ?5 AND month = ?6
             AND NOT EXISTS (SELECT 1 FROM audit_events WHERE id = ?7)
             AND EXISTS (SELECT 1 FROM conversations WHERE id = ?8 AND workspace_id = ?5
               AND opted_out_at IS NULL AND mode = 'human' AND handoff_reason = 'purchase_ready')`,
        ).bind(
          result.usage.inputTokens,
          result.usage.outputTokens,
          result.usage.fileSearchCalls,
          result.usage.costMicrosUsd,
          workspaceId,
          month,
          usageMarker,
          row.conversation_id,
        ),
        db.prepare(
          `INSERT OR IGNORE INTO audit_events (id, workspace_id, kind, metadata)
           SELECT ?1, ?2, 'usage.provider_cost_recorded', '{}' FROM conversations
           WHERE id = ?3 AND workspace_id = ?2 AND opted_out_at IS NULL
             AND mode = 'human' AND handoff_reason = 'purchase_ready'`,
        ).bind(usageMarker, workspaceId, row.conversation_id),
        db.prepare(
          `INSERT INTO lead_records (id, workspace_id, conversation_id, stage, answers, summary)
           SELECT ?1, ?2, ?3, 'ready', ?4, ?5 FROM conversations
           WHERE id = ?3 AND workspace_id = ?2 AND opted_out_at IS NULL
             AND mode = 'human' AND handoff_reason = 'purchase_ready'
           ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET
             stage = 'ready', answers = json_patch(
               CASE WHEN json_valid(lead_records.answers) THEN lead_records.answers ELSE '{}' END,
               excluded.answers
             ),
             summary = coalesce(excluded.summary, lead_records.summary),
             updated_at = unixepoch() * 1000
           WHERE EXISTS (SELECT 1 FROM conversations c WHERE c.id = ?3 AND c.workspace_id = ?2
             AND c.opted_out_at IS NULL AND c.mode = 'human' AND c.handoff_reason = 'purchase_ready')`,
        ).bind(
          crypto.randomUUID(), workspaceId, row.conversation_id,
          JSON.stringify(capturedAnswers), result.decision.summary,
        ),
        db.prepare(
          `UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000
           WHERE workspace_id = ?1 AND conversation_id = ?2 AND direction = 'outbound'
             AND id LIKE 'out:%' AND status = 'pending'
             AND EXISTS (SELECT 1 FROM conversations c WHERE c.id = ?2 AND c.workspace_id = ?1
               AND c.opted_out_at IS NULL AND c.mode = 'human' AND c.handoff_reason = 'purchase_ready')`,
        ).bind(workspaceId, row.conversation_id),
        db.prepare(
          `INSERT OR IGNORE INTO audit_events (id, workspace_id, actor_user_id, kind, metadata)
           SELECT ?1, ?2, NULL, 'conversation.auto_handoff', ?3 FROM conversations
           WHERE id = ?4 AND workspace_id = ?2 AND opted_out_at IS NULL
             AND mode = 'human' AND handoff_reason = 'purchase_ready'`,
        ).bind(
          `handoff:${event.entityId}`,
          workspaceId,
          JSON.stringify({ conversationId: row.conversation_id, reason: "purchase_ready" }),
          row.conversation_id,
        ),
      ]);
      if (transitioned[0].meta.changes !== 1) {
        await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1 AND status = 'received'")
          .bind(row.message_id).run();
      }
      return;
    }
  }
}

type WhatsAppReplyResult =
  | { readonly kind: "sent" }
  | { readonly kind: "stale" }
  | { readonly kind: "blocked" }
  | { readonly kind: "rejected" }
  | { readonly kind: "unknown" };

function replySucceeded(result: WhatsAppReplyResult): boolean {
  return result.kind === "sent";
}

async function sendWhatsAppReplyResult(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  text: string,
  suffix?: string,
  recoveredAttempts = 1,
): Promise<WhatsAppReplyResult> {
  const disclosure = row.disclosure_sent_at === null
    ? `${agentDisclosure(env, row)}\n\n`
    : "";
  const body = `${disclosure}${text}`.slice(0, 4_096);
  const localId = suffix ? `out:${row.message_id}:${suffix}` : `out:${event.entityId}`;
  const inserted = await db.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, direction, type, body, status, content_expires_at)
     SELECT ?1, ?2, ?3, 'outbound', 'text', ?4, 'pending', ?5
     FROM conversations c WHERE c.id = ?3 AND c.workspace_id = ?2
       AND c.mode = 'bot' AND c.opted_out_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM messages newer WHERE newer.workspace_id = ?2
           AND newer.conversation_id = ?3 AND newer.direction = 'inbound'
           AND newer.status = 'received' AND (
             coalesce(newer.provider_timestamp, newer.created_at) > ?6
             OR (coalesce(newer.provider_timestamp, newer.created_at) = ?6
               AND newer.created_at > ?7)
           )
       )
     ON CONFLICT(id) DO NOTHING`,
  ).bind(
    localId,
    event.workspaceId,
    row.conversation_id,
    body,
    Date.now() + DAY_MS,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).run();
  if (inserted.meta.changes !== 1) {
    const existing = await db.prepare(
      "SELECT status FROM messages WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
    ).bind(localId, event.workspaceId).first<string>("status");
    if (["sent", "delivered", "read"].includes(existing ?? "")) return { kind: "sent" };
    if (existing === "failed") return { kind: "rejected" };
    if (existing === "send_unknown") return { kind: "unknown" };
    if (!existing) {
      const newer = await db.prepare(
        `SELECT 1 AS found FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
         AND direction = 'inbound' AND status = 'received' AND (
           coalesce(provider_timestamp, created_at) > ?3
           OR (coalesce(provider_timestamp, created_at) = ?3 AND created_at > ?4)
         ) LIMIT 1`,
      ).bind(
        event.workspaceId,
        row.conversation_id,
        row.provider_timestamp ?? row.message_created_at,
        row.message_created_at,
      ).first<number>("found");
      return { kind: newer ? "stale" : "blocked" };
    }
    if (existing === "pending" && recoveredAttempts >= 2) {
      await db.prepare(
        `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2 AND status = 'pending'`,
      ).bind(localId, event.workspaceId).run();
      return { kind: "unknown" };
    }
    return { kind: "blocked" };
  }

  const stillAllowed = await db.prepare(
    `SELECT 1 AS allowed FROM messages outbound
     JOIN conversations c ON c.id = outbound.conversation_id AND c.workspace_id = outbound.workspace_id
     WHERE outbound.id = ?1 AND outbound.workspace_id = ?2 AND outbound.status = 'pending'
       AND c.mode = 'bot' AND c.opted_out_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM messages newer WHERE newer.workspace_id = outbound.workspace_id
           AND newer.conversation_id = outbound.conversation_id AND newer.direction = 'inbound'
           AND newer.status = 'received' AND (
             coalesce(newer.provider_timestamp, newer.created_at) > ?3
             OR (coalesce(newer.provider_timestamp, newer.created_at) = ?3
               AND newer.created_at > ?4)
           )
       ) LIMIT 1`,
  ).bind(
    localId,
    event.workspaceId,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).first<number>("allowed");
  if (!stillAllowed) {
    await db.prepare(
      "UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000 WHERE id = ?1 AND status = 'pending'",
    ).bind(localId).run();
    const newer = await db.prepare(
      `SELECT 1 AS found FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
       AND direction = 'inbound' AND status = 'received' AND (
         coalesce(provider_timestamp, created_at) > ?3
         OR (coalesce(provider_timestamp, created_at) = ?3 AND created_at > ?4)
       ) LIMIT 1`,
    ).bind(
      event.workspaceId,
      row.conversation_id,
      row.provider_timestamp ?? row.message_created_at,
      row.message_created_at,
    ).first<number>("found");
    return { kind: newer ? "stale" : "blocked" };
  }

  let sent: Awaited<ReturnType<typeof sendWhatsAppTextTransport>>;
  try {
    sent = await sendWhatsAppTextTransport({
      env,
      connection: {
        id: row.connection_id,
        provider: row.provider,
        phoneNumberId: row.phone_number_id,
      },
      to: row.contact_id,
      text: body,
      lastInboundAt: row.last_inbound_at ?? row.provider_timestamp ?? Date.now(),
      replyToMessageId: event.entityId,
    });
  } catch (error) {
    const status = error instanceof WhatsAppTransportError && error.outcome === "unknown" ? "send_unknown" : "failed";
    await db.batch([
      db.prepare(
        `UPDATE messages SET status = ?1, updated_at = unixepoch() * 1000 WHERE id = ?2`,
      ).bind(status, localId),
      db.prepare(
        `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId),
    ]);
    return { kind: status === "send_unknown" ? "unknown" : "rejected" };
  }

  try {
    await db.batch([
      db.prepare(
        `UPDATE messages SET meta_message_id = ?1, status = 'sent', provider_timestamp = ?2,
         updated_at = ?2 WHERE id = ?3 AND status = 'pending'`,
      ).bind(sent.messageId, Date.now(), localId),
      db.prepare(
        `UPDATE conversations SET disclosure_sent_at = coalesce(disclosure_sent_at, ?1),
         updated_at = unixepoch() * 1000 WHERE id = ?2 AND workspace_id = ?3`,
      ).bind(Date.now(), row.conversation_id, event.workspaceId),
    ]);
  } catch {
    console.error(JSON.stringify({ event: "agent_message_persistence_unknown" }));
    try {
      await db.batch([
        db.prepare(
          `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND status = 'pending'`,
        ).bind(localId),
        db.prepare(
          `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND workspace_id = ?2`,
        ).bind(row.conversation_id, event.workspaceId),
      ]);
    } catch {
      console.error(JSON.stringify({ event: "agent_message_status_unknown" }));
    }
    return { kind: "unknown" };
  }

  const accounting = await Promise.allSettled([
    addUsageOnce(db, event.workspaceId!, `usage-whatsapp:${event.entityId}`, { meta: 1 }),
    recordAudit(
      db,
      event.workspaceId!,
      "agent.first_response",
      {},
      null,
      `first-response:${event.workspaceId}`,
    ),
  ]);
  if (accounting.some((result) => result.status === "rejected")) {
    console.error(JSON.stringify({ event: "agent_post_send_accounting_failed" }));
  }
  return { kind: "sent" };
}

async function sendWhatsAppReply(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  text: string,
  suffix?: string,
): Promise<boolean> {
  const result = await sendWhatsAppReplyResult(db, env, event, row, text, suffix, 2);
  if (result.kind === "rejected" || result.kind === "unknown") {
    await db.prepare(
      `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2`,
    ).bind(row.conversation_id, event.workspaceId).run();
  }
  return replySucceeded(result);
}

async function sendWhatsAppMediaReply(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  input: {
    suffix: string;
    type: "image" | "audio";
    body: string;
    file: Blob;
    mediaKey?: string;
    caption?: string;
    voice?: boolean;
    markAudioDisclosure?: boolean;
    ephemeralMedia?: boolean;
  },
): Promise<boolean> {
  const localId = `out:${row.message_id}:${input.suffix}`;
  const inserted = await db.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, direction, type, body, media_key, media_type,
        status, content_expires_at)
     SELECT ?1, ?2, ?3, 'outbound', ?4, ?5, ?6, ?7, 'pending', ?8
     FROM conversations c WHERE c.id = ?3 AND c.workspace_id = ?2
       AND c.mode = 'bot' AND c.opted_out_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM messages newer WHERE newer.workspace_id = ?2
           AND newer.conversation_id = ?3 AND newer.direction = 'inbound'
           AND newer.status = 'received' AND (
             coalesce(newer.provider_timestamp, newer.created_at) > ?9
             OR (coalesce(newer.provider_timestamp, newer.created_at) = ?9
               AND newer.created_at > ?10)
           )
       )
     ON CONFLICT(id) DO NOTHING`,
  ).bind(
    localId,
    event.workspaceId,
    row.conversation_id,
    input.type,
    input.body.slice(0, 4_096),
    input.mediaKey ?? null,
    input.file.type,
    Date.now() + DAY_MS,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).run();
  if (inserted.meta.changes !== 1) {
    const existing = await db.prepare(
      "SELECT status FROM messages WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
    ).bind(localId, event.workspaceId).first<string>("status");
    if (["sent", "delivered", "read"].includes(existing ?? "")) return true;
    if (!existing) {
      if (input.ephemeralMedia && input.mediaKey && env.MEDIA) await env.MEDIA.delete(input.mediaKey);
      return false;
    }
    if (existing === "pending") {
      await db.batch([
        db.prepare(
          `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND workspace_id = ?2 AND status = 'pending'`,
        ).bind(localId, event.workspaceId),
        db.prepare(
          `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND workspace_id = ?2`,
        ).bind(row.conversation_id, event.workspaceId),
      ]);
    }
    return false;
  }

  const stillAllowed = await db.prepare(
    `SELECT 1 AS allowed FROM messages outbound
     JOIN conversations c ON c.id = outbound.conversation_id AND c.workspace_id = outbound.workspace_id
     WHERE outbound.id = ?1 AND outbound.workspace_id = ?2 AND outbound.status = 'pending'
       AND c.mode = 'bot' AND c.opted_out_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM messages newer WHERE newer.workspace_id = outbound.workspace_id
           AND newer.conversation_id = outbound.conversation_id AND newer.direction = 'inbound'
           AND newer.status = 'received' AND (
             coalesce(newer.provider_timestamp, newer.created_at) > ?3
             OR (coalesce(newer.provider_timestamp, newer.created_at) = ?3
               AND newer.created_at > ?4)
           )
       ) LIMIT 1`,
  ).bind(
    localId,
    event.workspaceId,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).first<number>("allowed");
  if (!stillAllowed) {
    await db.prepare(
      "UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000 WHERE id = ?1 AND status = 'pending'",
    ).bind(localId).run();
    return false;
  }

  let sent: Awaited<ReturnType<typeof sendWhatsAppMediaTransport>>;
  try {
    sent = await sendWhatsAppMediaTransport({
      env,
      connection: {
        id: row.connection_id,
        provider: row.provider,
        phoneNumberId: row.phone_number_id,
      },
      to: row.contact_id,
      lastInboundAt: row.last_inbound_at ?? row.provider_timestamp ?? Date.now(),
      replyToMessageId: event.entityId,
      ...(input.type === "image"
        ? { type: "image" as const, file: input.file, caption: input.caption }
        : { type: "audio" as const, file: input.file, voice: input.voice }),
    });
  } catch (error) {
    const status = error instanceof WhatsAppTransportError && error.outcome === "unknown" ? "send_unknown" : "failed";
    await db.batch([
      db.prepare(
        "UPDATE messages SET status = ?1, updated_at = unixepoch() * 1000 WHERE id = ?2",
      ).bind(status, localId),
      db.prepare(
        `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId),
    ]);
    return false;
  }

  try {
    const sentAt = Date.now();
    await db.batch([
      db.prepare(
        `UPDATE messages SET meta_message_id = ?1, provider_media_id = ?2, status = 'sent',
          provider_timestamp = ?3, updated_at = ?3 WHERE id = ?4 AND status = 'pending'`,
      ).bind(sent.messageId, sent.mediaId, sentAt, localId),
      db.prepare(
        `UPDATE conversations SET audio_disclosure_sent_at = CASE
           WHEN ?1 = 1 THEN coalesce(audio_disclosure_sent_at, ?2) ELSE audio_disclosure_sent_at END,
         updated_at = unixepoch() * 1000 WHERE id = ?3 AND workspace_id = ?4`,
      ).bind(input.markAudioDisclosure ? 1 : 0, sentAt, row.conversation_id, event.workspaceId),
    ]);
  } catch {
    console.error(JSON.stringify({ event: "agent_media_persistence_unknown" }));
    await db.batch([
      db.prepare(
        `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND status = 'pending'`,
      ).bind(localId),
      db.prepare(
        `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId),
    ]);
    return false;
  }
  const accounting = await Promise.allSettled([
    addUsageOnce(db, event.workspaceId!, `usage-whatsapp:${event.entityId}:${input.suffix}`, { meta: 1 }),
    recordAudit(
      db,
      event.workspaceId!,
      "agent.first_response",
      {},
      null,
      `first-response:${event.workspaceId}`,
    ),
  ]);
  if (accounting.some((result) => result.status === "rejected")) {
    console.error(JSON.stringify({ event: "agent_post_send_accounting_failed" }));
  }
  return true;
}

async function r2MessageBlob(env: Env, key: string, mediaType: string): Promise<Blob> {
  if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
  const object = await env.MEDIA.get(key);
  if (!object) throw new Error("message_media_missing");
  return new Blob([await object.arrayBuffer()], { type: mediaType });
}

async function cacheInboundMedia(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
): Promise<Blob | null> {
  if (row.message_type !== "image" && row.message_type !== "audio") return null;
  if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
  let file: Blob;
  if (row.media_key && row.media_type) {
    file = await r2MessageBlob(env, row.media_key, row.media_type);
  } else {
    if (row.provider === "baileys") {
      throw new IntegrationInputError("INVALID_BAILEYS_MEDIA", "A mídia recebida não foi persistida.");
    }
    if (!row.provider_media_id || !row.provider_media_sha256 || !row.media_type) {
      throw new IntegrationInputError("INVALID_META_MEDIA", "A mídia recebida não possui metadados válidos.");
    }
    const downloaded = await downloadWhatsAppMedia({
      apiVersion: required(env, "META_GRAPH_VERSION"),
      phoneNumberId: row.phone_number_id,
      accessToken: required(env, "META_SYSTEM_USER_TOKEN"),
      type: row.message_type,
      media: {
        id: row.provider_media_id,
        mimeType: row.media_type,
        sha256: row.provider_media_sha256,
        caption: row.message_type === "image" ? row.body : null,
      },
    });
    file = downloaded.file;
    const key = `workspace/${event.workspaceId}/messages/${row.message_id}/inbound`;
    await env.MEDIA.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: downloaded.mimeType },
      customMetadata: { sha256: downloaded.sha256, source: "meta" },
    });
    let saved: D1Result<unknown>;
    try {
      saved = await db.prepare(
        `UPDATE messages SET media_key = ?1, media_type = ?2, updated_at = unixepoch() * 1000
         WHERE id = ?3 AND workspace_id = ?4 AND media_key IS NULL`,
      ).bind(key, downloaded.mimeType, row.message_id, event.workspaceId).run();
    } catch (error) {
      await env.MEDIA.delete(key);
      throw error;
    }
    if (saved.meta.changes !== 1) {
      await env.MEDIA.delete(key);
      const current = await db.prepare(
        "SELECT media_key, media_type FROM messages WHERE id = ?1 AND workspace_id = ?2",
      ).bind(row.message_id, event.workspaceId).first<{ media_key: string | null; media_type: string | null }>();
      if (!current?.media_key || !current.media_type) throw new Error("message_media_persistence_failed");
      row.media_key = current.media_key;
      row.media_type = current.media_type;
      file = await r2MessageBlob(env, current.media_key, current.media_type);
    } else {
      row.media_key = key;
      row.media_type = downloaded.mimeType;
    }
  }

  return file;
}

async function prepareInboundMedia(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  file: Blob | null,
): Promise<Blob | null> {
  if (row.message_type !== "image" && row.message_type !== "audio") return null;
  if (!file) throw new Error("message_media_missing");
  if (row.message_type === "audio" && !row.body) {
    const transcription = await transcribeAudio(env, { file, fileName: `whatsapp-${row.message_id}` });
    row.body = transcription.text;
    await db.prepare(
      `UPDATE messages SET body = ?1, updated_at = unixepoch() * 1000
       WHERE id = ?2 AND workspace_id = ?3`,
    ).bind(row.body, row.message_id, event.workspaceId).run();
    await recordAudit(
      db,
      event.workspaceId!,
      "message.audio.transcribed",
      { conversationId: row.conversation_id, model: transcription.model },
      null,
      `transcription:${event.entityId}`,
    );
  } else if (row.message_type === "image" && !row.body) {
    row.body = "Imagem enviada pelo cliente.";
    await db.prepare(
      `UPDATE messages SET body = ?1, updated_at = unixepoch() * 1000
       WHERE id = ?2 AND workspace_id = ?3`,
    ).bind(row.body, row.message_id, event.workspaceId).run();
  }
  return file;
}

function explicitlyRequestsAudio(text: string | null): boolean {
  return Boolean(text && /\b(?:responda|responder|mande|manda|envie|envia|quero)(?:\s+\S+){0,4}\s+(?:em\s+)?(?:áudio|audio|voz)\b/iu.test(text));
}

async function currentSelectedProducts(
  db: Database,
  workspaceId: string,
  productIds: string[],
): Promise<CatalogRow[]> {
  if (!productIds.length) return [];
  const byId = new Map((await workspaceCatalog(db, workspaceId))
    .map((product) => [product.id, product]));
  return productIds.flatMap((id) => {
    const product = byId.get(id);
    return product ? [product] : [];
  }).slice(0, 3);
}

async function sendCatalogReplies(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  products: CatalogRow[],
  contextualReply: string | null,
): Promise<boolean> {
  if (!products.length) return false;
  const fallbackId = `out:${row.message_id}:catalog-fallback`;
  const fallbackStatus = await db.prepare(
    "SELECT status FROM messages WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
  ).bind(fallbackId, event.workspaceId).first<string>("status");
  if (["sent", "delivered", "read"].includes(fallbackStatus ?? "")) return true;
  const current: CatalogRow[] = [];
  for (const selected of products) {
    const product = await db.prepare(
      `SELECT id, sku, name, description, price_cents, currency, options_json, available,
         image_key, image_media_type FROM products
       WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
    ).bind(selected.id, event.workspaceId).first<CatalogRow>();
    if (product) current.push(product);
  }
  if (current.length !== products.length) return false;
  const visualNotice = row.message_type === "image"
    ? "Usei sua foto apenas como referência visual. Estas são opções parecidas do catálogo:"
    : null;
  const fallbackText = [visualNotice, ...current.map(productCaption)].filter(Boolean).join("\n\n");
  if (fallbackStatus || !env.MEDIA) {
    await sendWhatsAppReply(db, env, event, row, fallbackText, "catalog-fallback");
    return true;
  }
  if (row.disclosure_sent_at === null) {
    const disclosed = await sendWhatsAppReply(db, env, event, row, "", "catalog-disclosure");
    if (!disclosed) return true;
    row.disclosure_sent_at = Date.now();
  }
  const sendable: CatalogRow[] = [];
  for (const product of current) {
    const suffix = `:product:${product.id}`;
    const alreadySent = await db.prepare(
      `SELECT 1 AS found FROM messages
       WHERE workspace_id = ?1 AND conversation_id = ?2 AND direction = 'outbound'
         AND type = 'image' AND status IN ('pending', 'sent', 'delivered', 'read')
         AND content_expires_at > unixepoch() * 1000
         AND substr(id, -length(?3)) = ?3 AND id <> ?4 LIMIT 1`,
    ).bind(event.workspaceId, row.conversation_id, suffix, `out:${row.message_id}${suffix}`).first<number>("found");
    if (!alreadySent) sendable.push(product);
  }
  if (!sendable.length) {
    await sendWhatsAppReply(db, env, event, row, contextualReply ?? fallbackText, "catalog-repeat");
    return true;
  }
  if (sendable.length < current.length && contextualReply) {
    const replied = await sendWhatsAppReply(db, env, event, row, contextualReply, "catalog-context");
    if (!replied) return true;
  }
  const prepared: Array<{
    product: CatalogRow;
    file: Blob;
    messageMediaKey: string;
    copyBytes: ArrayBuffer | null;
  }> = [];
  try {
    for (const product of sendable) {
      const extension = product.image_media_type === "image/png" ? "png" : "jpg";
      const messageMediaKey = `workspace/${event.workspaceId}/messages/${row.message_id}/outbound-product-${product.id}.${extension}`;
      const existingCopy = await env.MEDIA.get(messageMediaKey);
      let file: Blob;
      let copyBytes: ArrayBuffer | null = null;
      if (existingCopy) {
        file = new Blob([await existingCopy.arrayBuffer()], { type: product.image_media_type });
      } else {
        const object = await env.MEDIA.get(product.image_key);
        if (!object) {
          console.warn(JSON.stringify({ event: "catalog_image_missing" }));
          await sendWhatsAppReply(db, env, event, row, fallbackText, "catalog-fallback");
          return true;
        }
        copyBytes = await object.arrayBuffer();
        file = new Blob([copyBytes], { type: product.image_media_type });
      }
      const limit = whatsAppMediaLimit("image", file.type);
      const signature = new Uint8Array(await file.slice(0, 64).arrayBuffer());
      if (!limit || file.size > limit || !hasWhatsAppMediaSignature(signature, file.type)) {
        console.warn(JSON.stringify({ event: "catalog_image_invalid" }));
        await sendWhatsAppReply(db, env, event, row, fallbackText, "catalog-fallback");
        return true;
      }
      prepared.push({ product, file, messageMediaKey, copyBytes });
    }
  } catch (error) {
    console.error(JSON.stringify({
      event: "catalog_image_read_failed",
      name: error instanceof Error ? error.name : "unknown",
    }));
    await sendWhatsAppReply(db, env, event, row, fallbackText, "catalog-fallback");
    return true;
  }
  for (const [index, { product, file, messageMediaKey, copyBytes }] of prepared.entries()) {
    if (copyBytes) {
      try {
        await env.MEDIA.put(messageMediaKey, copyBytes, {
          httpMetadata: { contentType: product.image_media_type },
          customMetadata: { source: "catalog", productId: product.id },
        });
      } catch (error) {
        console.error(JSON.stringify({
          event: "catalog_image_copy_failed",
          name: error instanceof Error ? error.name : "unknown",
        }));
        const remainingText = [
          index === 0 ? visualNotice : null,
          ...prepared.slice(index).map((item) => productCaption(item.product)),
        ].filter(Boolean).join("\n\n");
        await sendWhatsAppReply(db, env, event, row, remainingText, "catalog-fallback");
        return true;
      }
    }
    let sent: boolean;
    try {
      const caption = [index === 0 ? visualNotice : null, productCaption(product)].filter(Boolean).join("\n\n");
      sent = await sendWhatsAppMediaReply(db, env, event, row, {
        suffix: `product:${product.id}`,
        type: "image",
        body: productCaption(product),
        file,
        mediaKey: messageMediaKey,
        caption,
        ephemeralMedia: true,
      });
    } catch (error) {
      const persisted = await db.prepare(
        "SELECT 1 AS found FROM messages WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
      ).bind(`out:${row.message_id}:product:${product.id}`, event.workspaceId).first<number>("found");
      if (!persisted) await env.MEDIA.delete(messageMediaKey);
      throw error;
    }
    if (!sent) return true;
  }
  return true;
}

async function sendAudioReply(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  text: string,
): Promise<boolean> {
  if (row.audio_disclosure_sent_at === null) {
    const disclosed = await sendWhatsAppReply(
      db,
      env,
      event,
      row,
      row.disclosure_sent_at === null
        ? "Vou responder por áudio. A voz a seguir é gerada por IA."
        : "A voz da resposta a seguir é gerada por IA.",
    );
    if (!disclosed) return false;
  }
  if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
  const localId = `out:${row.message_id}:audio`;
  const existing = await db.prepare(
    `SELECT status, media_key, media_type FROM messages
     WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
  ).bind(localId, event.workspaceId).first<{
    status: string;
    media_key: string | null;
    media_type: string | null;
  }>();
  if (["sent", "delivered", "read"].includes(existing?.status ?? "")) return true;

  const key = existing?.media_key ?? `workspace/${event.workspaceId}/messages/${row.message_id}/outbound-audio.ogg`;
  let file: Blob;
  if (existing?.media_key && existing.media_type) {
    file = await r2MessageBlob(env, existing.media_key, existing.media_type);
  } else {
    const speech = await synthesizeSpeech(env, text);
    file = speech.file;
    await env.MEDIA.put(key, await file.arrayBuffer(), {
      httpMetadata: { contentType: speech.mimeType },
      customMetadata: { model: speech.model, voice: speech.voice, source: "openai" },
    });
    try {
      await recordAudit(
        db,
        event.workspaceId!,
        "message.audio.synthesized",
        { conversationId: row.conversation_id, model: speech.model, voice: speech.voice },
        null,
        `speech:${event.entityId}`,
      );
    } catch {
      console.error(JSON.stringify({ event: "speech_audit_failed" }));
    }
  }
  try {
    return await sendWhatsAppMediaReply(db, env, event, row, {
      suffix: "audio",
      type: "audio",
      body: text,
      file,
      mediaKey: key,
      voice: true,
      markAudioDisclosure: true,
      ephemeralMedia: true,
    });
  } catch (error) {
    const persisted = await db.prepare(
      "SELECT 1 AS found FROM messages WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
    ).bind(localId, event.workspaceId).first<number>("found");
    if (!persisted) await env.MEDIA.delete(key);
    throw error;
  }
}

async function handleConsentCommand(
  db: Database,
  event: IntegrationEvent,
  row: InboundRow,
): Promise<boolean> {
  const normalized = row.body?.trim() ?? "";
  const optOut = /^(?:SAIR|PARAR|CANCELAR)[.! ]*$/iu.test(normalized);
  const reOptIn = /^(?:VOLTAR|INICIAR ATENDIMENTO)[.! ]*$/iu.test(normalized);
  if (!optOut && !reOptIn) return false;
  const commandTimestamp = row.provider_timestamp ?? row.message_created_at;
  const changed = reOptIn
    ? await db.prepare(
      `UPDATE conversations SET opted_out_at = NULL, mode = 'bot',
       opt_in_source = 'whatsapp_reopt_in', opt_in_purpose = 'customer_service',
       opt_in_version = 'mvp-2026-07-21', opt_in_at = ?3,
       consent_provider_timestamp = ?3, consent_message_created_at = ?4,
       updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2 AND (
         consent_provider_timestamp IS NULL OR consent_provider_timestamp < ?3
         OR (consent_provider_timestamp = ?3 AND coalesce(consent_message_created_at, 0) < ?4)
       )`,
    ).bind(row.conversation_id, event.workspaceId, commandTimestamp, row.message_created_at).run()
    : await db.prepare(
      `UPDATE conversations SET opted_out_at = ?3, mode = 'closed',
       consent_provider_timestamp = ?3, consent_message_created_at = ?4,
       updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2 AND (
         consent_provider_timestamp IS NULL OR consent_provider_timestamp < ?3
         OR (consent_provider_timestamp = ?3 AND coalesce(consent_message_created_at, 0) < ?4)
       )`,
    ).bind(row.conversation_id, event.workspaceId, commandTimestamp, row.message_created_at).run();
  await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
  if (changed.meta.changes === 1) {
    await recordAudit(
      db,
      event.workspaceId!,
      reOptIn ? "conversation.reopted_in" : "conversation.opted_out",
      { conversationId: row.conversation_id, source: "whatsapp" },
      null,
      `${reOptIn ? "reopt-in" : "opt-out"}:${event.entityId}`,
    );
  }
  return true;
}

async function processWhatsAppInbound(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  claimAttempts: number,
): Promise<void> {
  const row = await db.prepare(
    `SELECT m.id AS message_id, m.created_at AS message_created_at,
       CASE WHEN m.content_expires_at IS NULL OR m.content_expires_at > unixepoch() * 1000
         THEN m.body ELSE NULL END AS body,
       m.content_expires_at, m.type AS message_type, m.provider_media_id, m.provider_media_sha256,
       m.media_key, m.media_type,
       m.provider_timestamp, c.id AS conversation_id, c.wa_contact_id AS contact_id,
       c.mode, c.opted_out_at, c.disclosure_sent_at, c.audio_disclosure_sent_at, c.last_inbound_at,
       w.status AS workspace_status, w.plan_code, w.trial_ends_at,
       owner.email AS owner_email, owner.email_verified AS owner_email_verified,
       b.name AS bot_name, b.company_name, b.business_description, b.tone,
       b.instructions, b.qualification_questions_json AS questions_json,
       b.privacy_url, b.vector_store_id, b.status AS bot_status,
       wc.id AS connection_id, wc.provider, wc.phone_number_id
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id AND c.workspace_id = m.workspace_id
     JOIN workspaces w ON w.id = m.workspace_id
     JOIN user owner ON owner.id = w.owner_id
     JOIN bots b ON b.workspace_id = m.workspace_id
     JOIN whatsapp_connections wc ON wc.workspace_id = m.workspace_id AND wc.status = 'connected'
     WHERE m.workspace_id = ?1 AND m.meta_message_id = ?2 AND m.direction = 'inbound' LIMIT 1`,
  ).bind(event.workspaceId, event.entityId).first<InboundRow>();
  if (!row) throw new Error("inbound_dependency_missing");

  const recoveredResult = await persistedAgentResult(db, event);

  if (row.content_expires_at !== null && row.content_expires_at <= Date.now()) {
    await db.prepare(
      "UPDATE messages SET body = NULL, status = 'ignored', updated_at = unixepoch() * 1000 WHERE id = ?1",
    ).bind(row.message_id).run();
    return;
  }

  if (!/^55\d{10,11}$/.test(row.contact_id)) {
    await db.batch([
      db.prepare(
        `UPDATE conversations SET mode = 'closed', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId),
      db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id),
    ]);
    await recordAudit(
      db,
      event.workspaceId!,
      "conversation.unsupported_country",
      { conversationId: row.conversation_id, reason: "unsupported_country" },
      null,
      `country:${event.entityId}`,
    );
    return;
  }

  if (await handleConsentCommand(db, event, row)) return;

  const currentConversation = await db.prepare(
    "SELECT mode, opted_out_at FROM conversations WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
  ).bind(row.conversation_id, event.workspaceId).first<{
    mode: InboundRow["mode"];
    opted_out_at: number | null;
  }>();
  if (!currentConversation) throw new Error("conversation_dependency_missing");
  row.mode = currentConversation.mode;
  row.opted_out_at = currentConversation.opted_out_at;
  if (row.opted_out_at !== null) {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
    return;
  }
  if (recoveredResult && isPurchaseReadyDecision(recoveredResult)) {
    const recoveredSend = await sendWhatsAppReplyResult(
      db,
      env,
      event,
      row,
      "Perfeito! Vou chamar uma pessoa da equipe para continuar com você.",
      "purchase-ready",
      claimAttempts,
    );
    await reconcilePurchaseReady(db, event, row, recoveredResult, recoveredSend);
    return;
  }

  const cachedInboundMedia = await cacheInboundMedia(db, env, event, row);

  const newerInbound = await db.prepare(
    `SELECT 1 AS found FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
       AND direction = 'inbound' AND status = 'received' AND (
         coalesce(provider_timestamp, created_at) > ?3
         OR (coalesce(provider_timestamp, created_at) = ?3 AND created_at > ?4)
       ) LIMIT 1`,
  ).bind(
    event.workspaceId,
    row.conversation_id,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).first<number>("found");
  if (newerInbound) {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1 AND status = 'received'")
      .bind(row.message_id).run();
    return;
  }

  if (row.mode === "human") {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
    return;
  }
  if (!["text", "image", "audio"].includes(row.message_type)) {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, "unsupported_media", event.entityId);
    return;
  }
  if (row.message_type === "audio" && (!row.media_type || !supportsAudioTranscription(row.media_type))) {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, "unsupported_audio_format", event.entityId);
    return;
  }
  if (row.message_type === "text") {
    const routed = routeInboundMessage({ messageType: "text", text: row.body }, row.mode);
    if (routed.action === "handoff") {
      await automaticHandoff(db, event.workspaceId!, row.conversation_id, routed.reason, event.entityId);
      return;
    }
  } else if (row.body && /\bHUMANO\b/iu.test(row.body)) {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, "human_requested", event.entityId);
    return;
  }
  if (row.mode === "closed" && row.message_type === "text") {
    await db.prepare(
      `UPDATE conversations SET mode = 'bot', updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2`,
    ).bind(row.conversation_id, event.workspaceId).run();
  }

  const now = Date.now();
  const superWorkspace = isSuperUser(
    row.owner_email,
    Boolean(row.owner_email_verified),
    env.SUPER_USER_EMAIL,
  );
  const billing = await db.prepare(
    "SELECT grace_ends_at FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1",
  ).bind(event.workspaceId).first<{ grace_ends_at: number | null }>();
  const entitled = row.bot_status === "active" && (superWorkspace || (
    (row.workspace_status === "trialing" && Boolean(row.trial_ends_at && row.trial_ends_at > now))
    || row.workspace_status === "active"
    || (row.workspace_status === "past_due" && Boolean(billing?.grace_ends_at && billing.grace_ends_at > now))
  ));
  if (!entitled || !(await reserveAiReply(
    db,
    event.workspaceId!,
    row.plan_code,
    event.entityId,
    superWorkspace,
  ))) {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, entitled ? "quota_reached" : "automation_unavailable", event.entityId);
    return;
  }

  const inboundMedia = await prepareInboundMedia(db, env, event, row, cachedInboundMedia);
  if (await handleConsentCommand(db, event, row)) {
    await releaseAiReply(db, event.workspaceId!, event.entityId);
    return;
  }
  try {
    await assertAgentReady(db, event.workspaceId!);
  } catch (error) {
    if (!(error instanceof RouterError) || error.code !== "AGENT_NOT_READY") throw error;
    await releaseAiReply(db, event.workspaceId!, event.entityId);
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, "agent_not_ready", event.entityId);
    return;
  }
  if (row.message_type !== "text") {
    const routed = routeInboundMessage({ messageType: row.message_type, text: row.body }, row.mode);
    if (routed.action === "handoff") {
      await releaseAiReply(db, event.workspaceId!, event.entityId);
      await automaticHandoff(db, event.workspaceId!, row.conversation_id, routed.reason, event.entityId);
      return;
    }
    if (row.mode === "closed") {
      await db.prepare(
        `UPDATE conversations SET mode = 'bot', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId).run();
    }
  }

  const historyRows = (await db.prepare(
    `SELECT id, direction, type, body, status FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
       AND type IN ('text', 'image', 'audio') AND body IS NOT NULL
       AND status NOT IN ('failed', 'send_unknown', 'ignored')
       AND (content_expires_at IS NULL OR content_expires_at > unixepoch() * 1000)
       AND (coalesce(provider_timestamp, created_at) < ?3
         OR (coalesce(provider_timestamp, created_at) = ?3 AND created_at <= ?4))
     ORDER BY coalesce(provider_timestamp, created_at) DESC, created_at DESC LIMIT 12`,
  ).bind(
    event.workspaceId,
    row.conversation_id,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).all<{ id: string; direction: "inbound" | "outbound"; type: string; body: string; status: string }>()).results.reverse();
  const history: AgentMessage[] = historyRows.map((item) => {
    const shownProductId = item.direction === "outbound" && item.type === "image"
      && ["sent", "delivered", "read"].includes(item.status)
      ? item.id.match(/:product:([A-Za-z0-9_-]+)$/)?.[1]
      : null;
    return {
      role: item.direction === "inbound" ? "user" : "assistant",
      text: shownProductId ? `[Produto já exibido: ${shownProductId}]\n${item.body}` : item.body,
    };
  });
  if (row.message_type === "image" && inboundMedia) {
    const currentIndex = historyRows.findIndex((item) => item.id === row.message_id);
    if (currentIndex >= 0) {
      history[currentIndex].image = { dataUrl: await blobDataUrl(inboundMedia), detail: "auto" };
    }
  }
  const catalog = await workspaceCatalog(db, event.workspaceId!);
  const configuredQuestions = parseQuestions(row.questions_json);
  const leadState = await leadStateForAgent(
    db,
    event.workspaceId!,
    row.conversation_id,
    configuredQuestions,
  );
  let result = await persistedAgentResult(db, event);
  if (!result) {
    result = await runAgentDecision(env, {
      agent: {
        name: row.bot_name,
        companyName: row.company_name,
        businessDescription: row.business_description,
        tone: row.tone,
        instructions: row.instructions,
        qualificationQuestions: configuredQuestions,
      },
      messages: history,
      catalog: catalog.map(agentCatalogItem),
      vectorStoreId: row.vector_store_id,
      safetyIdentity: row.contact_id,
      leadState,
    });
    result = await persistAgentResult(db, event, result);
    await recordAgentUsage(db, event, result);
  }
  if (isPurchaseReadyDecision(result)) {
    const sendResult = await sendWhatsAppReplyResult(
      db,
      env,
      event,
      row,
      "Perfeito! Vou chamar uma pessoa da equipe para continuar com você.",
      "purchase-ready",
      claimAttempts,
    );
    await reconcilePurchaseReady(db, event, row, result, sendResult);
    return;
  }
  await saveLead(
    db,
    event.workspaceId!,
    row,
    result.decision.qualificationStage,
    result.decision.capturedAnswers,
    result.decision.summary,
    result.model === "catalog",
  );
  if (result.decision.action === "handoff") {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, result.decision.reasonCode, event.entityId);
  } else if (result.decision.action === "ignore") {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
  } else {
    const products = await currentSelectedProducts(db, event.workspaceId!, result.decision.productIds);
    if (result.decision.productIds.length && products.length !== result.decision.productIds.length) {
      await automaticHandoff(db, event.workspaceId!, row.conversation_id, "catalog_selection_stale", event.entityId);
      return;
    }
    const replyText = result.decision.replyText;
    if (products.length) {
      const sent = await sendCatalogReplies(db, env, event, row, products, replyText);
      if (!sent) {
        await automaticHandoff(db, event.workspaceId!, row.conversation_id, "catalog_selection_stale", event.entityId);
      }
      return;
    }
    if (!replyText) {
      await automaticHandoff(db, event.workspaceId!, row.conversation_id, "empty_agent_reply", event.entityId);
      return;
    }
    // ponytail: audio replies disabled — Meta media send postponed. Always text for now.
    // Re-enable: restore the asAudio ternary below (message_type === "audio"
    //   || explicitlyRequestsAudio(row.body) || result.decision.replyAsAudio).
    await sendWhatsAppReply(db, env, event, row, replyText);
  }
}

async function processAsaasEntitlement(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  storedKind: string,
): Promise<void> {
  const match = storedKind.match(
    /^asaas\.(?:payment|subscription)\.updated:(confirmed|overdue|refunded|canceled):([A-Za-z0-9_-]{1,128})$/,
  );
  if (!match) return;
  let state = match[1];
  const checkoutId = match[2];
  const reconciled = await currentAsaasState(env, event, state as SafeAsaasState);
  if (!reconciled) return;
  state = reconciled.state;
  const entitlementMarker = `billing:${event.eventKey}:${state}`;
  if (await db.prepare(
    "SELECT 1 AS found FROM audit_events WHERE id = ?1 LIMIT 1",
  ).bind(entitlementMarker).first<number>("found")) return;
  const checkout = await db.prepare(
    `SELECT id, workspace_id, asaas_checkout_id, external_reference, plan_code, billing_cycle,
       checkout_url, status, expires_at FROM checkout_sessions
     WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
  ).bind(checkoutId, event.workspaceId).first<CheckoutRow>();
  const billing = await db.prepare(
    `SELECT id, workspace_id, asaas_customer_id, asaas_subscription_id, checkout_session_id, plan_code,
       billing_cycle, status, current_period_end, grace_ends_at, canceled_at, provider_updated_at
     FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
  ).bind(event.workspaceId).first<BillingRow>();
  const happenedAt = reconciled.transitionAt;
  if (!checkout || !billing) throw new Error("billing_dependency_missing");
  if (billing.checkout_session_id !== checkout.id) {
    await recordAudit(
      db,
      event.workspaceId!,
      "billing.stale_checkout_event_ignored",
      {},
      null,
      entitlementMarker,
    );
    return;
  }
  if (event.kind === "asaas.subscription.updated"
    && billing.asaas_subscription_id !== event.entityId) {
    await recordAudit(
      db,
      event.workspaceId!,
      "billing.stale_subscription_event_ignored",
      {},
      null,
      entitlementMarker,
    );
    return;
  }
  const workspaceState = await db.prepare(
    "SELECT status, export_until FROM workspaces WHERE id = ?1 LIMIT 1",
  ).bind(event.workspaceId).first<{ status: string; export_until: number | null }>();
  const terminalWorkspace = workspaceState?.status === "canceled"
    || (workspaceState?.status === "export_only" && workspaceState.export_until === null);
  if (terminalWorkspace) {
    if (state === "confirmed" && checkout) {
      await db.prepare(
        "UPDATE checkout_sessions SET status = 'paid', updated_at = ?1 WHERE id = ?2",
      ).bind(happenedAt, checkout.id).run();
    } else if (state === "refunded" && billing) {
      await db.prepare(
        "UPDATE billing_accounts SET status = 'refunded', updated_at = ?1 WHERE workspace_id = ?2",
      ).bind(happenedAt, event.workspaceId).run();
    }
    await recordAudit(
      db,
      event.workspaceId!,
      "billing.event_after_account_deletion",
      { state },
      null,
      entitlementMarker,
    );
    return;
  }

  if (state === "confirmed") {
    const periodEnd = addPeriod(reconciled.periodBaseAt, checkout.billing_cycle);
    const result = await db.prepare(
      `INSERT INTO billing_accounts
         (id, workspace_id, plan_code, billing_cycle, status, current_period_end,
          provider_updated_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, unixepoch() * 1000)
       ON CONFLICT(workspace_id) DO UPDATE SET
         plan_code = excluded.plan_code, billing_cycle = excluded.billing_cycle,
         status = 'active',
         current_period_end = max(coalesce(billing_accounts.current_period_end, 0), excluded.current_period_end),
         grace_ends_at = NULL, canceled_at = NULL,
         provider_updated_at = excluded.provider_updated_at, updated_at = excluded.updated_at
       WHERE billing_accounts.status <> 'canceled'
         AND coalesce(billing_accounts.provider_updated_at, 0) <= excluded.provider_updated_at`,
    ).bind(crypto.randomUUID(), event.workspaceId, checkout.plan_code, checkout.billing_cycle, periodEnd, happenedAt).run();
    if (result.meta.changes) {
      await db.batch([
        db.prepare(
          `UPDATE workspaces SET status = 'active', plan_code = ?1,
           updated_at = unixepoch() * 1000 WHERE id = ?2 AND status <> 'canceled'
             AND NOT (status = 'export_only' AND export_until IS NULL)`,
        ).bind(checkout.plan_code, event.workspaceId),
        db.prepare(
          `UPDATE checkout_sessions SET status = 'paid', updated_at = unixepoch() * 1000
           WHERE id = ?1`,
        ).bind(checkout.id),
      ]);
      await recordAudit(
        db,
        event.workspaceId!,
        "billing.subscription.activated",
        { planCode: checkout.plan_code },
        null,
        entitlementMarker,
      );
    } else {
      await recordAudit(
        db,
        event.workspaceId!,
        "billing.subscription.confirmed_ignored",
        {},
        null,
        entitlementMarker,
      );
    }
    return;
  }
  if (!billing) throw new Error("billing_dependency_missing");
  const nextStatus = state === "overdue" ? "past_due" : state === "refunded" ? "refunded" : "canceled";
  const result = await db.prepare(
    `UPDATE billing_accounts SET status = ?1,
       grace_ends_at = CASE WHEN ?1 = 'past_due' THEN ?2 ELSE grace_ends_at END,
       canceled_at = CASE WHEN ?1 = 'canceled' THEN ?3 ELSE canceled_at END,
       provider_updated_at = ?3, updated_at = unixepoch() * 1000
     WHERE workspace_id = ?4 AND coalesce(provider_updated_at, 0) <= ?3`,
  ).bind(nextStatus, happenedAt + GRACE_MS, happenedAt, event.workspaceId).run();
  if (!result.meta.changes) {
    await recordAudit(db, event.workspaceId!, `billing.subscription.${state}`, {}, null, entitlementMarker);
    return;
  }
  const paidThrough = state === "canceled"
    && billing.current_period_end !== null
    && billing.current_period_end > happenedAt;
  const workspaceStatus = state === "overdue"
    ? "past_due"
    : state === "refunded"
      ? "suspended"
      : paidThrough ? "active" : "export_only";
  await db.prepare(
    `UPDATE workspaces SET status = ?1,
       export_until = CASE WHEN ?1 = 'export_only' THEN ?2 ELSE export_until END,
       updated_at = unixepoch() * 1000 WHERE id = ?3 AND status <> 'canceled'
         AND NOT (status = 'export_only' AND export_until IS NULL)`,
  ).bind(workspaceStatus, happenedAt + 30 * DAY_MS, event.workspaceId).run();
  await recordAudit(db, event.workspaceId!, `billing.subscription.${state}`, {}, null, entitlementMarker);
}

async function handoffFailedInbound(db: Database, event: IntegrationEvent, attempts: number): Promise<void> {
  if (!event.kind.endsWith(".message.received") || attempts < 2) return;
  const row = await db.prepare(
    `SELECT conversation_id FROM messages WHERE workspace_id = ?1 AND meta_message_id = ?2 LIMIT 1`,
  ).bind(event.workspaceId, event.entityId).first<string>("conversation_id");
  if (row) await automaticHandoff(db, event.workspaceId!, row, "integration_failed", event.entityId);
}

async function cleanupRejectedBaileysConnection(env: Env, connectionId: string): Promise<void> {
  try {
    await destroyBaileysSession(env, connectionId, false);
  } catch (error) {
    if (!(error instanceof WhatsAppTransportError && error.status === 404)) throw error;
  }
  await deleteBaileysAuthState(env, connectionId);
}

/** Consumes at-least-once integration events with a D1 claim/lease. */
export async function processIntegrationBatch(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const db = database(env);
  for (const message of batch.messages) {
    const event = integrationEvent(message.body);
    if (!event) {
      message.ack();
      continue;
    }
    const claim = await claimWebhook(db, event);
    if (claim.action === "done" || claim.action === "missing") {
      message.ack();
      continue;
    }
    if (claim.action === "busy") {
      message.retry({ delaySeconds: 30 });
      continue;
    }
    if (claim.action !== "process") {
      message.ack();
      continue;
    }
    try {
      if (event.kind.endsWith(".message.received")) await processWhatsAppInbound(db, env, event, claim.attempts);
      else if (event.kind.endsWith(".status.updated")) await processWhatsAppStatus(db, event, claim.storedKind);
      else if (event.kind === "baileys.connection.updated" && claim.storedKind.endsWith(":cleanup")) {
        await cleanupRejectedBaileysConnection(env, event.entityId);
      }
      else if (event.provider === "asaas") await processAsaasEntitlement(db, env, event, claim.storedKind);
      await markWebhookProcessed(db, event);
      const liveResources: RealtimeResource[] = event.kind.endsWith(".status.updated")
        ? ["messages"]
        : event.kind.endsWith(".message.received")
          ? ["account", "conversations", "messages"]
          : ["account"];
      await notifyWorkspace(env, event.workspaceId!, liveResources);
      message.ack();
    } catch (error) {
      const code = error instanceof OpenAIError
        ? error.code
        : error instanceof IntegrationInputError
          ? error.code
          : error instanceof Error ? error.name : "unknown";
      if (event.kind.endsWith(".message.received") && claim.attempts >= 2) {
        await handoffFailedInbound(db, event, claim.attempts);
        const storedResult = await persistedAgentResult(db, event);
        if (storedResult) {
          try {
            await recordAgentUsage(db, event, storedResult);
          } catch {
            console.error(JSON.stringify({ event: "integration_usage_reconciliation_failed" }));
            await db.prepare(
              `UPDATE webhook_events SET status = 'failed', error_code = 'USAGE_RECONCILIATION_FAILED',
               updated_at = unixepoch() * 1000 WHERE provider = ?1 AND event_id = ?2`,
            ).bind(event.provider, event.eventKey).run();
            message.retry({ delaySeconds: Math.min(300, 5 * (2 ** Math.min(claim.attempts, 6))) });
            continue;
          }
        } else {
          await releaseAiReply(db, event.workspaceId!, event.entityId);
        }
        await db.prepare(
          `UPDATE webhook_events SET status = 'processed', error_code = ?1,
           processed_at = unixepoch() * 1000, result_json = NULL, result_expires_at = NULL,
           updated_at = unixepoch() * 1000 WHERE provider = ?2 AND event_id = ?3`,
        ).bind(code.slice(0, 120), event.provider, event.eventKey).run();
        await notifyWorkspace(env, event.workspaceId!, ["account", "conversations", "messages"]);
        console.error(JSON.stringify({ event: "integration_failed_handoff", code, attempts: claim.attempts }));
        message.ack();
        continue;
      }
      await db.prepare(
        `UPDATE webhook_events SET status = 'failed', error_code = ?1,
         updated_at = unixepoch() * 1000 WHERE provider = ?2 AND event_id = ?3`,
      ).bind(code.slice(0, 120), event.provider, event.eventKey).run();
      await handoffFailedInbound(db, event, claim.attempts);
      console.error(JSON.stringify({ event: "integration_queue_error", provider: event.provider, kind: event.kind, code, attempts: claim.attempts }));
      message.retry({ delaySeconds: Math.min(300, 5 * (2 ** Math.min(claim.attempts, 6))) });
    }
  }
}

type ReconciledAsaasState = {
  entityId: string;
  kind: "asaas.payment.updated" | "asaas.subscription.updated";
  state: "confirmed" | "overdue" | "refunded" | "canceled";
};

async function asaasReferenceState(
  env: Env,
  externalReference: string,
): Promise<{ exists: boolean; event: ReconciledAsaasState | null } | null> {
  const apiKey = env.ASAAS_API_KEY?.trim();
  if (!apiKey) return null;
  let exists = false;
  try {
    for (const resource of ["payments", "subscriptions"] as const) {
      const url = new URL(`${asaasBaseUrl(env)}/${resource}`);
      url.searchParams.set("externalReference", externalReference);
      url.searchParams.set("limit", "1");
      const response = await fetch(url, {
        headers: { access_token: apiKey, "user-agent": "Umi/1.0" },
      });
      if (!response.ok) return null;
      const value = await response.json() as unknown;
      const items = isRecord(value) && Array.isArray(value.data) ? value.data : [];
      for (const item of items) {
        if (!isRecord(item) || item.externalReference !== externalReference) continue;
        exists = true;
        const entityId = boundedString(item.id, 200);
        const status = boundedString(item.status, 80);
        if (!entityId || !PROVIDER_ID.test(entityId) || !status) continue;
        const state = safeAsaasState(resource, status);
        if (state) {
          return {
            exists: true,
            event: {
              entityId,
              kind: resource === "payments" ? "asaas.payment.updated" : "asaas.subscription.updated",
              state,
            },
          };
        }
      }
    }
    return { exists, event: null };
  } catch {
    return null;
  }
}

async function reconcileUnknownCheckouts(db: Database, env: Env, now: number): Promise<void> {
  const rows = (await db.prepare(
    `SELECT id, external_reference FROM checkout_sessions
     WHERE status = 'pending' AND checkout_url IS NULL
       AND expires_at IS NOT NULL AND expires_at <= ?1
     ORDER BY created_at LIMIT 25`,
  ).bind(now).all<{ id: string; external_reference: string }>()).results;
  for (const row of rows) {
    const result = await asaasReferenceState(env, row.external_reference);
    if (result === null) continue;
    if (result.event) {
      const checkout = await db.prepare(
        "SELECT workspace_id FROM checkout_sessions WHERE id = ?1 LIMIT 1",
      ).bind(row.id).first<string>("workspace_id");
      if (!checkout || !env.EVENT_QUEUE) continue;
      const event: IntegrationEvent = {
        provider: "asaas",
        eventKey: `asaas:reconcile:${result.event.entityId}:${result.event.state}`,
        workspaceId: checkout,
        kind: result.event.kind,
        entityId: result.event.entityId,
        receivedAt: new Date(now).toISOString(),
      };
      const status = await persistWebhookEvent(
        db,
        event,
        checkout,
        `${event.kind}:${result.event.state}:${row.id}`,
      );
      if (status === "received" || status === "failed") {
        await enqueueEvents(db, env.EVENT_QUEUE, [event]);
      }
      continue;
    }
    await db.prepare(
      `UPDATE checkout_sessions SET status = ?1,
       expires_at = CASE WHEN ?1 = 'pending' THEN ?2 ELSE expires_at END,
       updated_at = ?3 WHERE id = ?4 AND status = 'pending' AND checkout_url IS NULL`,
    ).bind(result.exists ? "pending" : "expired", now + DAY_MS, now, row.id).run();
  }
}

async function unsubscribeMeta(env: Env, wabaId: string): Promise<void> {
  const version = required(env, "META_GRAPH_VERSION");
  const token = required(env, "META_SYSTEM_USER_TOKEN");
  let response: Response;
  try {
    response = await fetch(`https://graph.facebook.com/${version}/${wabaId}/subscribed_apps`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
  } catch {
    throw new MetaApiError(0, "unknown");
  }
  if (!response.ok && response.status !== 404) throw new MetaApiError(response.status, "rejected");
}

async function anonymizedEmail(userId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId)));
  const suffix = Array.from(digest.slice(0, 12), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `deleted-${suffix}@invalid.umi`;
}

async function cleanupExpiredExports(db: Database, env: Env, now: number): Promise<void> {
  const rows = (await db.prepare(
    `SELECT w.id AS workspace_id, w.owner_id, u.email AS owner_email,
       b.id AS bot_id, b.vector_store_id, wc.id AS connection_id,
       wc.provider AS whatsapp_provider, wc.waba_id,
       ba.status AS billing_status
     FROM workspaces w
     JOIN user u ON u.id = w.owner_id
     LEFT JOIN bots b ON b.workspace_id = w.id
     LEFT JOIN whatsapp_connections wc ON wc.workspace_id = w.id
     LEFT JOIN billing_accounts ba ON ba.workspace_id = w.id
     WHERE w.status = 'export_only' AND w.export_until IS NOT NULL AND w.export_until <= ?1
     ORDER BY w.export_until LIMIT 5`,
  ).bind(now).all<ExportCleanupRow>()).results;

  for (const row of rows) {
    if (row.billing_status && !["canceled", "refunded", "chargeback"].includes(row.billing_status)) continue;
    try {
      if (row.whatsapp_provider === "meta" && row.waba_id) await unsubscribeMeta(env, row.waba_id);
      if (row.whatsapp_provider === "baileys" && row.connection_id) {
        try {
          await destroyBaileysSession(env, row.connection_id);
        } catch {
          console.error(JSON.stringify({ event: "baileys_remote_logout_unknown", connectionId: row.connection_id }));
        }
        await deleteBaileysAuthState(env, row.connection_id);
      }
      await deleteWorkspaceMedia(env, row.workspace_id);
      if (row.bot_id) {
        const files = (await db.prepare(
          `SELECT id, openai_file_id FROM knowledge_files
           WHERE workspace_id = ?1 AND bot_id = ?2`,
        ).bind(row.workspace_id, row.bot_id).all<{ id: string; openai_file_id: string }>()).results;
        for (const file of files) {
          if (!file.openai_file_id.startsWith("pending:")) {
            if (!row.vector_store_id) throw new Error("knowledge_store_missing");
            await deleteKnowledgeFile(env, row.vector_store_id, file.openai_file_id);
          }
          await db.prepare(
            "DELETE FROM knowledge_files WHERE id = ?1 AND workspace_id = ?2",
          ).bind(file.id, row.workspace_id).run();
        }
        if (row.vector_store_id) {
          await deleteKnowledgeStore(env, row.vector_store_id);
          await db.prepare(
            "UPDATE bots SET vector_store_id = NULL WHERE id = ?1 AND workspace_id = ?2",
          ).bind(row.bot_id, row.workspace_id).run();
        }
      }

      const replacementEmail = await anonymizedEmail(row.owner_id);
      await db.batch([
        db.prepare("DELETE FROM account WHERE user_id = ?1").bind(row.owner_id),
        db.prepare("DELETE FROM session WHERE user_id = ?1").bind(row.owner_id),
        db.prepare("DELETE FROM verification WHERE identifier = ?1").bind(row.owner_email),
        db.prepare(
          `UPDATE checkout_sessions SET checkout_url = NULL,
           status = CASE WHEN status = 'pending' THEN 'canceled' ELSE status END,
           expires_at = NULL, updated_at = ?1 WHERE workspace_id = ?2`,
        ).bind(now, row.workspace_id),
        db.prepare("DELETE FROM webhook_events WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM audit_events WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM usage_monthly WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM message_templates WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM whatsapp_connections WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM products WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM conversations WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare("DELETE FROM bots WHERE workspace_id = ?1").bind(row.workspace_id),
        db.prepare(
          `UPDATE user SET name = 'Conta excluída', email = ?1, email_verified = 0,
           image = NULL, updated_at = ?2 WHERE id = ?3`,
        ).bind(replacementEmail, now, row.owner_id),
        db.prepare(
          `UPDATE workspaces SET name = 'Conta excluída', export_until = NULL,
           updated_at = ?1 WHERE id = ?2`,
        ).bind(now, row.workspace_id),
      ]);
    } catch (error) {
      console.error(JSON.stringify({
        event: "account_cleanup_error",
        name: error instanceof Error ? error.name : "unknown",
      }));
    }
  }
}

function baseIntegrationKind(storedKind: string): IntegrationEvent["kind"] | null {
  for (const kind of INTEGRATION_KINDS) {
    if (storedKind === kind || storedKind.startsWith(`${kind}:`)) return kind;
  }
  return null;
}

async function requeueStuckWebhooks(db: Database, env: Env, now: number): Promise<void> {
  if (!env.EVENT_QUEUE) return;
  const rows = (await db.prepare(
    `SELECT provider, event_id, workspace_id, kind, entity_id, received_at
     FROM webhook_events WHERE status IN ('received', 'failed')
       AND workspace_id IS NOT NULL AND attempts < 5 AND updated_at < ?1
       AND received_at > ?2 ORDER BY received_at LIMIT 50`,
  ).bind(now - 5 * 60_000, now - 7 * DAY_MS).all<{
      provider: "meta" | "baileys" | "asaas";
    event_id: string;
    workspace_id: string;
    kind: string;
    entity_id: string;
    received_at: number;
  }>()).results;
  const events = rows.flatMap((row): IntegrationEvent[] => {
    const kind = baseIntegrationKind(row.kind);
    if (!kind || !kind.startsWith(`${row.provider}.`)) return [];
    return [{
      provider: row.provider,
      eventKey: row.event_id,
      workspaceId: row.workspace_id,
      kind,
      entityId: row.entity_id,
      receivedAt: new Date(row.received_at).toISOString(),
    }];
  });
  if (events.length) await enqueueEvents(db, env.EVENT_QUEUE, events);
}

async function cleanupPendingProductMedia(db: Database, env: Env): Promise<void> {
  if (!env.MEDIA) return;
  const rows = (await db.prepare(
    `SELECT id, workspace_id, metadata FROM audit_events
     WHERE kind = 'media.cleanup.pending' ORDER BY created_at LIMIT 100`,
  ).all<{ id: string; workspace_id: string; metadata: string }>()).results;
  for (const row of rows) {
    let key: string | null = null;
    try {
      const metadata = JSON.parse(row.metadata) as unknown;
      key = isRecord(metadata) && typeof metadata.key === "string" ? metadata.key : null;
    } catch {
      // Invalid internal cleanup metadata is discarded below.
    }
    if (!key || !key.startsWith(`workspace/${row.workspace_id}/products/`)) {
      await db.prepare(
        "DELETE FROM audit_events WHERE id = ?1 AND workspace_id = ?2 AND kind = 'media.cleanup.pending'",
      ).bind(row.id, row.workspace_id).run();
      console.error(JSON.stringify({ event: "product_image_cleanup_invalid" }));
      continue;
    }
    try {
      const referenced = await db.prepare(
        "SELECT 1 AS found FROM products WHERE workspace_id = ?1 AND image_key = ?2 LIMIT 1",
      ).bind(row.workspace_id, key).first<number>("found");
      if (!referenced) await env.MEDIA.delete(key);
      await db.prepare(
        "DELETE FROM audit_events WHERE id = ?1 AND workspace_id = ?2 AND kind = 'media.cleanup.pending'",
      ).bind(row.id, row.workspace_id).run();
    } catch {
      console.error(JSON.stringify({ event: "product_image_cleanup_retry_failed" }));
    }
  }
}

async function cleanupExpiredMessageMedia(db: Database, env: Env, now: number): Promise<void> {
  if (!env.MEDIA) return;
  for (let batch = 0; batch < 10; batch += 1) {
    const rows = (await db.prepare(
      `SELECT id, workspace_id, media_key FROM messages
       WHERE media_key IS NOT NULL AND content_expires_at IS NOT NULL AND content_expires_at <= ?1
       ORDER BY content_expires_at LIMIT 100`,
    ).bind(now).all<{ id: string; workspace_id: string; media_key: string }>()).results;
    if (!rows.length) return;
    try {
      await env.MEDIA.delete([...new Set(rows.map((row) => row.media_key))]);
    } catch (error) {
      console.error(JSON.stringify({
        event: "expired_media_cleanup_failed",
        name: error instanceof Error ? error.name : "unknown",
      }));
      return;
    }
    await db.batch(rows.map((row) => db.prepare(
      `UPDATE messages SET media_key = NULL, updated_at = ?1
       WHERE id = ?2 AND workspace_id = ?3 AND media_key = ?4`,
    ).bind(now, row.id, row.workspace_id, row.media_key)));
    if (rows.length < 100) return;
  }
  const backlog = await db.prepare(
    `SELECT 1 AS found FROM messages
     WHERE media_key IS NOT NULL AND content_expires_at IS NOT NULL AND content_expires_at <= ?1 LIMIT 1`,
  ).bind(now).first<number>("found");
  if (backlog) console.error(JSON.stringify({ event: "expired_media_cleanup_backlog" }));
}

/** Scheduled retention, ambiguous-checkout reconciliation, and entitlement maintenance. */
export async function runScheduledMaintenance(env: Env): Promise<void> {
  const db = database(env);
  const now = Date.now();
  await reconcileUnknownCheckouts(db, env, now);
  await requeueStuckWebhooks(db, env, now);
  await cleanupExpiredExports(db, env, now);
  await cleanupPendingProductMedia(db, env);
  await cleanupExpiredMessageMedia(db, env, now);
  await db.batch([
    db.prepare(
      `UPDATE webhook_events SET result_json = NULL, result_expires_at = NULL, updated_at = ?1
       WHERE result_expires_at IS NOT NULL AND result_expires_at <= ?1`,
    ).bind(now),
    db.prepare(
      `UPDATE messages SET body = NULL, provider_media_id = NULL,
       provider_media_sha256 = NULL, updated_at = ?1
       WHERE content_expires_at IS NOT NULL AND content_expires_at <= ?1
         AND (body IS NOT NULL OR provider_media_id IS NOT NULL OR provider_media_sha256 IS NOT NULL)`,
    ).bind(now),
    db.prepare(
      "DELETE FROM lead_records WHERE updated_at < ?1",
    ).bind(now - 365 * DAY_MS),
    db.prepare(
      `UPDATE billing_accounts SET status = 'suspended', updated_at = ?1
       WHERE status = 'past_due' AND grace_ends_at IS NOT NULL AND grace_ends_at <= ?1`,
    ).bind(now),
    db.prepare(
      `UPDATE workspaces SET status = 'suspended', updated_at = ?1 WHERE status = 'past_due'
       AND EXISTS (SELECT 1 FROM billing_accounts b WHERE b.workspace_id = workspaces.id
         AND b.status = 'suspended')`,
    ).bind(now),
    db.prepare(
      `UPDATE workspaces SET status = 'suspended', updated_at = ?1
       WHERE status = 'trialing' AND trial_ends_at IS NOT NULL AND trial_ends_at <= ?1`,
    ).bind(now),
    db.prepare(
      `UPDATE checkout_sessions SET status = 'expired', updated_at = ?1
       WHERE status = 'pending' AND checkout_url IS NOT NULL AND expires_at IS NOT NULL AND expires_at <= ?1`,
    ).bind(now),
    db.prepare(
      `UPDATE billing_accounts SET status = 'canceled', canceled_at = ?1, updated_at = ?1
       WHERE status = 'pending' AND NOT EXISTS (
         SELECT 1 FROM checkout_sessions c WHERE c.workspace_id = billing_accounts.workspace_id
           AND c.status = 'pending'
       )`,
    ).bind(now),
    db.prepare(
      `UPDATE webhook_events SET status = 'failed', error_code = 'expired', updated_at = ?1
       WHERE provider = 'meta' AND kind = 'meta.signup.nonce' AND status = 'received'
         AND received_at < ?2`,
    ).bind(now, now - 10 * 60_000),
    db.prepare(
      `UPDATE workspaces SET status = 'export_only', export_until = ?1, updated_at = ?2
       WHERE status = 'active' AND EXISTS (
         SELECT 1 FROM billing_accounts b WHERE b.workspace_id = workspaces.id
           AND b.status = 'canceled' AND b.current_period_end IS NOT NULL AND b.current_period_end <= ?2
       )`,
    ).bind(now + 30 * DAY_MS, now),
  ]);
  // Fiscal billing rows and their pseudonymous workspace/user keys remain after operational data deletion.
}
