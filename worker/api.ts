import { AuthConfigurationError, getUmiSession, type UmiSession } from "./auth";
import { isSuperUser } from "./access";
import { AsaasApiError } from "./asaas";
import { IntegrationInputError, isRecord, readBoundedJson } from "./integration-events";
import { deleteWorkspaceMedia, prepareWorkspaceDeletion } from "./integration-router";
import { isWithinCustomerServiceWindow } from "./meta";
import {
  metaEnabled,
  WhatsAppTransportError,
  sendWhatsAppTextTransport,
  type WhatsAppProvider,
} from "./whatsapp";
import {
  OpenAIError,
  deleteKnowledgeFile,
  deleteKnowledgeStore,
  generateAgentDraft,
  listKnowledgeFiles,
  runAgentDecision,
  uploadKnowledgeFiles,
  type AgentCatalogItem,
  type AgentConfig,
  type AgentMessage,
  type OfferingType,
} from "./openai";
import { notifyWorkspace } from "./realtime";

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};
const MUTATING_METHODS = new Set(["DELETE", "PATCH", "POST", "PUT"]);
const MAX_JSON_BYTES = 32 * 1024;
const MAX_MULTIPART_BYTES = 13 * 1024 * 1024;
const MAX_PRODUCT_MULTIPART_BYTES = 6 * 1024 * 1024;
const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_PRODUCTS = 100;
const META_SEND_TIMEOUT_MS = 15_000;
const AGENT_DRAFT_RESERVATION_MS = 5 * 60_000;
const ALLOWED_UPLOAD_EXTENSIONS = new Set(["docx", "md", "pdf", "txt"]);

const PLAN_LIMITS = {
  trial: { aiReplies: 100, files: 10, bytes: 25 * 1024 * 1024 },
  essential: { aiReplies: 600, files: 10, bytes: 25 * 1024 * 1024 },
  pro: { aiReplies: 1_500, files: 50, bytes: 100 * 1024 * 1024 },
  scale: { aiReplies: 3_000, files: 100, bytes: 250 * 1024 * 1024 },
} as const;

type PlanCode = keyof typeof PLAN_LIMITS;
type Database = D1DatabaseSession;

type WorkspaceRow = {
  id: string;
  owner_id: string;
  name: string;
  status: string;
  plan_code: string;
  trial_starts_at: number | null;
  trial_ends_at: number | null;
  export_until: number | null;
  created_at: number;
  updated_at: number;
};

type BotRow = {
  id: string;
  workspace_id: string;
  name: string;
  company_name: string;
  business_description: string;
  offering_type: OfferingType | null;
  tone: string;
  instructions: string;
  qualification_questions_json: string;
  privacy_url: string | null;
  vector_store_id: string | null;
  status: string;
  onboarded_at: number | null;
  created_at: number;
  updated_at: number;
};

type KnowledgeRow = {
  id: string;
  openai_file_id: string;
  name: string;
  media_type: string;
  bytes: number;
  status: string;
  created_at: number;
  updated_at: number;
};

type ProductRow = {
  id: string;
  workspace_id: string;
  sku: string | null;
  name: string;
  description: string | null;
  price_cents: number;
  currency: string;
  options_json: string | null;
  available: number | boolean;
  image_key: string;
  image_media_type: string;
  created_at: number;
  updated_at: number;
};

type WorkspaceContext = {
  workspace: WorkspaceRow;
  bot: BotRow;
  isSuper: boolean;
};

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function json(value: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function empty(status = 204): Response {
  return new Response(null, { status, headers: { "cache-control": "no-store" } });
}

function fail(status: number, code: string, message: string, headers?: HeadersInit): Response {
  return json({ error: message, code }, status, headers);
}

function methodNotAllowed(...methods: string[]): Response {
  return fail(405, "METHOD_NOT_ALLOWED", "Método não permitido.", { allow: methods.join(", ") });
}

function database(env: Env): Database {
  if (!env.DB) throw new AuthConfigurationError("O binding D1 DB não está configurado.");
  return env.DB.withSession("first-primary");
}

function planLimits(planCode: string) {
  return PLAN_LIMITS[(planCode in PLAN_LIMITS ? planCode : "trial") as PlanCode];
}

function currentMonth(): string {
  // ponytail: calendar-month quota; move to billing-period buckets when renewals are live.
  return new Date().toISOString().slice(0, 7);
}

function parseQuestions(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string").slice(0, 3)
      : [];
  } catch {
    return [];
  }
}

function publicAgent(bot: BotRow) {
  return {
    id: bot.id,
    name: bot.name,
    companyName: bot.company_name,
    businessDescription: bot.business_description,
    offeringType: bot.offering_type,
    tone: bot.tone,
    instructions: bot.instructions,
    qualificationQuestions: parseQuestions(bot.qualification_questions_json),
    privacyUrl: bot.privacy_url,
    hasKnowledge: Boolean(bot.vector_store_id),
    status: bot.status,
    onboarded: Boolean(bot.onboarded_at),
    createdAt: bot.created_at,
    updatedAt: bot.updated_at,
  };
}

function agentConfig(bot: BotRow): AgentConfig {
  return {
    name: bot.name,
    companyName: bot.company_name,
    businessDescription: bot.business_description,
    tone: bot.tone,
    instructions: bot.instructions,
    qualificationQuestions: parseQuestions(bot.qualification_questions_json),
  };
}

function offeringType(value: unknown): OfferingType {
  if (value === "services" || value === "products" || value === "both") return value;
  throw new ApiError(400, "INVALID_AGENT", "Escolha uma opção válida para o que a empresa oferece.");
}

function publicWorkspace(workspace: WorkspaceRow) {
  return {
    id: workspace.id,
    name: workspace.name,
    status: workspace.status,
    planCode: workspace.plan_code,
    trialStartsAt: workspace.trial_starts_at,
    trialEndsAt: workspace.trial_ends_at,
    exportUntil: workspace.export_until,
    createdAt: workspace.created_at,
    updatedAt: workspace.updated_at,
  };
}

async function recordAudit(
  db: Database,
  workspaceId: string,
  actorUserId: string | null,
  kind: string,
  metadata: Record<string, string | number | boolean | null> = {},
  id = crypto.randomUUID(),
): Promise<void> {
  await db.prepare(
    `INSERT OR IGNORE INTO audit_events (id, workspace_id, actor_user_id, kind, metadata)
     VALUES (?1, ?2, ?3, ?4, ?5)`,
  ).bind(id, workspaceId, actorUserId, kind, JSON.stringify(metadata)).run();
}

function publicKnowledgeFile(row: KnowledgeRow) {
  return {
    id: row.id,
    fileId: row.openai_file_id,
    name: row.name,
    mediaType: row.media_type,
    bytes: row.bytes,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function productOptions(value: string | null): string[] {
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

function publicProduct(row: ProductRow) {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description,
    priceCents: row.price_cents,
    currency: row.currency,
    options: productOptions(row.options_json),
    available: Boolean(row.available),
    imageUrl: `/api/media/product/${encodeURIComponent(row.id)}`,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function agentCatalogProduct(row: ProductRow): AgentCatalogItem {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    description: row.description?.slice(0, 300) ?? null,
    priceCents: row.price_cents,
    currency: row.currency,
    options: productOptions(row.options_json),
    available: Boolean(row.available),
  };
}

function productTestLine(row: ProductRow): string {
  const price = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" })
    .format(row.price_cents / 100);
  const options = productOptions(row.options_json);
  return `${row.name} — ${price} — ${row.available ? "disponível" : "indisponível"}${
    options.length ? ` — opções: ${options.join(", ")}` : ""
  }`;
}

async function workspaceFor(
  db: Database,
  umiSession: UmiSession,
  provision: boolean,
): Promise<WorkspaceContext> {
  let provisionedWorkspace = false;
  let workspace = await db.prepare(
    "SELECT * FROM workspaces WHERE owner_id = ?1 LIMIT 1",
  ).bind(umiSession.userId).first<WorkspaceRow>();

  if (!workspace && provision) {
    provisionedWorkspace = true;
    const id = crypto.randomUUID();
    const name = umiSession.name.trim().slice(0, 120) || "Meu negócio";
    await db.prepare(
      "INSERT OR IGNORE INTO workspaces (id, owner_id, name) VALUES (?1, ?2, ?3)",
    ).bind(id, umiSession.userId, name).run();
    workspace = await db.prepare(
      "SELECT * FROM workspaces WHERE owner_id = ?1 LIMIT 1",
    ).bind(umiSession.userId).first<WorkspaceRow>();
  }
  if (!workspace) {
    throw new ApiError(409, "WORKSPACE_NOT_PROVISIONED", "Abra sua conta antes de continuar.");
  }

  let bot = await db.prepare(
    "SELECT * FROM bots WHERE workspace_id = ?1 LIMIT 1",
  ).bind(workspace.id).first<BotRow>();
  if (!bot && provision) {
    await db.prepare(
      "INSERT OR IGNORE INTO bots (id, workspace_id) VALUES (?1, ?2)",
    ).bind(crypto.randomUUID(), workspace.id).run();
    bot = await db.prepare(
      "SELECT * FROM bots WHERE workspace_id = ?1 LIMIT 1",
    ).bind(workspace.id).first<BotRow>();
  }
  if (!bot) throw new ApiError(409, "AGENT_NOT_PROVISIONED", "Crie seu agente antes de continuar.");
  if (provisionedWorkspace) {
    await recordAudit(
      db,
      workspace.id,
      umiSession.userId,
      "account.registered",
      {},
      `account:${workspace.id}`,
    );
  }
  return { workspace, bot, isSuper: umiSession.isSuper };
}

function assertWritable(context: WorkspaceContext): void {
  if (!context.isSuper && ["suspended", "canceled", "export_only"].includes(context.workspace.status)) {
    throw new ApiError(403, "WORKSPACE_READ_ONLY", "Esta conta está disponível apenas para consulta.");
  }
}

function assertSameOrigin(request: Request, env: Env): void {
  if (!MUTATING_METHODS.has(request.method)) return;
  const origin = request.headers.get("origin");
  let expected: string;
  try {
    expected = new URL(env.APP_BASE_URL?.trim() || request.url).origin;
  } catch {
    throw new AuthConfigurationError("APP_BASE_URL não está configurado.");
  }
  if (origin && origin !== expected) {
    throw new ApiError(403, "INVALID_ORIGIN", "Origem da solicitação inválida.");
  }
}

async function bodyRecord(request: Request): Promise<Record<string, unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Envie JSON nesta solicitação.");
  }
  const { value } = await readBoundedJson(request, MAX_JSON_BYTES);
  if (!isRecord(value)) throw new ApiError(400, "INVALID_JSON", "O corpo precisa ser um objeto JSON.");
  return value;
}

function boundedText(
  value: unknown,
  field: string,
  max: number,
  options: { empty?: boolean } = {},
): string {
  if (typeof value !== "string") throw new ApiError(400, "INVALID_AGENT", `${field} é inválido.`);
  const text = value.trim();
  if ((!text && !options.empty) || text.length > max) {
    throw new ApiError(400, "INVALID_AGENT", `${field} é inválido.`);
  }
  return text;
}

function optionalPrivacyUrl(value: unknown): string | null {
  if (value === null || value === "") return null;
  const text = boundedText(value, "URL de privacidade", 2_048);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ApiError(400, "INVALID_AGENT", "URL de privacidade inválida.");
  }
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if (url.username || url.password || (url.protocol !== "https:" && !local)) {
    throw new ApiError(400, "INVALID_AGENT", "A URL de privacidade precisa usar HTTPS.");
  }
  const normalized = url.toString();
  if (normalized.length > 2_048) {
    throw new ApiError(400, "INVALID_AGENT", "URL de privacidade inválida.");
  }
  return normalized;
}

function routePath(url: URL): string {
  return url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
}

function isPrivateRoute(path: string): boolean {
  return path === "/api/me"
    || path === "/api/agent"
    || path === "/api/agent/generate"
    || path === "/api/agent/knowledge"
    || path === "/api/agent/test"
    || path === "/api/catalog"
    || /^\/api\/catalog\/[^/]+$/.test(path)
    || /^\/api\/media\/(?:product|message)\/[^/]+$/.test(path)
    || path === "/api/conversations"
    || /^\/api\/conversations\/[^/]+\/(messages|read|handoff|resume|close)$/.test(path)
    || path === "/api/account/export"
    || path === "/api/account"
    || path === "/api/admin/overview";
}

