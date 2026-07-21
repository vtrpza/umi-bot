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
  exchangeEmbeddedSignupCode,
  readVerifiedMetaWebhook,
  routeInboundMessage,
  sendWhatsAppText,
  startEmbeddedSignup,
  subscribeWhatsAppBusinessAccount,
  validateMetaWebhookChallenge,
  type MetaMessageEvent,
} from "./meta";
import {
  OpenAIError,
  deleteKnowledgeFile,
  deleteKnowledgeStore,
  runAgentDecision,
  type AgentMessage,
  type AgentRunResult,
} from "./openai";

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
const INTEGRATION_KINDS = new Set<IntegrationEvent["kind"]>([
  "meta.message.received",
  "meta.status.updated",
  "meta.template.updated",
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
  workspace_id: string;
  waba_id: string;
  phone_number_id: string;
  display_phone: string;
  status: string;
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
  provider_timestamp: number | null;
  conversation_id: string;
  contact_id: string;
  mode: "bot" | "human" | "closed";
  opted_out_at: number | null;
  disclosure_sent_at: number | null;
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
  phone_number_id: string;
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
    `SELECT company_name, business_description,
       (SELECT count(*) FROM knowledge_files k
        WHERE k.workspace_id = b.workspace_id AND k.bot_id = b.id AND k.status = 'ready') AS ready_files
     FROM bots b WHERE b.workspace_id = ?1 LIMIT 1`,
  ).bind(workspaceId).first<{
    company_name: string;
    business_description: string;
    ready_files: number;
  }>();
  if (!agent?.company_name.trim() || !agent.business_description.trim() || agent.ready_files < 1) {
    throw new RouterError(
      409,
      "AGENT_NOT_READY",
      "Conclua os dados do negócio e envie ao menos um arquivo antes de conectar o WhatsApp.",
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

async function persistMetaInbound(
  db: Database,
  event: MetaMessageEvent,
  workspaceId: string,
): Promise<void> {
  const now = Date.now();
  const timestamp = new Date(event.timestamp).getTime();
  const conversation = await db.prepare(
    `INSERT INTO conversations
       (id, workspace_id, wa_contact_id, opt_in_source, opt_in_purpose, opt_in_version,
        opt_in_at, last_inbound_at, window_expires_at, updated_at)
     VALUES (?1, ?2, ?3, 'whatsapp_inbound', 'customer_service', 'mvp-2026-07-21', ?4, ?4, ?5, ?6)
     ON CONFLICT(workspace_id, wa_contact_id) DO UPDATE SET
       last_inbound_at = max(coalesce(last_inbound_at, 0), excluded.last_inbound_at),
       window_expires_at = max(coalesce(window_expires_at, 0), excluded.window_expires_at),
       updated_at = excluded.updated_at
     RETURNING id`,
  ).bind(
    crypto.randomUUID(), workspaceId, event.from, timestamp, timestamp + DAY_MS, now,
  ).first<string>("id");
  if (!conversation) throw new Error("conversation_upsert_failed");

  await db.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, meta_message_id, direction, type, body,
        status, provider_timestamp, content_expires_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, 'inbound', ?5, ?6, 'received', ?7, ?8,
       max(?9, coalesce((SELECT max(created_at) + 1 FROM messages
         WHERE workspace_id = ?2 AND conversation_id = ?3), ?9)),
       max(?9, coalesce((SELECT max(created_at) + 1 FROM messages
         WHERE workspace_id = ?2 AND conversation_id = ?3), ?9)))
     ON CONFLICT(meta_message_id) DO NOTHING`,
  ).bind(
    crypto.randomUUID(), workspaceId, conversation, event.entityId,
    event.messageType === "text" ? "text" : "unsupported",
    event.messageType === "text" ? event.text : null,
    timestamp, now + DAY_MS, now,
  ).run();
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
        `SELECT workspace_id, waba_id, phone_number_id, display_phone, status
         FROM whatsapp_connections
         WHERE waba_id = ?1 AND phone_number_id = ?2 AND status = 'connected' LIMIT 1`,
      ).bind(event.wabaId, event.phoneNumberId).first<ConnectionRow>();
      connections.set(key, connection);
    }
    if (!connection) continue;

    if (event.kind === "meta.message.received") {
      await persistMetaInbound(db, event, connection.workspace_id);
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
           (id, workspace_id, waba_id, phone_number_id, display_phone, status, updated_at)
         SELECT ?1, ?2, ?3, ?4, '', 'pending', ?5 FROM workspaces
         WHERE id = ?2 AND (?6 = 1 OR status NOT IN ('canceled', 'export_only'))
         ON CONFLICT(workspace_id) DO UPDATE SET
           id = excluded.id, waba_id = excluded.waba_id,
           phone_number_id = excluded.phone_number_id, display_phone = '',
           status = 'pending', connected_at = NULL, updated_at = excluded.updated_at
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
           AND phone_number_id = ?6 AND status = 'pending'`,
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
  const [billing, wabaId] = await Promise.all([
    db.prepare(
      `SELECT status, billing_cycle, asaas_subscription_id
       FROM billing_accounts WHERE workspace_id = ?1 LIMIT 1`,
    ).bind(workspaceId).first<{
      status: string;
      billing_cycle: BillingPeriod;
      asaas_subscription_id: string | null;
    }>(),
    db.prepare(
      `SELECT waba_id FROM whatsapp_connections
       WHERE workspace_id = ?1 AND status <> 'disconnected' LIMIT 1`,
    ).bind(workspaceId).first<string>("waba_id"),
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
  if (wabaId) await unsubscribeMeta(env, wabaId);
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

const PRIVATE_ROUTES = new Set([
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
  try {
    if (path === "/webhooks/meta") return await metaWebhook(request, env);
    if (path === "/webhooks/asaas") return await asaasWebhook(request, env);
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
    if (error instanceof MetaApiError || error instanceof AsaasApiError) {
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
    (provider !== "meta" && provider !== "asaas")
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

async function processMetaStatus(db: Database, event: IntegrationEvent, storedKind: string): Promise<void> {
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
      `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
       WHERE id = ?1 AND workspace_id = ?2`,
    ).bind(conversationId, workspaceId),
    db.prepare(
      `UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000
       WHERE workspace_id = ?1 AND conversation_id = ?2 AND direction = 'outbound'
         AND id LIKE 'out:%' AND status = 'pending'`,
    ).bind(workspaceId, conversationId),
    db.prepare(
      `INSERT INTO lead_records (id, workspace_id, conversation_id, stage)
       VALUES (?1, ?2, ?3, 'handoff')
       ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET
         stage = 'handoff', updated_at = unixepoch() * 1000`,
    ).bind(crypto.randomUUID(), workspaceId, conversationId),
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
  if (
    !["reply", "handoff", "ignore"].includes(String(decision.action))
    || (decision.replyText !== null && typeof decision.replyText !== "string")
    || typeof decision.reasonCode !== "string"
    || !["new", "collecting", "qualified", "handoff"].includes(String(decision.qualificationStage))
    || captured.length > 3
    || captured.some((item) => !isRecord(item) || !/^q[1-3]$/.test(String(item.questionId)) || typeof item.value !== "string")
    || (decision.summary !== null && typeof decision.summary !== "string")
    || !Array.isArray(parsed.sources) || parsed.sources.some((source) => typeof source !== "string")
    || typeof parsed.model !== "string"
    || [usage.inputTokens, usage.outputTokens, usage.fileSearchCalls, usage.costMicrosUsd]
      .some((number) => typeof number !== "number" || !Number.isFinite(number) || number < 0)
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
  const metadata = await db.prepare(
    "SELECT metadata FROM audit_events WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
  ).bind(marker, workspaceId).first<string>("metadata");
  let month = new Date().toISOString().slice(0, 7);
  try {
    const value = JSON.parse(metadata ?? "{}") as unknown;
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
  stage: "new" | "collecting" | "qualified" | "handoff",
  captured: Array<{ questionId: string; value: string }>,
  summary: string | null,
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
       stage = excluded.stage, answers = excluded.answers,
       summary = coalesce(excluded.summary, lead_records.summary),
       updated_at = unixepoch() * 1000`,
  ).bind(crypto.randomUUID(), workspaceId, row.conversation_id, stage, JSON.stringify(answers), summary).run();
}

async function sendMetaReply(
  db: Database,
  env: Env,
  event: IntegrationEvent,
  row: InboundRow,
  text: string,
): Promise<boolean> {
  const apiVersion = required(env, "META_GRAPH_VERSION");
  const token = required(env, "META_SYSTEM_USER_TOKEN");
  const disclosure = row.disclosure_sent_at === null
    ? `Sou o assistente virtual da ${row.company_name}, operado com IA. Posso errar. Não envie senhas ou dados de cartão. Digite HUMANO para falar com uma pessoa. Privacidade: ${row.privacy_url ?? new URL("/privacidade", required(env, "APP_BASE_URL")).toString()}\n\n`
    : "";
  const body = `${disclosure}${text}`.slice(0, 4_096);
  const localId = `out:${event.entityId}`;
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
    if (["sent", "delivered", "read"].includes(existing ?? "")) return true;
    if (!existing) return false;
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

  let sent: Awaited<ReturnType<typeof sendWhatsAppText>>;
  try {
    sent = await sendWhatsAppText({
      apiVersion,
      phoneNumberId: row.phone_number_id,
      accessToken: token,
      to: row.contact_id,
      text: body,
      lastInboundAt: row.last_inbound_at ?? row.provider_timestamp ?? Date.now(),
      replyToMessageId: event.entityId,
    });
  } catch (error) {
    const status = error instanceof MetaApiError && error.outcome === "unknown" ? "send_unknown" : "failed";
    await db.batch([
      db.prepare(
        `UPDATE messages SET status = ?1, updated_at = unixepoch() * 1000 WHERE id = ?2`,
      ).bind(status, localId),
      db.prepare(
        `UPDATE conversations SET mode = 'human', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2`,
      ).bind(row.conversation_id, event.workspaceId),
    ]);
    return false;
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
    return false;
  }

  const accounting = await Promise.allSettled([
    addUsageOnce(db, event.workspaceId!, `usage-meta:${event.entityId}`, { meta: 1 }),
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

async function processMetaInbound(db: Database, env: Env, event: IntegrationEvent): Promise<void> {
  const row = await db.prepare(
    `SELECT m.id AS message_id, m.created_at AS message_created_at,
       CASE WHEN m.content_expires_at IS NULL OR m.content_expires_at > unixepoch() * 1000
         THEN m.body ELSE NULL END AS body,
       m.content_expires_at, m.type AS message_type,
       m.provider_timestamp, c.id AS conversation_id, c.wa_contact_id AS contact_id,
       c.mode, c.opted_out_at, c.disclosure_sent_at, c.last_inbound_at,
       w.status AS workspace_status, w.plan_code, w.trial_ends_at,
       owner.email AS owner_email, owner.email_verified AS owner_email_verified,
       b.name AS bot_name, b.company_name, b.business_description, b.tone,
       b.instructions, b.qualification_questions_json AS questions_json,
       b.privacy_url, b.vector_store_id, b.status AS bot_status,
       wc.phone_number_id
     FROM messages m
     JOIN conversations c ON c.id = m.conversation_id AND c.workspace_id = m.workspace_id
     JOIN workspaces w ON w.id = m.workspace_id
     JOIN user owner ON owner.id = w.owner_id
     JOIN bots b ON b.workspace_id = m.workspace_id
     JOIN whatsapp_connections wc ON wc.workspace_id = m.workspace_id AND wc.status = 'connected'
     WHERE m.workspace_id = ?1 AND m.meta_message_id = ?2 AND m.direction = 'inbound' LIMIT 1`,
  ).bind(event.workspaceId, event.entityId).first<InboundRow>();
  if (!row) throw new Error("inbound_dependency_missing");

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

  const normalizedCommand = row.body?.trim() ?? "";
  const optOutRequested = /^(?:SAIR|PARAR|CANCELAR)[.! ]*$/iu.test(normalizedCommand);
  const reOptInRequested = /^(?:VOLTAR|INICIAR ATENDIMENTO)[.! ]*$/iu.test(normalizedCommand);
  const commandTimestamp = row.provider_timestamp ?? row.message_created_at;
  if (reOptInRequested) {
    const changed = await db.prepare(
      `UPDATE conversations SET opted_out_at = NULL, mode = 'bot',
       opt_in_source = 'whatsapp_reopt_in', opt_in_purpose = 'customer_service',
       opt_in_version = 'mvp-2026-07-21', opt_in_at = ?3,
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
        "conversation.reopted_in",
        { conversationId: row.conversation_id, source: "whatsapp" },
        null,
        `reopt-in:${event.entityId}`,
      );
    }
    return;
  }
  if (optOutRequested) {
    const changed = await db.prepare(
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
        "conversation.opted_out",
        { conversationId: row.conversation_id, source: "whatsapp" },
        null,
        `opt-out:${event.entityId}`,
      );
    }
    return;
  }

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

  const routed = routeInboundMessage(
    { messageType: row.message_type === "unsupported" ? "unsupported" : "text", text: row.body },
    row.mode,
  );
  if (routed.action === "ignore") {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
    return;
  }
  if (routed.action === "handoff") {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, routed.reason, event.entityId);
    return;
  }
  if (row.mode === "closed") {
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

  const historyRows = (await db.prepare(
    `SELECT direction, body FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
       AND type = 'text' AND body IS NOT NULL AND status NOT IN ('failed', 'send_unknown', 'ignored')
       AND (content_expires_at IS NULL OR content_expires_at > unixepoch() * 1000)
       AND (coalesce(provider_timestamp, created_at) < ?3
         OR (coalesce(provider_timestamp, created_at) = ?3 AND created_at <= ?4))
     ORDER BY coalesce(provider_timestamp, created_at) DESC, created_at DESC LIMIT 12`,
  ).bind(
    event.workspaceId,
    row.conversation_id,
    row.provider_timestamp ?? row.message_created_at,
    row.message_created_at,
  ).all<{ direction: "inbound" | "outbound"; body: string }>()).results.reverse();
  const history: AgentMessage[] = historyRows.map((item) => ({
    role: item.direction === "inbound" ? "user" : "assistant",
    text: item.body,
  }));
  let result = await persistedAgentResult(db, event);
  if (!result) {
    result = await runAgentDecision(env, {
      agent: {
        name: row.bot_name,
        companyName: row.company_name,
        businessDescription: row.business_description,
        tone: row.tone,
        instructions: row.instructions,
        qualificationQuestions: parseQuestions(row.questions_json),
      },
      messages: history,
      vectorStoreId: row.vector_store_id,
      safetyIdentity: row.contact_id,
    });
    result = await persistAgentResult(db, event, result);
  }
  await addUsageOnce(db, event.workspaceId!, `usage-openai:${event.entityId}`, {
    input: result.usage.inputTokens,
    output: result.usage.outputTokens,
    searches: result.usage.fileSearchCalls,
    cost: result.usage.costMicrosUsd,
  });
  await saveLead(
    db,
    event.workspaceId!,
    row,
    result.decision.qualificationStage,
    result.decision.capturedAnswers,
    result.decision.summary,
  );
  if (result.decision.action === "handoff") {
    await automaticHandoff(db, event.workspaceId!, row.conversation_id, result.decision.reasonCode, event.entityId);
  } else if (result.decision.action === "ignore") {
    await db.prepare("UPDATE messages SET status = 'ignored' WHERE id = ?1").bind(row.message_id).run();
  } else if (result.decision.replyText) {
    await sendMetaReply(db, env, event, row, result.decision.replyText);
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
  if (event.kind !== "meta.message.received" || attempts < 2) return;
  const row = await db.prepare(
    `SELECT conversation_id FROM messages WHERE workspace_id = ?1 AND meta_message_id = ?2 LIMIT 1`,
  ).bind(event.workspaceId, event.entityId).first<string>("conversation_id");
  if (row) await automaticHandoff(db, event.workspaceId!, row, "integration_failed", event.entityId);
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
      if (event.kind === "meta.message.received") await processMetaInbound(db, env, event);
      else if (event.kind === "meta.status.updated") await processMetaStatus(db, event, claim.storedKind);
      else if (event.provider === "asaas") await processAsaasEntitlement(db, env, event, claim.storedKind);
      await markWebhookProcessed(db, event);
      message.ack();
    } catch (error) {
      const code = error instanceof OpenAIError
        ? error.code
        : error instanceof IntegrationInputError
          ? error.code
          : error instanceof Error ? error.name : "unknown";
      if (error instanceof OpenAIError && event.kind === "meta.message.received" && claim.attempts >= 2) {
        await handoffFailedInbound(db, event, claim.attempts);
        await releaseAiReply(db, event.workspaceId!, event.entityId);
        await db.prepare(
          `UPDATE webhook_events SET status = 'processed', error_code = ?1,
           processed_at = unixepoch() * 1000, result_json = NULL, result_expires_at = NULL,
           updated_at = unixepoch() * 1000 WHERE provider = ?2 AND event_id = ?3`,
        ).bind(code.slice(0, 120), event.provider, event.eventKey).run();
        console.error(JSON.stringify({ event: "integration_openai_handoff", attempts: claim.attempts }));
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
       b.id AS bot_id, b.vector_store_id, wc.waba_id,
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
      if (row.waba_id) await unsubscribeMeta(env, row.waba_id);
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
    provider: "meta" | "asaas";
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

/** Scheduled retention, ambiguous-checkout reconciliation, and entitlement maintenance. */
export async function runScheduledMaintenance(env: Env): Promise<void> {
  const db = database(env);
  const now = Date.now();
  await reconcileUnknownCheckouts(db, env, now);
  await requeueStuckWebhooks(db, env, now);
  await cleanupExpiredExports(db, env, now);
  await db.batch([
    db.prepare(
      `UPDATE webhook_events SET result_json = NULL, result_expires_at = NULL, updated_at = ?1
       WHERE result_expires_at IS NOT NULL AND result_expires_at <= ?1`,
    ).bind(now),
    db.prepare(
      `UPDATE messages SET body = NULL, updated_at = ?1
       WHERE body IS NOT NULL AND content_expires_at IS NOT NULL AND content_expires_at <= ?1`,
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