async function meResponse(db: Database, umiSession: UmiSession): Promise<Response> {
  const { workspace, bot } = await workspaceFor(db, umiSession, true);
  const month = currentMonth();
  const [usage, connection] = await Promise.all([
    db.prepare(
      "SELECT ai_replies, test_replies, input_tokens, output_tokens, file_search_calls, meta_messages, cost_micros_usd FROM usage_monthly WHERE workspace_id = ?1 AND month = ?2",
    ).bind(workspace.id, month).first<Record<string, number>>(),
    db.prepare(
      "SELECT status, display_phone, connected_at FROM whatsapp_connections WHERE workspace_id = ?1 LIMIT 1",
    ).bind(workspace.id).first<{ status: string; display_phone: string; connected_at: number | null }>(),
  ]);
  const limits = planLimits(workspace.plan_code);
  return json({
    user: umiSession,
    access: { tier: umiSession.isSuper ? "super" : "customer", unlimited: umiSession.isSuper },
    workspace: publicWorkspace(workspace),
    agent: publicAgent(bot),
    whatsapp: connection ?? null,
    usage: {
      month,
      aiReplies: usage?.ai_replies ?? 0,
      testReplies: usage?.test_replies ?? 0,
      usedReplies: (usage?.ai_replies ?? 0) + (usage?.test_replies ?? 0),
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      fileSearchCalls: usage?.file_search_calls ?? 0,
      metaMessages: usage?.meta_messages ?? 0,
      costMicrosUsd: usage?.cost_micros_usd ?? 0,
      limits: umiSession.isSuper
        ? { aiReplies: null, files: null, bytes: null }
        : limits,
    },
  });
}

type AdminWorkspaceRow = {
  id: string;
  name: string;
  owner_name: string;
  owner_email: string;
  owner_email_verified: number | boolean;
  plan_code: string;
  status: string;
  whatsapp_status: string | null;
  ai_replies: number;
  test_replies: number;
  meta_messages: number;
  cost_micros_usd: number;
  created_at: number;
};

async function adminOverview(db: Database, env: Env): Promise<Response> {
  const month = currentMonth();
  const [totals, workspaceRows] = await Promise.all([
    db.prepare(
      `SELECT
        (SELECT count(*) FROM user) AS users,
        (SELECT count(*) FROM workspaces) AS workspaces,
        (SELECT count(*) FROM workspaces WHERE status = 'active') AS active_workspaces,
        (SELECT count(*) FROM whatsapp_connections WHERE status = 'connected') AS connected_whatsapps,
        (SELECT count(*) FROM whatsapp_connections WHERE status = 'connected' AND provider = 'baileys') AS connected_baileys,
        (SELECT coalesce(sum(ai_replies), 0) FROM usage_monthly WHERE month = ?1) AS ai_replies,
        (SELECT coalesce(sum(test_replies), 0) FROM usage_monthly WHERE month = ?1) AS test_replies,
        (SELECT coalesce(sum(meta_messages), 0) FROM usage_monthly WHERE month = ?1) AS meta_messages,
        (SELECT coalesce(sum(cost_micros_usd), 0) FROM usage_monthly WHERE month = ?1) AS cost_micros_usd`,
    ).bind(month).first<Record<string, number>>(),
    db.prepare(
      `SELECT w.id, w.name, u.name AS owner_name, u.email AS owner_email,
        u.email_verified AS owner_email_verified, w.plan_code, w.status,
        wc.status AS whatsapp_status,
        coalesce(um.ai_replies, 0) AS ai_replies,
        coalesce(um.test_replies, 0) AS test_replies,
        coalesce(um.meta_messages, 0) AS meta_messages,
        coalesce(um.cost_micros_usd, 0) AS cost_micros_usd,
        w.created_at
       FROM workspaces w
       JOIN user u ON u.id = w.owner_id
       LEFT JOIN whatsapp_connections wc ON wc.workspace_id = w.id
       LEFT JOIN usage_monthly um ON um.workspace_id = w.id AND um.month = ?1
       ORDER BY w.created_at DESC, w.id DESC LIMIT 100`,
    ).bind(month).all<AdminWorkspaceRow>(),
  ]);
  const aiReplies = totals?.ai_replies ?? 0;
  const testReplies = totals?.test_replies ?? 0;
  return json({
    month,
    totals: {
      users: totals?.users ?? 0,
      workspaces: totals?.workspaces ?? 0,
      activeWorkspaces: totals?.active_workspaces ?? 0,
      connectedWhatsapps: totals?.connected_whatsapps ?? 0,
      connectedBaileys: totals?.connected_baileys ?? 0,
      responses: aiReplies + testReplies,
      aiReplies,
      testReplies,
      metaMessages: totals?.meta_messages ?? 0,
      costMicrosUsd: totals?.cost_micros_usd ?? 0,
    },
    workspaces: workspaceRows.results.map((row) => ({
      id: row.id,
      name: row.name,
      ownerName: row.owner_name,
      ownerEmail: row.owner_email,
      isSuper: isSuperUser(row.owner_email, Boolean(row.owner_email_verified), env.SUPER_USER_EMAIL),
      planCode: row.plan_code,
      status: row.status,
      whatsappStatus: row.whatsapp_status,
      aiReplies: row.ai_replies,
      testReplies: row.test_replies,
      responses: row.ai_replies + row.test_replies,
      metaMessages: row.meta_messages,
      costMicrosUsd: row.cost_micros_usd,
      createdAt: row.created_at,
    })),
  });
}

async function patchAgent(
  request: Request,
  db: Database,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  const body = await bodyRecord(request);
  const allowed = new Set([
    "name",
    "companyName",
    "businessDescription",
    "offeringType",
    "tone",
    "instructions",
    "qualificationQuestions",
    "privacyUrl",
  ]);
  const keys = Object.keys(body);
  if (!keys.length || keys.some((key) => !allowed.has(key))) {
    throw new ApiError(400, "INVALID_AGENT", "Configuração do agente inválida.");
  }

  const questions = body.qualificationQuestions === undefined
    ? parseQuestions(context.bot.qualification_questions_json)
    : (() => {
        if (!Array.isArray(body.qualificationQuestions) || body.qualificationQuestions.length > 3) {
          throw new ApiError(400, "INVALID_AGENT", "Use no máximo três perguntas de qualificação.");
        }
        return body.qualificationQuestions.map((question) =>
          boundedText(question, "Pergunta de qualificação", 240),
        );
      })();
  const values = {
    name: body.name === undefined ? context.bot.name : boundedText(body.name, "Nome do agente", 80),
    companyName: body.companyName === undefined
      ? context.bot.company_name
      : boundedText(body.companyName, "Nome da empresa", 120),
    businessDescription: body.businessDescription === undefined
      ? context.bot.business_description
      : boundedText(body.businessDescription, "Descrição do negócio", 2_000, { empty: true }),
    offeringType: body.offeringType === undefined
      ? context.bot.offering_type
      : offeringType(body.offeringType),
    tone: body.tone === undefined ? context.bot.tone : boundedText(body.tone, "Tom", 80),
    instructions: body.instructions === undefined
      ? context.bot.instructions
      : boundedText(body.instructions, "Instruções", 3_000, { empty: true }),
    privacyUrl: body.privacyUrl === undefined ? context.bot.privacy_url : optionalPrivacyUrl(body.privacyUrl),
  };
  await db.prepare(
    `UPDATE bots SET name = ?1, company_name = ?2, business_description = ?3, offering_type = ?4,
      tone = ?5, instructions = ?6, qualification_questions_json = ?7, privacy_url = ?8,
      updated_at = max(unixepoch() * 1000, updated_at + 1) WHERE id = ?9 AND workspace_id = ?10`,
  ).bind(
    values.name,
    values.companyName,
    values.businessDescription,
    values.offeringType,
    values.tone,
    values.instructions,
    JSON.stringify(questions),
    values.privacyUrl,
    context.bot.id,
    context.workspace.id,
  ).run();
  const bot = await db.prepare(
    "SELECT * FROM bots WHERE id = ?1 AND workspace_id = ?2",
  ).bind(context.bot.id, context.workspace.id).first<BotRow>();
  if (!bot) throw new ApiError(404, "AGENT_NOT_FOUND", "Agente não encontrado.");
  return json({ agent: publicAgent(bot) });
}

async function generateAgent(
  request: Request,
  db: Database,
  env: Env,
  umiSession: UmiSession,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  if (context.bot.onboarded_at) {
    throw new ApiError(409, "AGENT_ALREADY_TESTED", "Seu agente já foi testado. Faça os próximos ajustes na tela de configuração.");
  }
  const body = await bodyRecord(request);
  const keys = Object.keys(body);
  if (
    keys.length !== 3
    || keys.some((key) => !["companyName", "offeringType", "briefing"].includes(key))
  ) {
    throw new ApiError(400, "INVALID_AGENT", "Revise os dados enviados para criar a primeira versão.");
  }
  const companyName = boundedText(body.companyName, "Nome da empresa", 120);
  const type = offeringType(body.offeringType);
  const briefing = boundedText(body.briefing, "Descrição do negócio", 6_000);
  const rateLimit = await env.AGENT_RATE_LIMITER.limit({
    key: `agent-generate:${context.workspace.id}`,
  });
  if (!rateLimit.success) {
    throw new ApiError(429, "RATE_LIMITED", "Aguarde um pouco antes de gerar outro rascunho.");
  }
  const reservationId = crypto.randomUUID();
  const reservation = await db.prepare(
    `INSERT INTO audit_events (id, workspace_id, actor_user_id, kind, metadata)
     SELECT ?1, ?2, ?3, 'agent.generate.reserved', ?4
     WHERE EXISTS (
       SELECT 1 FROM bots WHERE id = ?5 AND workspace_id = ?2 AND onboarded_at IS NULL
       ) AND (
        SELECT count(*) FROM audit_events
        WHERE workspace_id = ?2
          AND (kind = 'agent.generate.completed'
            OR (kind = 'agent.generate.reserved' AND created_at >= ?6))
       ) < 3`,
  ).bind(
    reservationId,
    context.workspace.id,
    umiSession.userId,
    JSON.stringify({ status: "reserved" }),
    context.bot.id,
    Date.now() - AGENT_DRAFT_RESERVATION_MS,
  ).run();
  if (reservation.meta.changes !== 1) {
    const current = await db.prepare(
      "SELECT onboarded_at FROM bots WHERE id = ?1 AND workspace_id = ?2",
    ).bind(context.bot.id, context.workspace.id).first<{ onboarded_at: number | null }>();
    if (!current) throw new ApiError(404, "AGENT_NOT_FOUND", "Agente não encontrado.");
    if (current.onboarded_at) {
      throw new ApiError(409, "AGENT_ALREADY_TESTED", "Seu agente já foi testado. Faça os próximos ajustes na tela de configuração.");
    }
    throw new ApiError(
      429,
      "AGENT_GENERATION_LIMIT",
      "Você já criou três versões. Faça um teste do agente para continuar.",
    );
  }

  try {
    const generated = await generateAgentDraft(
      env,
      { companyName, offeringType: type, briefing },
      `agent-draft:${context.workspace.id}:${umiSession.userId}`,
    );
    const month = currentMonth();
    const results = await db.batch([
      db.prepare(
        "INSERT OR IGNORE INTO usage_monthly (workspace_id, month) VALUES (?1, ?2)",
      ).bind(context.workspace.id, month),
      db.prepare(
        `UPDATE bots SET name = ?1, company_name = ?2, business_description = ?3,
         offering_type = ?4, tone = ?5, instructions = ?6,
         qualification_questions_json = ?7, status = 'draft',
         updated_at = max(unixepoch() * 1000, updated_at + 1)
         WHERE id = ?8 AND workspace_id = ?9 AND onboarded_at IS NULL`,
      ).bind(
        generated.draft.name,
        companyName,
        generated.draft.businessDescription,
        type,
        generated.draft.tone,
        generated.draft.instructions,
        JSON.stringify(generated.draft.qualificationQuestions),
        context.bot.id,
        context.workspace.id,
      ),
      db.prepare(
        `UPDATE usage_monthly SET input_tokens = input_tokens + ?1,
         output_tokens = output_tokens + ?2, cost_micros_usd = cost_micros_usd + ?3,
         updated_at = unixepoch() * 1000 WHERE workspace_id = ?4 AND month = ?5
         AND EXISTS (
           SELECT 1 FROM bots WHERE id = ?6 AND workspace_id = ?4 AND onboarded_at IS NULL
         )`,
      ).bind(
        generated.usage.inputTokens,
        generated.usage.outputTokens,
        generated.usage.costMicrosUsd,
        context.workspace.id,
        month,
        context.bot.id,
      ),
      db.prepare(
        `UPDATE audit_events SET kind = 'agent.generate.completed', metadata = ?1
         WHERE id = ?2 AND workspace_id = ?3 AND kind = 'agent.generate.reserved'
         AND EXISTS (
           SELECT 1 FROM bots WHERE id = ?4 AND workspace_id = ?3 AND onboarded_at IS NULL
         )`,
      ).bind(
        JSON.stringify({ status: "completed" }),
        reservationId,
        context.workspace.id,
        context.bot.id,
      ),
    ]);
    if (results[1]?.meta.changes !== 1 || results[3]?.meta.changes !== 1) {
      throw new ApiError(409, "AGENT_ALREADY_TESTED", "Seu agente já foi testado. Faça os próximos ajustes na tela de configuração.");
    }
    const bot = await db.prepare(
      "SELECT * FROM bots WHERE id = ?1 AND workspace_id = ?2",
    ).bind(context.bot.id, context.workspace.id).first<BotRow>();
    if (!bot) throw new ApiError(404, "AGENT_NOT_FOUND", "Agente não encontrado.");
    return json({ agent: publicAgent(bot) });
  } catch (error) {
    await db.prepare(
      `DELETE FROM audit_events
       WHERE id = ?1 AND workspace_id = ?2 AND kind = 'agent.generate.reserved'`,
    ).bind(reservationId, context.workspace.id).run();
    throw error;
  }
}

async function knowledgeRows(db: Database, workspaceId: string, botId: string): Promise<KnowledgeRow[]> {
  return (await db.prepare(
    `SELECT id, openai_file_id, name, media_type, bytes, status, created_at, updated_at
     FROM knowledge_files WHERE workspace_id = ?1 AND bot_id = ?2 ORDER BY created_at ASC`,
  ).bind(workspaceId, botId).all<KnowledgeRow>()).results;
}

function knowledgeStatus(status: string): "pending" | "ready" | "failed" {
  if (status === "completed") return "ready";
  if (status === "failed" || status === "cancelled") return "failed";
  return "pending";
}

async function getKnowledge(db: Database, env: Env, context: WorkspaceContext): Promise<Response> {
  if (context.bot.vector_store_id) {
    const providerFiles = await listKnowledgeFiles(env, context.bot.vector_store_id);
    if (providerFiles.length) {
      await db.batch(providerFiles.map((file) => db.prepare(
        `UPDATE knowledge_files SET status = ?1, updated_at = unixepoch() * 1000
         WHERE workspace_id = ?2 AND bot_id = ?3 AND openai_file_id = ?4`,
      ).bind(
        knowledgeStatus(file.status),
        context.workspace.id,
        context.bot.id,
        file.fileId,
      )));
    }
  }
  const files = await knowledgeRows(db, context.workspace.id, context.bot.id);
  return json({ files: files.map(publicKnowledgeFile) });
}

function safeUploadName(file: File): string {
  const name = file.name.replace(/[\\/\u0000-\u001f]/g, "-").slice(0, 160) || "documento.txt";
  const extension = name.toLowerCase().split(".").pop() ?? "";
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
    throw new ApiError(400, "INVALID_FILE", `${name} não é compatível.`);
  }
  return name;
}

async function releaseReservations(
  db: Database,
  workspaceId: string,
  reservationIds: string[],
): Promise<void> {
  if (!reservationIds.length) return;
  await db.batch(reservationIds.map((id) => db.prepare(
    "DELETE FROM knowledge_files WHERE id = ?1 AND workspace_id = ?2",
  ).bind(id, workspaceId)));
}

async function cleanupUploaded(
  env: Env,
  vectorStoreId: string,
  fileIds: string[],
  deleteStore: boolean,
): Promise<void> {
  const removed = await Promise.allSettled(fileIds.map((fileId) =>
    deleteKnowledgeFile(env, vectorStoreId, fileId),
  ));
  let failures = removed.filter((result) => result.status === "rejected").length;
  if (deleteStore) {
    try {
      await deleteKnowledgeStore(env, vectorStoreId);
    } catch {
      failures += 1;
    }
  }
  if (failures) console.error(JSON.stringify({ event: "knowledge_cleanup_failed", failures }));
}

async function uploadKnowledge(
  request: Request,
  db: Database,
  env: Env,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Envie os arquivos como formulário multipart.");
  }
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isFinite(contentLength) || contentLength <= 0) {
    throw new ApiError(411, "CONTENT_LENGTH_REQUIRED", "Informe o tamanho do upload antes de enviar.");
  }
  if (contentLength > MAX_MULTIPART_BYTES) {
    throw new ApiError(413, "UPLOAD_TOO_LARGE", "O conjunto de arquivos excede 12 MB.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "INVALID_FILES", "Não foi possível ler os arquivos enviados.");
  }
  const files = form.getAll("files").filter((item): item is File => item instanceof File);
  if (!files.length || files.length > 5) {
    throw new ApiError(400, "INVALID_FILES", "Envie de um a cinco arquivos por vez.");
  }
  const names = files.map(safeUploadName);
  const batchBytes = files.reduce((total, file) => total + file.size, 0);
  const limits = planLimits(context.workspace.plan_code);
  const aggregate = await db.prepare(
    `SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes,
      coalesce(sum(CASE WHEN openai_file_id LIKE 'pending:%' THEN 1 ELSE 0 END), 0) AS pending
     FROM knowledge_files WHERE workspace_id = ?1 AND bot_id = ?2`,
  ).bind(context.workspace.id, context.bot.id).first<{ count: number; bytes: number; pending: number }>();
  if ((aggregate?.pending ?? 0) > 0) {
    throw new ApiError(409, "UPLOAD_IN_PROGRESS", "Aguarde o envio atual terminar.");
  }
  if (!context.isSuper
    && ((aggregate?.count ?? 0) + files.length > limits.files
      || (aggregate?.bytes ?? 0) + batchBytes > limits.bytes)) {
    throw new ApiError(422, "KNOWLEDGE_QUOTA", "O limite de conhecimento do plano foi atingido.");
  }

  const reservationBatch = crypto.randomUUID();
  const reservationIds: string[] = files.map(() => crypto.randomUUID());
  const otherBatchLock = `pending:${reservationBatch}:%`;
  const reserved = await db.batch(files.map((file, index) => db.prepare(context.isSuper
    ? `INSERT INTO knowledge_files
      (id, workspace_id, bot_id, openai_file_id, name, media_type, bytes, status)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending'
     WHERE NOT EXISTS (
       SELECT 1 FROM knowledge_files WHERE workspace_id = ?2 AND bot_id = ?3
       AND openai_file_id LIKE 'pending:%' AND openai_file_id NOT LIKE ?8
     )`
    : `INSERT INTO knowledge_files
      (id, workspace_id, bot_id, openai_file_id, name, media_type, bytes, status)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending'
     WHERE (SELECT count(*) FROM knowledge_files WHERE workspace_id = ?2 AND bot_id = ?3) < ?8
       AND (SELECT coalesce(sum(bytes), 0) FROM knowledge_files WHERE workspace_id = ?2 AND bot_id = ?3) + ?7 <= ?9
       AND NOT EXISTS (
         SELECT 1 FROM knowledge_files WHERE workspace_id = ?2 AND bot_id = ?3
         AND openai_file_id LIKE 'pending:%' AND openai_file_id NOT LIKE ?10
       )`).bind(
    reservationIds[index],
    context.workspace.id,
    context.bot.id,
    `pending:${reservationBatch}:${index}`,
    names[index],
    file.type.slice(0, 120) || "application/octet-stream",
    file.size,
    ...(context.isSuper ? [otherBatchLock] : [limits.files, limits.bytes, otherBatchLock]),
  )));
  if (reserved.some((result) => result.meta.changes !== 1)) {
    await releaseReservations(db, context.workspace.id, reservationIds);
    throw new ApiError(409, "KNOWLEDGE_QUOTA", "Outro envio ocupou o limite disponível.");
  }

  const stillWritable = context.isSuper || await db.prepare(
    `SELECT 1 AS writable FROM workspaces WHERE id = ?1
       AND status NOT IN ('suspended', 'canceled', 'export_only') LIMIT 1`,
  ).bind(context.workspace.id).first<number>("writable");
  if (!stillWritable) {
    await releaseReservations(db, context.workspace.id, reservationIds);
    throw new ApiError(409, "WORKSPACE_READ_ONLY", "A conta entrou em modo somente leitura.");
  }

  let uploaded: Awaited<ReturnType<typeof uploadKnowledgeFiles>>;
  try {
    uploaded = await uploadKnowledgeFiles(env, {
      agentName: context.bot.name,
      files,
      vectorStoreId: context.bot.vector_store_id,
    });
  } catch (error) {
    await releaseReservations(db, context.workspace.id, reservationIds);
    throw error;
  }
  if (uploaded.files.length !== files.length) {
    await releaseReservations(db, context.workspace.id, reservationIds);
    await cleanupUploaded(
      env,
      uploaded.vectorStoreId,
      uploaded.files.map((file) => file.fileId),
      !context.bot.vector_store_id,
    );
    throw new ApiError(502, "OPENAI_ERROR", "A base não confirmou todos os arquivos.");
  }

  const updates = uploaded.files.map((file, index) => db.prepare(
    `UPDATE knowledge_files SET openai_file_id = ?1, name = ?2, media_type = ?3, bytes = ?4,
      status = ?5, updated_at = unixepoch() * 1000
     WHERE id = ?6 AND workspace_id = ?7 AND openai_file_id = ?8`,
  ).bind(
    file.fileId,
    file.name.slice(0, 160),
    file.mediaType.slice(0, 120),
    file.bytes,
    knowledgeStatus(file.status),
    reservationIds[index],
    context.workspace.id,
    `pending:${reservationBatch}:${index}`,
  ));
  if (!context.bot.vector_store_id) {
    updates.push(db.prepare(
      `UPDATE bots SET vector_store_id = ?1,
       updated_at = max(unixepoch() * 1000, updated_at + 1)
       WHERE id = ?2 AND workspace_id = ?3 AND vector_store_id IS NULL`,
    ).bind(uploaded.vectorStoreId, context.bot.id, context.workspace.id));
  }
  const saved = await db.batch(updates);
  if (saved.some((result) => result.meta.changes !== 1)) {
    await releaseReservations(db, context.workspace.id, reservationIds);
    await cleanupUploaded(
      env,
      uploaded.vectorStoreId,
      uploaded.files.map((file) => file.fileId),
      !context.bot.vector_store_id,
    );
    throw new ApiError(500, "KNOWLEDGE_SAVE_FAILED", "Não foi possível salvar a base de conhecimento.");
  }
  const rows = await knowledgeRows(db, context.workspace.id, context.bot.id);
  const created = new Set(reservationIds);
  return json({ files: rows.filter((row) => created.has(row.id)).map(publicKnowledgeFile) }, 201);
}

async function removeKnowledge(
  request: Request,
  db: Database,
  env: Env,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  const body = await bodyRecord(request);
  const fileId = typeof body.fileId === "string" ? body.fileId.trim() : "";
  if (!fileId || fileId.length > 200) {
    throw new ApiError(400, "INVALID_FILE", "Arquivo de conhecimento inválido.");
  }
  const file = await db.prepare(
    `SELECT id, openai_file_id, name, media_type, bytes, status, created_at, updated_at
     FROM knowledge_files WHERE workspace_id = ?1 AND bot_id = ?2
     AND (id = ?3 OR openai_file_id = ?3) LIMIT 1`,
  ).bind(context.workspace.id, context.bot.id, fileId).first<KnowledgeRow>();
  if (!file) throw new ApiError(404, "FILE_NOT_FOUND", "Arquivo não encontrado.");
  if (!context.bot.vector_store_id || file.openai_file_id.startsWith("pending:")) {
    throw new ApiError(409, "FILE_NOT_READY", "O arquivo ainda não está pronto para exclusão.");
  }
  await deleteKnowledgeFile(env, context.bot.vector_store_id, file.openai_file_id);
  await db.prepare(
    "DELETE FROM knowledge_files WHERE id = ?1 AND workspace_id = ?2",
  ).bind(file.id, context.workspace.id).run();
  return empty();
}

function productId(path: string): string | null {
  const match = path.match(/^\/api\/catalog\/([^/]+)$/);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[1]);
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function productIdempotencyKey(request: Request): string {
  const value = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(value)) {
    throw new ApiError(400, "IDEMPOTENCY_KEY_REQUIRED", "Envie uma chave de idempotência válida.");
  }
  return value;
}

async function idempotentProductId(workspaceId: string, key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${workspaceId}\u0000${key}`),
  ));
  return `product-${Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function mediaId(path: string): { kind: "product" | "message"; id: string } | null {
  const match = path.match(/^\/api\/media\/(product|message)\/([^/]+)$/);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[2]);
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id)) return null;
    return { kind: match[1] as "product" | "message", id };
  } catch {
    return null;
  }
}

function productImage(file: File): Promise<{ bytes: Uint8Array; mediaType: string; extension: string }> {
  if (file.size < 8 || file.size > MAX_PRODUCT_IMAGE_BYTES) {
    throw new ApiError(413, "PRODUCT_IMAGE_TOO_LARGE", "A foto precisa ter no máximo 5 MB.");
  }
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e
      && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a
      && bytes[6] === 0x1a && bytes[7] === 0x0a;
    if (!jpeg && !png) {
      throw new ApiError(400, "INVALID_PRODUCT_IMAGE", "Envie uma foto JPEG ou PNG válida.");
    }
    return jpeg
      ? { bytes, mediaType: "image/jpeg", extension: "jpg" }
      : { bytes, mediaType: "image/png", extension: "png" };
  });
}

type ProductInput = {
  name: string;
  sku: string | null;
  description: string | null;
  priceCents: number;
  options: string[];
  available: boolean;
  photo: File | null;
};

async function productForm(request: Request, current?: ProductRow): Promise<ProductInput> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("multipart/form-data")) {
    throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Envie o produto como formulário multipart.");
  }
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (!Number.isFinite(contentLength) || contentLength <= 0) {
    throw new ApiError(411, "CONTENT_LENGTH_REQUIRED", "Informe o tamanho do cadastro antes de enviar.");
  }
  if (contentLength > MAX_PRODUCT_MULTIPART_BYTES) {
    throw new ApiError(413, "PRODUCT_TOO_LARGE", "O cadastro com a foto excede 6 MB.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "INVALID_PRODUCT", "Não foi possível ler o cadastro do produto.");
  }
  const value = (key: string): FormDataEntryValue | null => form.has(key) ? form.get(key) : null;
  const text = (key: string, fallback: string | null): string | null => {
    const entry = value(key);
    if (entry === null) return fallback;
    if (typeof entry !== "string") throw new ApiError(400, "INVALID_PRODUCT", `${key} é inválido.`);
    return entry.trim();
  };
  const name = text("name", current?.name ?? null);
  if (!name || name.length > 120) {
    throw new ApiError(400, "INVALID_PRODUCT", "O nome do produto é obrigatório e deve ter até 120 caracteres.");
  }
  const skuValue = text("sku", current?.sku ?? null);
  if (skuValue !== null && skuValue.length > 80) {
    throw new ApiError(400, "INVALID_PRODUCT", "O SKU deve ter até 80 caracteres.");
  }
  const descriptionValue = text("description", current?.description ?? null);
  if (descriptionValue !== null && descriptionValue.length > 1_000) {
    throw new ApiError(400, "INVALID_PRODUCT", "A descrição deve ter até 1.000 caracteres.");
  }
  const rawPrice = text("priceCents", current ? String(current.price_cents) : null);
  if (!rawPrice || !/^\d{1,9}$/.test(rawPrice)) {
    throw new ApiError(400, "INVALID_PRODUCT", "Informe o preço em centavos.");
  }
  const priceCents = Number(rawPrice);
  if (!Number.isSafeInteger(priceCents) || priceCents > 99_999_999) {
    throw new ApiError(400, "INVALID_PRODUCT", "O preço informado é inválido.");
  }
  const rawOptions = text("options", current?.options_json ?? "[]") ?? "[]";
  let options: unknown;
  try {
    options = JSON.parse(rawOptions) as unknown;
  } catch {
    throw new ApiError(400, "INVALID_PRODUCT", "As opções do produto são inválidas.");
  }
  if (!Array.isArray(options) || options.length > 20
    || options.some((item) => typeof item !== "string" || !item.trim() || item.trim().length > 80)) {
    throw new ApiError(400, "INVALID_PRODUCT", "Use no máximo 20 opções de até 80 caracteres.");
  }
  const normalizedOptions = options.map((item) => (item as string).trim());
  const rawAvailable = text("available", current ? String(Boolean(current.available)) : "true");
  if (rawAvailable !== "true" && rawAvailable !== "false") {
    throw new ApiError(400, "INVALID_PRODUCT", "A disponibilidade é inválida.");
  }
  const photoEntries = form.getAll("photo");
  if (photoEntries.length > 1 || photoEntries.some((item) => !(item instanceof File))) {
    throw new ApiError(400, "INVALID_PRODUCT_IMAGE", "Envie somente uma foto por produto.");
  }
  const photo = photoEntries[0] instanceof File && photoEntries[0].size > 0 ? photoEntries[0] : null;
  if (!current && !photo) throw new ApiError(400, "PRODUCT_IMAGE_REQUIRED", "Adicione uma foto do produto.");
  return {
    name,
    sku: skuValue || null,
    description: descriptionValue || null,
    priceCents,
    options: normalizedOptions,
    available: rawAvailable === "true",
    photo,
  };
}

async function catalogRows(db: Database, workspaceId: string): Promise<ProductRow[]> {
  return (await db.prepare(
    `SELECT id, workspace_id, sku, name, description, price_cents, currency,
       options_json, available, image_key, image_media_type, created_at, updated_at
     FROM products WHERE workspace_id = ?1 ORDER BY available DESC, name COLLATE NOCASE, id`,
  ).bind(workspaceId).all<ProductRow>()).results;
}

async function listCatalog(db: Database, workspaceId: string): Promise<Response> {
  const products = await catalogRows(db, workspaceId);
  return json({ products: products.map(publicProduct), limit: MAX_PRODUCTS });
}

function mediaBucket(env: Env): R2Bucket {
  if (!env.MEDIA) throw new AuthConfigurationError("O binding R2 MEDIA não está configurado.");
  return env.MEDIA;
}

function duplicateProductSku(error: unknown): boolean {
  return error instanceof Error
    && /(?:products_workspace_sku_unique|products\.workspace_id,\s*products\.sku|unique constraint)/iu.test(error.message);
}

async function completeMediaCleanup(
  db: Database,
  bucket: R2Bucket,
  workspaceId: string,
  cleanupId: string,
  key: string,
): Promise<void> {
  try {
    const referenced = await db.prepare(
      "SELECT 1 AS found FROM products WHERE workspace_id = ?1 AND image_key = ?2 LIMIT 1",
    ).bind(workspaceId, key).first<number>("found");
    if (!referenced) await bucket.delete(key);
    await db.prepare(
      "DELETE FROM audit_events WHERE id = ?1 AND workspace_id = ?2 AND kind = 'media.cleanup.pending'",
    ).bind(cleanupId, workspaceId).run();
  } catch {
    console.error(JSON.stringify({ event: "product_image_cleanup_deferred" }));
  }
}

async function deferMediaCleanup(
  db: Database,
  bucket: R2Bucket,
  workspaceId: string,
  key: string,
): Promise<void> {
  const cleanupId = `media-cleanup:${crypto.randomUUID()}`;
  try {
    await db.prepare(
      `INSERT INTO audit_events (id, workspace_id, kind, metadata)
       VALUES (?1, ?2, 'media.cleanup.pending', ?3)`,
    ).bind(cleanupId, workspaceId, JSON.stringify({ key })).run();
    await completeMediaCleanup(db, bucket, workspaceId, cleanupId, key);
  } catch {
    // Preserve the object when D1 cannot confirm that no product references it.
    console.error(JSON.stringify({ event: "product_image_cleanup_deferred" }));
  }
}

async function createProduct(
  request: Request,
  db: Database,
  env: Env,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  const idempotencyKey = productIdempotencyKey(request);
  const id = await idempotentProductId(context.workspace.id, idempotencyKey);
  const replay = await db.prepare(
    `SELECT id, workspace_id, sku, name, description, price_cents, currency,
       options_json, available, image_key, image_media_type, created_at, updated_at
     FROM products WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
  ).bind(id, context.workspace.id).first<ProductRow>();
  if (replay) {
    await recordAudit(
      db, context.workspace.id, null, "catalog.product.created", { productId: id }, `catalog-product-created:${id}`,
    );
    return json({ product: publicProduct(replay) }, 200, { "idempotent-replay": "true" });
  }
  const input = await productForm(request);
  const image = await productImage(input.photo!);
  const imageKey = `workspace/${context.workspace.id}/products/${id}/${crypto.randomUUID()}.${image.extension}`;
  const bucket = mediaBucket(env);
  await bucket.put(imageKey, image.bytes, { httpMetadata: { contentType: image.mediaType } });
  let inserted = false;
  try {
    const result = await db.prepare(
      `INSERT INTO products
         (id, workspace_id, sku, name, description, price_cents, currency,
          options_json, available, image_key, image_media_type)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, 'BRL', ?7, ?8, ?9, ?10
       WHERE (SELECT count(*) FROM products WHERE workspace_id = ?2) < ?11`,
    ).bind(
      id, context.workspace.id, input.sku, input.name, input.description,
      input.priceCents, JSON.stringify(input.options), input.available ? 1 : 0,
      imageKey, image.mediaType, MAX_PRODUCTS,
    ).run();
    inserted = result.meta.changes === 1;
  } catch (error) {
    const racedReplay = await db.prepare(
      `SELECT id, workspace_id, sku, name, description, price_cents, currency,
         options_json, available, image_key, image_media_type, created_at, updated_at
       FROM products WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
    ).bind(id, context.workspace.id).first<ProductRow>();
    if (racedReplay) {
      await recordAudit(
        db, context.workspace.id, null, "catalog.product.created", { productId: id }, `catalog-product-created:${id}`,
      );
      return json({ product: publicProduct(racedReplay) }, 200, { "idempotent-replay": "true" });
    }
    if (duplicateProductSku(error)) {
      throw new ApiError(409, "PRODUCT_SKU_EXISTS", "Já existe um produto com este SKU.");
    }
    throw error;
  } finally {
    if (!inserted) await deferMediaCleanup(db, bucket, context.workspace.id, imageKey);
  }
  if (!inserted) {
    const racedReplay = await db.prepare(
      `SELECT id, workspace_id, sku, name, description, price_cents, currency,
         options_json, available, image_key, image_media_type, created_at, updated_at
       FROM products WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
    ).bind(id, context.workspace.id).first<ProductRow>();
    if (racedReplay) {
      await recordAudit(
        db, context.workspace.id, null, "catalog.product.created", { productId: id }, `catalog-product-created:${id}`,
      );
      return json({ product: publicProduct(racedReplay) }, 200, { "idempotent-replay": "true" });
    }
    throw new ApiError(422, "CATALOG_LIMIT", "O catálogo atingiu o limite de 100 produtos.");
  }
  await recordAudit(
    db, context.workspace.id, null, "catalog.product.created", { productId: id }, `catalog-product-created:${id}`,
  );
  const product = await db.prepare(
    `SELECT id, workspace_id, sku, name, description, price_cents, currency,
       options_json, available, image_key, image_media_type, created_at, updated_at
     FROM products WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, context.workspace.id).first<ProductRow>();
  if (!product) throw new ApiError(500, "PRODUCT_SAVE_FAILED", "Não foi possível confirmar o produto.");
  return json({ product: publicProduct(product) }, 201);
}

async function updateProduct(
  request: Request,
  db: Database,
  env: Env,
  context: WorkspaceContext,
  id: string,
): Promise<Response> {
  assertWritable(context);
  const current = await db.prepare(
    `SELECT id, workspace_id, sku, name, description, price_cents, currency,
       options_json, available, image_key, image_media_type, created_at, updated_at
     FROM products WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, context.workspace.id).first<ProductRow>();
  if (!current) throw new ApiError(404, "PRODUCT_NOT_FOUND", "Produto não encontrado.");
  const input = await productForm(request, current);
  let imageKey = current.image_key;
  let imageMediaType = current.image_media_type;
  let replacementKey: string | null = null;
  const bucket = input.photo ? mediaBucket(env) : null;
  if (input.photo && bucket) {
    const image = await productImage(input.photo);
    replacementKey = `workspace/${context.workspace.id}/products/${id}/${crypto.randomUUID()}.${image.extension}`;
    await bucket.put(replacementKey, image.bytes, { httpMetadata: { contentType: image.mediaType } });
    imageKey = replacementKey;
    imageMediaType = image.mediaType;
  }
  let updated: D1Result<unknown>;
  let cleanupId: string | null = null;
  const updatedAt = Math.max(Date.now(), current.updated_at + 1);
  try {
    const update = db.prepare(
      `UPDATE products SET sku = ?1, name = ?2, description = ?3, price_cents = ?4,
         options_json = ?5, available = ?6, image_key = ?7, image_media_type = ?8,
         updated_at = ?9
       WHERE id = ?10 AND workspace_id = ?11 AND updated_at = ?12`,
    ).bind(
      input.sku, input.name, input.description, input.priceCents, JSON.stringify(input.options),
      input.available ? 1 : 0, imageKey, imageMediaType, updatedAt,
      id, context.workspace.id, current.updated_at,
    );
    if (replacementKey && bucket) {
      cleanupId = `media-cleanup:${crypto.randomUUID()}`;
      const results = await db.batch([
        db.prepare(
          `INSERT INTO audit_events (id, workspace_id, kind, metadata)
           SELECT ?1, ?2, 'media.cleanup.pending', ?3 FROM products
           WHERE id = ?4 AND workspace_id = ?2 AND updated_at = ?5`,
        ).bind(
          cleanupId,
          context.workspace.id,
          JSON.stringify({ key: current.image_key }),
          id,
          current.updated_at,
        ),
        update,
      ]);
      updated = results[1];
    } else {
      updated = await update.run();
    }
  } catch (error) {
    if (replacementKey && bucket) {
      await deferMediaCleanup(db, bucket, context.workspace.id, replacementKey);
    }
    if (duplicateProductSku(error)) {
      throw new ApiError(409, "PRODUCT_SKU_EXISTS", "Já existe um produto com este SKU.");
    }
    throw error;
  }
  if (updated.meta.changes !== 1) {
    if (replacementKey && bucket) {
      await deferMediaCleanup(db, bucket, context.workspace.id, replacementKey);
    }
    throw new ApiError(409, "PRODUCT_NOT_UPDATED", "O produto mudou durante a solicitação.");
  }
  if (replacementKey && bucket && cleanupId) {
    await completeMediaCleanup(db, bucket, context.workspace.id, cleanupId, current.image_key);
  }
  await recordAudit(db, context.workspace.id, null, "catalog.product.updated", { productId: id });
  const product = await db.prepare(
    `SELECT id, workspace_id, sku, name, description, price_cents, currency,
       options_json, available, image_key, image_media_type, created_at, updated_at
     FROM products WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, context.workspace.id).first<ProductRow>();
  if (!product) throw new ApiError(404, "PRODUCT_NOT_FOUND", "Produto não encontrado.");
  return json({ product: publicProduct(product) });
}

async function removeProduct(
  db: Database,
  env: Env,
  context: WorkspaceContext,
  id: string,
): Promise<Response> {
  assertWritable(context);
  const current = await db.prepare(
    "SELECT image_key, updated_at FROM products WHERE id = ?1 AND workspace_id = ?2",
  ).bind(id, context.workspace.id).first<{ image_key: string; updated_at: number }>();
  if (!current) throw new ApiError(404, "PRODUCT_NOT_FOUND", "Produto não encontrado.");
  const cleanupId = `media-cleanup:${crypto.randomUUID()}`;
  const results = await db.batch([
    db.prepare(
      `INSERT INTO audit_events (id, workspace_id, kind, metadata)
       SELECT ?1, ?2, 'media.cleanup.pending', ?3 FROM products
       WHERE id = ?4 AND workspace_id = ?2 AND updated_at = ?5`,
    ).bind(cleanupId, context.workspace.id, JSON.stringify({ key: current.image_key }), id, current.updated_at),
    db.prepare(
      "DELETE FROM products WHERE id = ?1 AND workspace_id = ?2 AND updated_at = ?3",
    ).bind(id, context.workspace.id, current.updated_at),
  ]);
  const removed = results[1];
  if (removed.meta.changes !== 1) throw new ApiError(409, "PRODUCT_NOT_REMOVED", "O produto mudou durante a solicitação.");
  await completeMediaCleanup(db, mediaBucket(env), context.workspace.id, cleanupId, current.image_key);
  await recordAudit(db, context.workspace.id, null, "catalog.product.deleted", { productId: id });
  return empty();
}

async function servePrivateMedia(
  request: Request,
  db: Database,
  env: Env,
  workspaceId: string,
  media: { kind: "product" | "message"; id: string },
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET", "HEAD");
  const row = media.kind === "product"
    ? await db.prepare(
      `SELECT image_key AS media_key, image_media_type AS media_type, NULL AS content_expires_at
       FROM products WHERE id = ?1 AND workspace_id = ?2 LIMIT 1`,
    ).bind(media.id, workspaceId).first<{ media_key: string; media_type: string; content_expires_at: number | null }>()
    : await db.prepare(
      `SELECT media_key, media_type, content_expires_at FROM messages
       WHERE id = ?1 AND workspace_id = ?2 AND media_key IS NOT NULL LIMIT 1`,
    ).bind(media.id, workspaceId).first<{ media_key: string; media_type: string; content_expires_at: number | null }>();
  if (!row || (row.content_expires_at !== null && row.content_expires_at <= Date.now())) {
    throw new ApiError(404, "MEDIA_NOT_FOUND", "Mídia não encontrada.");
  }
  const object = await mediaBucket(env).get(row.media_key);
  if (!object) throw new ApiError(404, "MEDIA_NOT_FOUND", "Mídia não encontrada.");
  const safeTypes = new Set([
    "image/jpeg", "image/png", "audio/aac", "audio/mp4", "audio/mpeg", "audio/amr",
    "audio/ogg", "audio/ogg; codecs=opus",
  ]);
  const contentType = row.media_type.toLowerCase().replace(/;\s*codecs=opus$/u, "; codecs=opus");
  if (!safeTypes.has(contentType)) throw new ApiError(404, "MEDIA_NOT_FOUND", "Mídia não encontrada.");
  const headers = new Headers({
    "cache-control": "private, no-store",
    "content-disposition": "inline",
    "content-length": String(object.size),
    "content-type": contentType,
    "x-content-type-options": "nosniff",
  });
  if (object.httpEtag) headers.set("etag", object.httpEtag);
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

function messagesFromBody(body: Record<string, unknown>): AgentMessage[] {
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 12) {
    throw new ApiError(400, "INVALID_HISTORY", "Envie de uma a doze mensagens.");
  }
  return body.messages.map((value) => {
    if (!isRecord(value) || (value.role !== "assistant" && value.role !== "user")) {
      throw new ApiError(400, "INVALID_HISTORY", "Histórico de conversa inválido.");
    }
    const text = boundedText(value.text, "Mensagem", 4_000);
    return { role: value.role, text };
  });
}

async function assertOnboardingTestReady(db: Database, context: WorkspaceContext): Promise<void> {
  const bot = context.bot;
  if (
    !bot.name.trim() || !bot.company_name.trim() || !bot.business_description.trim()
    || !bot.offering_type
  ) {
    throw new ApiError(
      409,
      "AGENT_NOT_READY",
      "Preencha os dados do negócio e escolha o que a empresa oferece antes de testar.",
    );
  }
  const content = await db.prepare(
    `SELECT
       (SELECT count(*) FROM knowledge_files
        WHERE workspace_id = ?1 AND bot_id = ?2 AND status = 'ready') AS ready_files,
       (SELECT count(*) FROM products WHERE workspace_id = ?1) AS products`,
  ).bind(context.workspace.id, bot.id).first<{ ready_files: number; products: number }>();
  const readyFiles = content?.ready_files ?? 0;
  const products = content?.products ?? 0;
  const ready = bot.offering_type === "services"
    ? readyFiles > 0
    : bot.offering_type === "products"
      ? products > 0
      : readyFiles > 0 && products > 0;
  if (ready) return;
  const message = bot.offering_type === "services"
    ? "Adicione ao menos um material e aguarde até ele ficar pronto antes de testar."
    : bot.offering_type === "products"
      ? "Adicione ao menos um produto antes de testar."
      : "Adicione ao menos um material pronto e um produto antes de testar.";
  throw new ApiError(409, "AGENT_NOT_READY", message);
}

async function reserveTestReply(
  db: Database,
  workspace: WorkspaceRow,
  connected: boolean,
  unlimited: boolean,
): Promise<string> {
  const month = currentMonth();
  await db.prepare(
    `INSERT OR IGNORE INTO usage_monthly (workspace_id, month) VALUES (?1, ?2)`,
  ).bind(workspace.id, month).run();
  const limits = planLimits(workspace.plan_code);
  const result = await db.prepare(
    unlimited
      ? `UPDATE usage_monthly SET test_replies = test_replies + 1, updated_at = unixepoch() * 1000
         WHERE workspace_id = ?1 AND month = ?2`
      : connected
      ? `UPDATE usage_monthly SET test_replies = test_replies + 1, updated_at = unixepoch() * 1000
         WHERE workspace_id = ?1 AND month = ?2 AND ai_replies + test_replies < ?3`
      : `UPDATE usage_monthly SET test_replies = test_replies + 1, updated_at = unixepoch() * 1000
         WHERE workspace_id = ?1 AND month = ?2
         AND (SELECT coalesce(sum(test_replies), 0) FROM usage_monthly WHERE workspace_id = ?1) < ?3`,
  ).bind(...(unlimited
    ? [workspace.id, month]
    : [workspace.id, month, connected ? limits.aiReplies : 20])).run();
  if (result.meta.changes !== 1) {
    throw new ApiError(
      429,
      connected ? "PLAN_QUOTA" : "TEST_QUOTA",
      connected
        ? "A franquia mensal de respostas foi atingida."
        : "O limite de 20 testes antes da conexão foi atingido.",
    );
  }
  return month;
}

async function undoTestReservation(db: Database, workspaceId: string, month: string): Promise<void> {
  await db.prepare(
    `UPDATE usage_monthly SET test_replies = max(test_replies - 1, 0), updated_at = unixepoch() * 1000
     WHERE workspace_id = ?1 AND month = ?2`,
  ).bind(workspaceId, month).run();
}

async function testAgent(
  request: Request,
  db: Database,
  env: Env,
  umiSession: UmiSession,
  context: WorkspaceContext,
): Promise<Response> {
  assertWritable(context);
  const body = await bodyRecord(request);
  if (Object.keys(body).some((key) => key !== "messages")) {
    throw new ApiError(400, "INVALID_HISTORY", "A solicitação de teste contém campos inválidos.");
  }
  const messages = messagesFromBody(body);
  if (!context.bot.onboarded_at) await assertOnboardingTestReady(db, context);
  const rateLimit = await env.AGENT_RATE_LIMITER.limit({ key: context.workspace.id });
  if (!rateLimit.success) {
    throw new ApiError(429, "RATE_LIMITED", "Aguarde um pouco antes de testar novamente.");
  }
  const connection = await db.prepare(
    "SELECT 1 AS connected FROM whatsapp_connections WHERE workspace_id = ?1 AND status = 'connected' LIMIT 1",
  ).bind(context.workspace.id).first<{ connected: number }>();
  const catalog = await catalogRows(db, context.workspace.id);
  const month = await reserveTestReply(db, context.workspace, Boolean(connection), context.isSuper);
  let result: Awaited<ReturnType<typeof runAgentDecision>>;
  try {
    result = await runAgentDecision(env, {
      agent: agentConfig(context.bot),
      messages,
      catalog: catalog.map(agentCatalogProduct),
      vectorStoreId: context.bot.vector_store_id,
      safetyIdentity: `test:${context.workspace.id}:${umiSession.userId}`,
    });
  } catch (error) {
    await undoTestReservation(db, context.workspace.id, month);
    throw error;
  }
  if (result.decision.action === "reply" && result.decision.productIds.length) {
    const latestCatalog = await catalogRows(db, context.workspace.id);
    const byId = new Map(latestCatalog.map((product) => [product.id, product]));
    const products = result.decision.productIds.flatMap((id) => {
      const product = byId.get(id);
      return product ? [product] : [];
    }).slice(0, 3);
    if (products.length) {
      result.decision.replyText = products.map(productTestLine).join("\n\n");
    } else {
      result.decision.action = "handoff";
      result.decision.replyText = null;
      result.decision.reasonCode = "catalog_selection_stale";
    }
  }
  await db.prepare(
    `UPDATE usage_monthly SET input_tokens = input_tokens + ?1, output_tokens = output_tokens + ?2,
     file_search_calls = file_search_calls + ?3, cost_micros_usd = cost_micros_usd + ?4,
     updated_at = unixepoch() * 1000 WHERE workspace_id = ?5 AND month = ?6`,
  ).bind(
    result.usage.inputTokens,
    result.usage.outputTokens,
    result.usage.fileSearchCalls,
    result.usage.costMicrosUsd,
    context.workspace.id,
    month,
  ).run();

  let onboardingCompleted = Boolean(context.bot.onboarded_at);
  const validFirstTest = result.decision.reasonCode !== "safety_review"
    && result.decision.reasonCode !== "catalog_selection_stale";
  if (!onboardingCompleted && validFirstTest) {
    const completedAt = Date.now();
    const latched = await db.prepare(
      `UPDATE bots SET onboarded_at = ?1, updated_at = max(?1, updated_at + 1)
       WHERE id = ?2 AND workspace_id = ?3 AND onboarded_at IS NULL AND updated_at = ?4
         AND trim(name) <> '' AND trim(company_name) <> '' AND trim(business_description) <> ''
         AND offering_type IN ('services', 'products', 'both')
         AND (
           (offering_type = 'services' AND EXISTS (
             SELECT 1 FROM knowledge_files k
             WHERE k.workspace_id = bots.workspace_id AND k.bot_id = bots.id AND k.status = 'ready'
           ))
           OR (offering_type = 'products' AND EXISTS (
             SELECT 1 FROM products p WHERE p.workspace_id = bots.workspace_id
           ))
           OR (offering_type = 'both' AND EXISTS (
             SELECT 1 FROM knowledge_files k
             WHERE k.workspace_id = bots.workspace_id AND k.bot_id = bots.id AND k.status = 'ready'
           ) AND EXISTS (
             SELECT 1 FROM products p WHERE p.workspace_id = bots.workspace_id
           ))
         )`,
    ).bind(completedAt, context.bot.id, context.workspace.id, context.bot.updated_at).run();
    if (latched.meta.changes !== 1) {
      throw new ApiError(
        409,
        "AGENT_CHANGED_DURING_TEST",
        "A configuração mudou durante o teste. Faça uma nova pergunta para confirmar a versão atual.",
      );
    }
    onboardingCompleted = true;
    await recordAudit(db, context.workspace.id, umiSession.userId, "agent.test.completed", {
      action: result.decision.action,
    });
  } else {
    await recordAudit(
      db,
      context.workspace.id,
      umiSession.userId,
      onboardingCompleted ? "agent.test.completed" : "agent.test.rejected",
      { action: result.decision.action, reason: result.decision.reasonCode },
    );
  }
  return json({ ...result, onboardingCompleted });
}

function conversationId(path: string, suffix: string): string | null {
  const match = path.match(new RegExp(`^/api/conversations/([^/]+)/${suffix}$`));
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) ? id : null;
}

async function listConversations(db: Database, workspaceId: string, url: URL): Promise<Response> {
  const requestedLimit = Number(url.searchParams.get("limit") ?? 40);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    throw new ApiError(400, "INVALID_LIMIT", "Limite de conversas inválido.");
  }
  const mode = url.searchParams.get("mode") ?? "all";
  const allowedModes = ["all", "bot", "human", "closed"] as const;
  if (!allowedModes.includes(mode as (typeof allowedModes)[number])) {
    throw new ApiError(400, "INVALID_CONVERSATION_MODE", "Filtro de conversas inválido.");
  }
  const search = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const cursor = url.searchParams.get("cursor") ?? "";
  let cursorTime = 0;
  let cursorId = "";
  if (cursor) {
    const separator = cursor.indexOf(":");
    if (separator <= 0) throw new ApiError(400, "INVALID_CURSOR", "Cursor de conversas inválido.");
    cursorTime = Number(cursor.slice(0, separator));
    cursorId = cursor.slice(separator + 1);
    if (!Number.isSafeInteger(cursorTime) || cursorTime < 0 || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(cursorId)) {
      throw new ApiError(400, "INVALID_CURSOR", "Cursor de conversas inválido.");
    }
  }

  const baseParams: unknown[] = [workspaceId];
  const baseWhere = ["c.workspace_id = ?1"];
  if (search) {
    baseParams.push(search);
    baseWhere.push(`(
      instr(lower(coalesce(c.contact_name, '')), lower(?2)) > 0
      OR instr(c.wa_contact_id, ?2) > 0
      OR EXISTS (
        SELECT 1 FROM messages search_messages
        WHERE search_messages.workspace_id = c.workspace_id
          AND search_messages.conversation_id = c.id
          AND instr(lower(coalesce(search_messages.body, '')), lower(?2)) > 0
      )
    )`);
  }

  const rowParams = [...baseParams];
  const rowWhere = [...baseWhere];
  if (mode !== "all") {
    rowParams.push(mode);
    rowWhere.push(`c.mode = ?${rowParams.length}`);
  }
  if (cursor) {
    rowParams.push(cursorTime, cursorTime, cursorId);
    rowWhere.push(`(
      max(coalesce(c.last_inbound_at, 0), c.updated_at) < ?${rowParams.length - 2}
      OR (max(coalesce(c.last_inbound_at, 0), c.updated_at) = ?${rowParams.length - 1} AND c.id < ?${rowParams.length})
    )`);
  }
  rowParams.push(requestedLimit + 1);
  const rows = (await db.prepare(
    `SELECT c.id, c.contact_name AS contactName, c.wa_contact_id AS contactId, c.mode,
      c.last_inbound_at AS lastInboundAt, c.window_expires_at AS windowExpiresAt,
      c.opted_out_at AS optedOutAt, c.last_read_at AS lastReadAt,
      c.handoff_reason AS handoffReason, c.updated_at AS updatedAt,
      max(coalesce(c.last_inbound_at, 0), c.updated_at) AS sortAt,
      CASE WHEN c.last_inbound_at IS NOT NULL
        AND (c.last_read_at IS NULL OR c.last_inbound_at > c.last_read_at) THEN 1 ELSE 0 END AS hasUnread,
      (SELECT CASE WHEN m.content_expires_at IS NULL OR m.content_expires_at > unixepoch() * 1000
         THEN m.body ELSE NULL END FROM messages m WHERE m.workspace_id = c.workspace_id
       AND m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS lastMessage,
      (SELECT m.type FROM messages m WHERE m.workspace_id = c.workspace_id
       AND m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS lastMessageType,
      (SELECT m.created_at FROM messages m WHERE m.workspace_id = c.workspace_id
       AND m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS lastMessageAt,
      l.stage AS qualificationStage, l.summary,
      CASE WHEN l.stage = 'ready' THEN 1 ELSE 0 END AS purchaseReady
     FROM conversations c LEFT JOIN lead_records l
       ON l.workspace_id = c.workspace_id AND l.conversation_id = c.id
     WHERE ${rowWhere.join(" AND ")}
     ORDER BY max(coalesce(c.last_inbound_at, 0), c.updated_at) DESC, c.id DESC LIMIT ?${rowParams.length}`,
  ).bind(...rowParams).all<Record<string, unknown>>()).results;

  const count = await db.prepare(
    `SELECT count(*) AS total,
      sum(CASE WHEN c.mode = 'bot' THEN 1 ELSE 0 END) AS bot,
      sum(CASE WHEN c.mode = 'human' THEN 1 ELSE 0 END) AS human,
      sum(CASE WHEN c.mode = 'closed' THEN 1 ELSE 0 END) AS closed
     FROM conversations c
     WHERE ${baseWhere.join(" AND ")}`,
  ).bind(...baseParams).first<Record<string, unknown>>();

  const hasMore = rows.length > requestedLimit;
  const visibleRows = rows.slice(0, requestedLimit);
  const nextCursor = hasMore && visibleRows.length
    ? `${Number(visibleRows[visibleRows.length - 1].sortAt) || 0}:${String(visibleRows[visibleRows.length - 1].id)}`
    : null;
  return json({
    conversations: visibleRows.map(({ hasUnread, purchaseReady, ...row }) => ({
      ...row,
      hasUnread: Boolean(hasUnread),
      purchaseReady: Boolean(purchaseReady),
      canReply: row.mode === "human"
        && row.optedOutAt === null
        && row.lastInboundAt !== null
        && isWithinCustomerServiceWindow(Number(row.lastInboundAt)),
    })),
    counts: {
      all: Number(count?.total ?? 0),
      bot: Number(count?.bot ?? 0),
      human: Number(count?.human ?? 0),
      closed: Number(count?.closed ?? 0),
    },
    nextCursor,
  });
}

async function listMessages(db: Database, workspaceId: string, id: string): Promise<Response> {
  const conversation = await db.prepare(
    `SELECT id, contact_name AS contactName, wa_contact_id AS contactId, mode,
       last_inbound_at AS lastInboundAt, window_expires_at AS windowExpiresAt,
       opted_out_at AS optedOutAt, last_read_at AS lastReadAt,
       handoff_reason AS handoffReason,
       CASE WHEN EXISTS (
         SELECT 1 FROM lead_records l
         WHERE l.workspace_id = conversations.workspace_id
           AND l.conversation_id = conversations.id
           AND l.stage = 'ready'
       ) THEN 1 ELSE 0 END AS purchaseReady
      FROM conversations WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, workspaceId).first<Record<string, unknown>>();
  if (!conversation) throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversa não encontrada.");
  const rows = (await db.prepare(
    `SELECT id, direction, type,
      CASE WHEN content_expires_at IS NULL OR content_expires_at > unixepoch() * 1000
        THEN body ELSE NULL END AS body,
      media_type AS mediaType,
      CASE WHEN media_key IS NOT NULL
        AND (content_expires_at IS NULL OR content_expires_at > unixepoch() * 1000)
        THEN 1 ELSE 0 END AS hasMedia,
      status, provider_timestamp AS providerTimestamp,
      content_expires_at AS contentExpiresAt, created_at AS createdAt, updated_at AS updatedAt
     FROM messages WHERE workspace_id = ?1 AND conversation_id = ?2
     ORDER BY created_at DESC, id DESC LIMIT 100`,
  ).bind(workspaceId, id).all<Record<string, unknown>>()).results.reverse();
  return json({
    conversation: { ...conversation, purchaseReady: Boolean(conversation.purchaseReady) },
    messages: rows.map((row) => ({
      ...row,
      hasMedia: undefined,
      mediaUrl: row.hasMedia ? `/api/media/message/${encodeURIComponent(String(row.id))}` : null,
    })),
  });
}

async function markConversationRead(
  db: Database,
  env: Env,
  workspaceId: string,
  id: string,
): Promise<Response> {
  const updatedAt = Date.now();
  const result = await db.prepare(
    `UPDATE conversations SET last_read_at = max(coalesce(last_read_at, 0), coalesce(last_inbound_at, ?3))
     WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, workspaceId, updatedAt).run();
  if (result.meta.changes !== 1) throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversa não encontrada.");
  const conversation = await db.prepare(
    `SELECT id, last_read_at AS lastReadAt FROM conversations
     WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, workspaceId).first<Record<string, unknown>>();
  await notifyWorkspace(env, workspaceId, ["conversations"]);
  return json({ conversation });
}

type HumanConversationRow = {
  id: string;
  wa_contact_id: string;
  mode: string;
  last_inbound_at: number | null;
  opted_out_at: number | null;
};

function humanMessagePayload(
  id: string,
  text: string,
  status: "sent" | "send_unknown",
  createdAt: number,
  providerTimestamp: number | null,
) {
  return {
    message: {
      id,
      direction: "outbound",
      type: "text",
      body: text,
      status,
      providerTimestamp,
      createdAt,
    },
  };
}

async function sendHumanMessage(
  request: Request,
  db: Database,
  env: Env,
  context: WorkspaceContext,
  id: string,
): Promise<Response> {
  assertWritable(context);
  const body = await bodyRecord(request);
  if (Object.keys(body).some((key) => key !== "text")) {
    throw new ApiError(400, "INVALID_MESSAGE", "A mensagem contém campos inválidos.");
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 4_096) {
    throw new ApiError(400, "INVALID_MESSAGE", "A mensagem é inválida.");
  }
  const idempotencyKey = request.headers.get("idempotency-key")?.trim() ?? "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(idempotencyKey)) {
    throw new ApiError(400, "IDEMPOTENCY_KEY_REQUIRED", "Envie uma chave de idempotência válida.");
  }
  const conversation = await db.prepare(
    `SELECT id, wa_contact_id, mode, last_inbound_at, opted_out_at FROM conversations
     WHERE id = ?1 AND workspace_id = ?2`,
  ).bind(id, context.workspace.id).first<HumanConversationRow>();
  if (!conversation) throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversa não encontrada.");
  if (conversation.mode !== "human") {
    throw new ApiError(409, "HUMAN_MODE_REQUIRED", "Assuma a conversa antes de responder.");
  }
  if (conversation.opted_out_at !== null) {
    throw new ApiError(409, "CONTACT_OPTED_OUT", "Este contato pediu para não receber novas mensagens.");
  }
  if (conversation.last_inbound_at === null || !isWithinCustomerServiceWindow(conversation.last_inbound_at)) {
    throw new ApiError(409, "SERVICE_WINDOW_CLOSED", "A janela de atendimento de 24 horas encerrou.");
  }
  const connection = await db.prepare(
    `SELECT id, provider, phone_number_id FROM whatsapp_connections
     WHERE workspace_id = ?1 AND status = 'connected' LIMIT 1`,
  ).bind(context.workspace.id).first<{ id: string; provider: WhatsAppProvider; phone_number_id: string }>();
  if (!connection) throw new ApiError(409, "WHATSAPP_NOT_CONNECTED", "Conecte o WhatsApp antes de responder.");
  if (connection.provider === "meta") {
    if (!metaEnabled(env)) throw new ApiError(410, "META_DISABLED", "A integração Meta está temporariamente desativada.");
    if (!env.META_SYSTEM_USER_TOKEN?.trim() || !env.META_GRAPH_VERSION?.trim()) {
      throw new AuthConfigurationError("As credenciais de envio da Meta não estão configuradas.");
    }
  }

  const messageId = `human:${idempotencyKey}`;
  const createdAt = Date.now();
  const expiresAt = createdAt + 24 * 60 * 60 * 1_000;
  const inserted = await db.prepare(
    `INSERT INTO messages
      (id, workspace_id, conversation_id, direction, type, body, status, content_expires_at, created_at, updated_at)
     VALUES (?1, ?2, ?3, 'outbound', 'text', ?4, 'pending', ?5, ?6, ?6)
     ON CONFLICT(id) DO NOTHING`,
  ).bind(messageId, context.workspace.id, id, text, expiresAt, createdAt).run();
  if (inserted.meta.changes !== 1) {
    const existing = await db.prepare(
      `SELECT workspace_id, conversation_id, body, status, provider_timestamp, created_at
       FROM messages WHERE id = ?1 LIMIT 1`,
    ).bind(messageId).first<{
      workspace_id: string;
      conversation_id: string;
      body: string | null;
      status: string;
      provider_timestamp: number | null;
      created_at: number;
    }>();
    if (!existing || existing.workspace_id !== context.workspace.id || existing.conversation_id !== id
      || (existing.body !== null && existing.body !== text)) {
      throw new ApiError(409, "IDEMPOTENCY_KEY_REUSED", "A chave de idempotência já foi usada em outra mensagem.");
    }
    if (["sent", "delivered", "read"].includes(existing.status)) {
      return json(
        humanMessagePayload(messageId, text, "sent", existing.created_at, existing.provider_timestamp),
        200,
        { "idempotent-replay": "true" },
      );
    }
    if (existing.status === "pending") {
      await db.prepare(
        `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
         WHERE id = ?1 AND workspace_id = ?2 AND status = 'pending'`,
      ).bind(messageId, context.workspace.id).run();
      await notifyWorkspace(env, context.workspace.id, ["conversations", "messages"]);
    }
    if (existing.status === "pending" || existing.status === "send_unknown") {
      return json(
        humanMessagePayload(messageId, text, "send_unknown", existing.created_at, existing.provider_timestamp),
        202,
        { "idempotent-replay": "true" },
      );
    }
    throw new ApiError(409, "MESSAGE_NOT_RETRYABLE", "A tentativa anterior falhou; confirme o estado antes de enviar novamente.");
  }
  await db.prepare(
    "UPDATE conversations SET updated_at = ?1 WHERE id = ?2 AND workspace_id = ?3",
  ).bind(createdAt, id, context.workspace.id).run();
  await notifyWorkspace(env, context.workspace.id, ["conversations", "messages"]);

  try {
    const sent = await sendWhatsAppTextTransport({
      env,
      connection: {
        id: connection.id,
        provider: connection.provider,
        phoneNumberId: connection.phone_number_id,
      },
      to: conversation.wa_contact_id,
      text,
      lastInboundAt: conversation.last_inbound_at,
      fetcher: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(META_SEND_TIMEOUT_MS) }),
    });
    try {
      await db.prepare(
        `UPDATE messages SET meta_message_id = ?1, status = 'sent', provider_timestamp = ?2,
         updated_at = ?2 WHERE id = ?3 AND workspace_id = ?4 AND status = 'pending'`,
      ).bind(sent.messageId, createdAt, messageId, context.workspace.id).run();
      await notifyWorkspace(env, context.workspace.id, ["conversations", "messages"]);
    } catch {
      console.error(JSON.stringify({ event: "human_message_persistence_unknown" }));
      try {
        await db.prepare(
          `UPDATE messages SET status = 'send_unknown', updated_at = unixepoch() * 1000
           WHERE id = ?1 AND workspace_id = ?2 AND status = 'pending'`,
        ).bind(messageId, context.workspace.id).run();
      } catch {
        console.error(JSON.stringify({ event: "human_message_status_unknown" }));
      }
      return json(humanMessagePayload(messageId, text, "send_unknown", createdAt, null), 202);
    }
    return json(humanMessagePayload(messageId, text, "sent", createdAt, createdAt), 201);
  } catch (error) {
    const status = error instanceof WhatsAppTransportError && error.outcome === "unknown" ? "send_unknown" : "failed";
    try {
      await db.prepare(
        `UPDATE messages SET status = ?1, updated_at = unixepoch() * 1000
         WHERE id = ?2 AND workspace_id = ?3 AND status = 'pending'`,
      ).bind(status, messageId, context.workspace.id).run();
      await notifyWorkspace(env, context.workspace.id, ["conversations", "messages"]);
    } catch {
      console.error(JSON.stringify({ event: "human_message_status_unknown" }));
    }
    if (status === "send_unknown") {
      return json(humanMessagePayload(messageId, text, "send_unknown", createdAt, null), 202);
    }
    if (error instanceof WhatsAppTransportError) {
      throw new ApiError(502, "WHATSAPP_SEND_REJECTED", "O WhatsApp recusou a mensagem.");
    }
    throw new ApiError(502, "WHATSAPP_SEND_FAILED", "Não foi possível enviar a mensagem.");
  }
}

async function changeConversationMode(
  db: Database,
  env: Env,
  umiSession: UmiSession,
  workspaceId: string,
  id: string,
  mode: "bot" | "human" | "closed",
): Promise<Response> {
  const conversation = await db.prepare(
    "SELECT opted_out_at FROM conversations WHERE id = ?1 AND workspace_id = ?2 LIMIT 1",
  ).bind(id, workspaceId).first<{ opted_out_at: number | null }>();
  if (!conversation) throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Conversa não encontrada.");
  if (mode !== "closed" && conversation.opted_out_at !== null) {
    throw new ApiError(409, "CONTACT_OPTED_OUT", "Este contato pediu para não receber novas mensagens.");
  }
  const auditKind = mode === "human" ? "conversation.handoff" : mode === "bot" ? "conversation.resumed" : "conversation.closed";
  const auditId = crypto.randomUUID();
  const [updated] = await db.batch([
    db.prepare(
      `UPDATE conversations SET mode = ?1,
       handoff_reason = CASE WHEN ?1 = 'human' THEN 'manual' ELSE NULL END,
       updated_at = unixepoch() * 1000
       WHERE id = ?2 AND workspace_id = ?3`,
    ).bind(mode, id, workspaceId),
    db.prepare(
      `UPDATE messages SET status = 'ignored', updated_at = unixepoch() * 1000
       WHERE workspace_id = ?1 AND conversation_id = ?2 AND direction = 'outbound'
         AND id LIKE 'out:%' AND status = 'pending' AND ?3 = 'human'`,
    ).bind(workspaceId, id, mode),
    db.prepare(
      `INSERT INTO audit_events (id, workspace_id, actor_user_id, kind, metadata)
       SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (
         SELECT 1 FROM conversations WHERE id = ?6 AND workspace_id = ?2
       )`,
    ).bind(auditId, workspaceId, umiSession.userId, auditKind, JSON.stringify({ conversationId: id }), id),
  ]);
  if (updated.meta.changes !== 1) {
    throw new ApiError(409, "CONVERSATION_NOT_UPDATED", "A conversa não pôde ser atualizada.");
  }
  await notifyWorkspace(env, workspaceId, ["conversations", "messages"]);
  return json({ conversation: { id, mode, handoffReason: mode === "human" ? "manual" : null } });
}

async function exportAccount(
  db: Database,
  umiSession: UmiSession,
  context: WorkspaceContext,
): Promise<Response> {
  const workspaceId = context.workspace.id;
  const header = {
    exportedAt: new Date().toISOString(),
    user: umiSession,
    workspace: publicWorkspace(context.workspace),
    agent: publicAgent(context.bot),
  };
  const sections = [
    ["knowledgeFiles", "SELECT id, openai_file_id, name, media_type, bytes, status, created_at, updated_at FROM knowledge_files WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["products", "SELECT id, sku, name, description, price_cents, currency, options_json, available, image_media_type, created_at, updated_at FROM products WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["whatsappConnections", "SELECT id, provider, waba_id, phone_number_id, display_phone, status, last_webhook_at, connected_at, created_at, updated_at FROM whatsapp_connections WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["conversations", "SELECT * FROM conversations WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["messages", `SELECT id, conversation_id, meta_message_id, direction, type, media_type,
      CASE WHEN content_expires_at IS NULL OR content_expires_at > unixepoch() * 1000
        THEN body ELSE NULL END AS body,
      status, provider_timestamp, content_expires_at, created_at, updated_at
      FROM messages WHERE workspace_id = ?1 ORDER BY created_at, id`],
    ["leads", "SELECT * FROM lead_records WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["billing", "SELECT id, checkout_session_id, plan_code, billing_cycle, status, current_period_end, grace_ends_at, canceled_at, provider_updated_at, created_at, updated_at FROM billing_accounts WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["checkoutSessions", "SELECT id, plan_code, billing_cycle, status, expires_at, created_at, updated_at FROM checkout_sessions WHERE workspace_id = ?1 ORDER BY created_at, id"],
    ["usage", "SELECT * FROM usage_monthly WHERE workspace_id = ?1 ORDER BY month"],
    ["auditEvents", "SELECT id, kind, metadata, created_at FROM audit_events WHERE workspace_id = ?1 ORDER BY created_at, id"],
  ] as const;
  const encoder = new TextEncoder();
  const pageSize = 250;
  let phase: "header" | "section-open" | "rows" | "section-close" | "end" = "header";
  let sectionIndex = 0;
  let offset = 0;
  let rows: Record<string, unknown>[] = [];
  let rowIndex = 0;
  let firstRow = true;
  let reachedLastPage = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (true) {
          if (phase === "header") {
            const serializedHeader = JSON.stringify(header);
            controller.enqueue(encoder.encode(serializedHeader.slice(0, -1)));
            phase = "section-open";
            return;
          }
          if (phase === "section-open") {
            if (sectionIndex >= sections.length) {
              phase = "end";
              continue;
            }
            const [key] = sections[sectionIndex];
            controller.enqueue(encoder.encode(`,${JSON.stringify(key)}:[`));
            offset = 0;
            rows = [];
            rowIndex = 0;
            firstRow = true;
            reachedLastPage = false;
            phase = "rows";
            return;
          }
          if (phase === "rows") {
            if (rowIndex < rows.length) {
              const row = rows[rowIndex++];
              controller.enqueue(encoder.encode(`${firstRow ? "" : ","}${JSON.stringify(row)}`));
              firstRow = false;
              return;
            }
            if (reachedLastPage) {
              phase = "section-close";
              continue;
            }
            const [, sql] = sections[sectionIndex];
            rows = (await db.prepare(`${sql} LIMIT ?2 OFFSET ?3`)
              .bind(workspaceId, pageSize, offset)
              .all<Record<string, unknown>>()).results;
            rowIndex = 0;
            offset += rows.length;
            reachedLastPage = rows.length < pageSize;
            if (rows.length === 0) {
              phase = "section-close";
              continue;
            }
            continue;
          }
          if (phase === "section-close") {
            controller.enqueue(encoder.encode("]"));
            sectionIndex += 1;
            phase = "section-open";
            return;
          }
          controller.enqueue(encoder.encode("}"));
          controller.close();
          return;
        }
      } catch (error) {
        controller.error(error);
      }
    },
    cancel() {
      rows = [];
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "cache-control": "no-store",
      "content-disposition": 'attachment; filename="umi-export.json"',
      "content-type": "application/json; charset=utf-8",
    },
  });
}

async function deleteAccount(
  request: Request,
  db: Database,
  env: Env,
  umiSession: UmiSession,
  context: WorkspaceContext,
): Promise<Response> {
  if (umiSession.isSuper) {
    throw new ApiError(403, "SUPER_ACCOUNT_PROTECTED", "A conta super não pode ser excluída.");
  }
  const body = await bodyRecord(request);
  if (body.confirmation !== "EXCLUIR") {
    throw new ApiError(400, "CONFIRMATION_REQUIRED", "Confirme a exclusão com a palavra EXCLUIR.");
  }
  await prepareWorkspaceDeletion(env, context.workspace.id);
  const files = await knowledgeRows(db, context.workspace.id, context.bot.id);
  if (context.bot.vector_store_id) {
    let failures = 0;
    for (const file of files) {
      if (file.openai_file_id.startsWith("pending:")) {
        await db.prepare("DELETE FROM knowledge_files WHERE id = ?1 AND workspace_id = ?2")
          .bind(file.id, context.workspace.id).run();
        continue;
      }
      try {
        await deleteKnowledgeFile(env, context.bot.vector_store_id, file.openai_file_id);
        await db.prepare("DELETE FROM knowledge_files WHERE id = ?1 AND workspace_id = ?2")
          .bind(file.id, context.workspace.id).run();
      } catch {
        failures += 1;
      }
    }
    if (failures) {
      console.error(JSON.stringify({ event: "account_openai_cleanup_failed", failures }));
      throw new ApiError(502, "ACCOUNT_CLEANUP_FAILED", "Não foi possível remover todos os dados externos. Tente novamente.");
    }
    await deleteKnowledgeStore(env, context.bot.vector_store_id);
  } else if (files.length) {
    throw new ApiError(409, "ACCOUNT_CLEANUP_FAILED", "A base de conhecimento está inconsistente. Fale com o suporte.");
  }
  await deleteWorkspaceMedia(env, context.workspace.id);
  const deletedEmail = `deleted-${crypto.randomUUID()}@invalid.umi`;
  const now = Date.now();
  await db.batch([
    db.prepare("DELETE FROM account WHERE user_id = ?1").bind(umiSession.userId),
    db.prepare("DELETE FROM session WHERE user_id = ?1").bind(umiSession.userId),
    db.prepare("DELETE FROM verification WHERE identifier = ?1").bind(umiSession.email),
    db.prepare(
      `UPDATE checkout_sessions SET checkout_url = NULL,
       status = CASE WHEN status = 'pending' THEN 'canceled' ELSE status END,
       expires_at = NULL, updated_at = ?1 WHERE workspace_id = ?2`,
    ).bind(now, context.workspace.id),
    db.prepare("DELETE FROM webhook_events WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM audit_events WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM usage_monthly WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM message_templates WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM whatsapp_connections WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM products WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM conversations WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare("DELETE FROM bots WHERE workspace_id = ?1").bind(context.workspace.id),
    db.prepare(
      `UPDATE user SET name = 'Conta excluída', email = ?1, email_verified = 0,
       image = NULL, updated_at = ?2 WHERE id = ?3`,
    ).bind(deletedEmail, now, umiSession.userId),
    db.prepare(
      `UPDATE workspaces SET name = 'Conta excluída', status = 'export_only',
       trial_starts_at = NULL, trial_ends_at = NULL, export_until = NULL,
       updated_at = ?1 WHERE id = ?2`,
    ).bind(now, context.workspace.id),
  ]);
  await notifyWorkspace(env, context.workspace.id, ["account", "connection", "conversations", "messages"]);
  return empty();
}

function openAIResponse(error: OpenAIError): Response {
  if (error.code.startsWith("INVALID_") || error.code === "UPLOAD_TOO_LARGE") {
    return fail(error.code === "UPLOAD_TOO_LARGE" ? 413 : 400, error.code, error.message);
  }
  if (error.code === "AI_NOT_CONFIGURED") {
    return fail(503, error.code, "O agente ainda não está configurado neste ambiente.");
  }
  if (error.code.startsWith("AGENT_DRAFT_")) {
    return fail(502, error.code, "Não foi possível gerar o rascunho agora. Tente novamente.");
  }
  return fail(502, error.code, "O serviço de IA não concluiu a solicitação.");
}

/** Routes authenticated, tenant-bound MVP APIs. Unknown paths return null. */
export async function handlePrivateApi(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = routePath(url);
  if (!isPrivateRoute(path)) return null;

  try {
    const umiSession = await getUmiSession(request, env);
    if (!umiSession) return fail(401, "UNAUTHORIZED", "Entre na sua conta para continuar.");
    assertSameOrigin(request, env);
    const db = database(env);

    if (path === "/api/me") {
      return request.method === "GET" ? await meResponse(db, umiSession) : methodNotAllowed("GET");
    }
    if (path === "/api/admin/overview") {
      if (!umiSession.isSuper) throw new ApiError(403, "FORBIDDEN", "Acesso administrativo restrito.");
      return request.method === "GET" ? await adminOverview(db, env) : methodNotAllowed("GET");
    }

    const context = await workspaceFor(db, umiSession, false);
    if (path === "/api/agent") {
      if (request.method === "GET") return json({ agent: publicAgent(context.bot) });
      if (request.method === "PATCH") return await patchAgent(request, db, context);
      return methodNotAllowed("GET", "PATCH");
    }
    if (path === "/api/agent/generate") {
      return request.method === "POST"
        ? await generateAgent(request, db, env, umiSession, context)
        : methodNotAllowed("POST");
    }
    if (path === "/api/agent/knowledge") {
      if (request.method === "GET") return await getKnowledge(db, env, context);
      if (request.method === "POST") return await uploadKnowledge(request, db, env, context);
      if (request.method === "DELETE") return await removeKnowledge(request, db, env, context);
      return methodNotAllowed("GET", "POST", "DELETE");
    }
    if (path === "/api/agent/test") {
      return request.method === "POST"
        ? await testAgent(request, db, env, umiSession, context)
        : methodNotAllowed("POST");
    }
    if (path === "/api/catalog") {
      if (request.method === "GET") return await listCatalog(db, context.workspace.id);
      if (request.method === "POST") return await createProduct(request, db, env, context);
      return methodNotAllowed("GET", "POST");
    }
    const catalogProductId = productId(path);
    if (catalogProductId) {
      if (request.method === "PATCH") return await updateProduct(request, db, env, context, catalogProductId);
      if (request.method === "DELETE") return await removeProduct(db, env, context, catalogProductId);
      return methodNotAllowed("PATCH", "DELETE");
    }
    const media = mediaId(path);
    if (media) return await servePrivateMedia(request, db, env, context.workspace.id, media);
    if (path === "/api/conversations") {
      return request.method === "GET"
        ? await listConversations(db, context.workspace.id, url)
        : methodNotAllowed("GET");
    }

    const readConversationId = conversationId(path, "read");
    if (readConversationId) {
      return request.method === "POST"
        ? await markConversationRead(db, env, context.workspace.id, readConversationId)
        : methodNotAllowed("POST");
    }

    const messagesId = conversationId(path, "messages");
    if (messagesId) {
      if (request.method === "GET") return await listMessages(db, context.workspace.id, messagesId);
      if (request.method === "POST") return await sendHumanMessage(request, db, env, context, messagesId);
      return methodNotAllowed("GET", "POST");
    }
    for (const [action, mode] of [["handoff", "human"], ["resume", "bot"], ["close", "closed"]] as const) {
      const id = conversationId(path, action);
      if (id) {
        if (mode === "bot") assertWritable(context);
        return request.method === "POST"
          ? await changeConversationMode(db, env, umiSession, context.workspace.id, id, mode)
          : methodNotAllowed("POST");
      }
    }
    if (path === "/api/account/export") {
      return request.method === "GET"
        ? await exportAccount(db, umiSession, context)
        : methodNotAllowed("GET");
    }
    if (path === "/api/account") {
      return request.method === "DELETE"
        ? await deleteAccount(request, db, env, umiSession, context)
        : methodNotAllowed("DELETE");
    }
    if (path.startsWith("/api/conversations/")) {
      throw new ApiError(400, "INVALID_CONVERSATION_ID", "Identificador da conversa inválido.");
    }
    if (path.startsWith("/api/catalog/") || path.startsWith("/api/media/")) {
      throw new ApiError(400, "INVALID_RESOURCE_ID", "Identificador inválido.");
    }
    return null;
  } catch (error) {
    if (error instanceof ApiError) return fail(error.status, error.code, error.message);
    if (error instanceof IntegrationInputError) {
      const status = error.code === "PAYLOAD_TOO_LARGE"
        ? 413
        : ["BILLING_PENDING", "SUBSCRIPTION_PENDING"].includes(error.code) ? 409 : 400;
      return fail(status, error.code, error.message);
    }
    if (error instanceof OpenAIError) return openAIResponse(error);
    if (error instanceof WhatsAppTransportError || error instanceof AsaasApiError) {
      return fail(502, "PROVIDER_ERROR", "Não foi possível encerrar todas as integrações externas.");
    }
    if (error instanceof AuthConfigurationError) {
      return fail(503, "SERVICE_NOT_CONFIGURED", "O serviço ainda não está configurado.");
    }
    console.error(JSON.stringify({ event: "private_api_error", name: error instanceof Error ? error.name : "unknown" }));
    return fail(500, "INTERNAL_ERROR", "Não foi possível concluir a solicitação.");
  }
}
