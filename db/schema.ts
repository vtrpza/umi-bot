import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const nowMs = sql`(unixepoch() * 1000)`;

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .default(nowMs),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    token: text("token").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("session_token_unique").on(table.token),
    index("session_user_id_idx").on(table.userId),
    index("session_expires_at_idx").on(table.expiresAt),
  ]
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", {
      mode: "timestamp_ms",
    }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", {
      mode: "timestamp_ms",
    }),
    scope: text("scope"),
    idToken: text("id_token"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("account_provider_account_unique").on(
      table.providerId,
      table.accountId
    ),
    index("account_user_id_idx").on(table.userId),
  ]
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)]
);

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").notNull().default("trial_pending"),
    planCode: text("plan_code").notNull().default("trial"),
    trialStartsAt: integer("trial_starts_at", { mode: "timestamp_ms" }),
    trialEndsAt: integer("trial_ends_at", { mode: "timestamp_ms" }),
    exportUntil: integer("export_until", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("workspaces_owner_id_unique").on(table.ownerId),
    check(
      "workspaces_status_check",
      sql`${table.status} in ('trial_pending', 'trialing', 'active', 'past_due', 'suspended', 'canceled', 'export_only')`
    ),
    check(
      "workspaces_plan_code_check",
      sql`${table.planCode} in ('trial', 'essential', 'pro', 'scale')`
    ),
  ]
);

export const bots = sqliteTable(
  "bots",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull().default("Umi"),
    companyName: text("company_name").notNull().default(""),
    businessDescription: text("business_description").notNull().default(""),
    offeringType: text("offering_type", {
      enum: ["services", "products", "both"],
    }),
    tone: text("tone").notNull().default("acolhedor"),
    instructions: text("instructions").notNull().default(""),
    qualificationQuestionsJson: text("qualification_questions_json", {
      mode: "json",
    })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    privacyUrl: text("privacy_url"),
    vectorStoreId: text("vector_store_id"),
    status: text("status").notNull().default("draft"),
    onboardedAt: integer("onboarded_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("bots_workspace_id_unique").on(table.workspaceId),
    uniqueIndex("bots_workspace_id_id_unique").on(table.workspaceId, table.id),
    uniqueIndex("bots_vector_store_id_unique").on(table.vectorStoreId),
    check(
      "bots_status_check",
      sql`${table.status} in ('draft', 'active', 'paused')`
    ),
    check(
      "bots_offering_type_check",
      sql`${table.offeringType} is null or ${table.offeringType} in ('services', 'products', 'both')`
    ),
  ]
);

export const knowledgeFiles = sqliteTable(
  "knowledge_files",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    botId: text("bot_id").notNull(),
    openaiFileId: text("openai_file_id").notNull(),
    name: text("name").notNull(),
    mediaType: text("media_type").notNull(),
    bytes: integer("bytes").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.botId],
      foreignColumns: [bots.workspaceId, bots.id],
      name: "knowledge_files_workspace_bot_fk",
    }).onDelete("cascade"),
    uniqueIndex("knowledge_files_openai_file_id_unique").on(
      table.openaiFileId
    ),
    index("knowledge_files_workspace_bot_status_idx").on(
      table.workspaceId,
      table.botId,
      table.status
    ),
    check("knowledge_files_bytes_check", sql`${table.bytes} >= 0`),
    check(
      "knowledge_files_status_check",
      sql`${table.status} in ('pending', 'ready', 'failed')`
    ),
  ]
);

export const products = sqliteTable(
  "products",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sku: text("sku"),
    name: text("name").notNull(),
    description: text("description"),
    priceCents: integer("price_cents").notNull(),
    currency: text("currency").notNull().default("BRL"),
    optionsJson: text("options_json", { mode: "json" }).$type<string[]>(),
    available: integer("available", { mode: "boolean" })
      .notNull()
      .default(true),
    imageKey: text("image_key").notNull(),
    imageMediaType: text("image_media_type").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("products_workspace_sku_unique").on(
      table.workspaceId,
      table.sku
    ),
    index("products_workspace_available_updated_idx").on(
      table.workspaceId,
      table.available,
      table.updatedAt
    ),
    index("products_workspace_name_idx").on(table.workspaceId, table.name),
    check("products_name_check", sql`length(trim(${table.name})) > 0`),
    check(
      "products_sku_check",
      sql`${table.sku} is null or length(trim(${table.sku})) > 0`
    ),
    check("products_price_cents_check", sql`${table.priceCents} >= 0`),
    check("products_currency_check", sql`${table.currency} = 'BRL'`),
    check(
      "products_options_json_check",
      sql`${table.optionsJson} is null or json_valid(${table.optionsJson})`
    ),
    check("products_available_check", sql`${table.available} in (0, 1)`),
    check(
      "products_image_check",
      sql`length(trim(${table.imageKey})) > 0 and ${table.imageMediaType} like 'image/%'`
    ),
  ]
);

export const whatsappConnections = sqliteTable(
  "whatsapp_connections",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    wabaId: text("waba_id").notNull(),
    phoneNumberId: text("phone_number_id").notNull(),
    displayPhone: text("display_phone").notNull(),
    provider: text("provider").notNull().default("meta"),
    status: text("status").notNull().default("pending"),
    lastWebhookAt: integer("last_webhook_at", { mode: "timestamp_ms" }),
    connectedAt: integer("connected_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("whatsapp_connections_workspace_id_unique").on(
      table.workspaceId
    ),
    uniqueIndex("whatsapp_connections_waba_id_unique").on(table.wabaId),
    uniqueIndex("whatsapp_connections_phone_number_id_unique").on(
      table.phoneNumberId
    ),
    check(
      "whatsapp_connections_provider_check",
      sql`${table.provider} in ('meta', 'baileys')`
    ),
    check(
      "whatsapp_connections_status_check",
      sql`${table.status} in ('pending', 'connected', 'disconnected', 'failed')`
    ),
  ]
);

export const conversations = sqliteTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    waContactId: text("wa_contact_id").notNull(),
    contactName: text("contact_name"),
    mode: text("mode").notNull().default("bot"),
    optInSource: text("opt_in_source"),
    optInPurpose: text("opt_in_purpose"),
    optInVersion: text("opt_in_version"),
    optInAt: integer("opt_in_at", { mode: "timestamp_ms" }),
    optedOutAt: integer("opted_out_at", { mode: "timestamp_ms" }),
    consentProviderTimestamp: integer("consent_provider_timestamp", {
      mode: "timestamp_ms",
    }),
    consentMessageCreatedAt: integer("consent_message_created_at", {
      mode: "timestamp_ms",
    }),
    disclosureSentAt: integer("disclosure_sent_at", { mode: "timestamp_ms" }),
    audioDisclosureSentAt: integer("audio_disclosure_sent_at", {
      mode: "timestamp_ms",
    }),
    lastInboundAt: integer("last_inbound_at", { mode: "timestamp_ms" }),
    windowExpiresAt: integer("window_expires_at", { mode: "timestamp_ms" }),
    lastReadAt: integer("last_read_at", { mode: "timestamp_ms" }),
    handoffReason: text("handoff_reason"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("conversations_workspace_contact_unique").on(
      table.workspaceId,
      table.waContactId
    ),
    uniqueIndex("conversations_workspace_id_id_unique").on(
      table.workspaceId,
      table.id
    ),
    index("conversations_workspace_mode_last_inbound_idx").on(
      table.workspaceId,
      table.mode,
      table.lastInboundAt
    ),
    check(
      "conversations_mode_check",
      sql`${table.mode} in ('bot', 'human', 'closed')`
    ),
  ]
);

export const messages = sqliteTable(
  "messages",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    metaMessageId: text("meta_message_id"),
    providerMediaId: text("provider_media_id"),
    providerMediaSha256: text("provider_media_sha256"),
    mediaKey: text("media_key"),
    mediaType: text("media_type"),
    direction: text("direction").notNull(),
    type: text("type").notNull().default("text"),
    body: text("body"),
    status: text("status").notNull(),
    providerTimestamp: integer("provider_timestamp", {
      mode: "timestamp_ms",
    }),
    contentExpiresAt: integer("content_expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversations.workspaceId, conversations.id],
      name: "messages_workspace_conversation_fk",
    }).onDelete("cascade"),
    uniqueIndex("messages_meta_message_id_unique").on(table.metaMessageId),
    index("messages_workspace_conversation_created_idx").on(
      table.workspaceId,
      table.conversationId,
      table.createdAt
    ),
    check(
      "messages_direction_check",
      sql`${table.direction} in ('inbound', 'outbound')`
    ),
    check(
      "messages_type_check",
      sql`${table.type} in ('text', 'image', 'audio', 'template', 'unsupported')`
    ),
    check(
      "messages_status_check",
      sql`${table.status} in ('received', 'pending', 'sent', 'delivered', 'read', 'failed', 'send_unknown', 'ignored')`
    ),
  ]
);

export const leadRecords = sqliteTable(
  "lead_records",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    conversationId: text("conversation_id").notNull(),
    stage: text("stage").notNull().default("new"),
    answers: text("answers", { mode: "json" })
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'`),
    summary: text("summary"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    foreignKey({
      columns: [table.workspaceId, table.conversationId],
      foreignColumns: [conversations.workspaceId, conversations.id],
      name: "lead_records_workspace_conversation_fk",
    }).onDelete("cascade"),
    uniqueIndex("lead_records_workspace_conversation_unique").on(
      table.workspaceId,
      table.conversationId
    ),
    check(
      "lead_records_stage_check",
      sql`${table.stage} in ('new', 'collecting', 'qualified', 'handoff', 'ready')`
    ),
  ]
);

export const messageTemplates = sqliteTable(
  "message_templates",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    metaTemplateId: text("meta_template_id"),
    name: text("name").notNull(),
    language: text("language").notNull().default("pt_BR"),
    category: text("category").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("message_templates_workspace_name_language_unique").on(
      table.workspaceId,
      table.name,
      table.language
    ),
    uniqueIndex("message_templates_meta_template_id_unique").on(
      table.metaTemplateId
    ),
    index("message_templates_workspace_status_idx").on(
      table.workspaceId,
      table.status
    ),
    check(
      "message_templates_category_check",
      sql`${table.category} in ('utility', 'authentication', 'marketing')`
    ),
    check(
      "message_templates_status_check",
      sql`${table.status} in ('pending', 'approved', 'rejected', 'paused', 'disabled')`
    ),
  ]
);

export const billingAccounts = sqliteTable(
  "billing_accounts",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    asaasCustomerId: text("asaas_customer_id"),
    asaasSubscriptionId: text("asaas_subscription_id"),
    checkoutSessionId: text("checkout_session_id"),
    planCode: text("plan_code").notNull(),
    billingCycle: text("billing_cycle").notNull(),
    status: text("status").notNull().default("pending"),
    currentPeriodEnd: integer("current_period_end", {
      mode: "timestamp_ms",
    }),
    graceEndsAt: integer("grace_ends_at", { mode: "timestamp_ms" }),
    canceledAt: integer("canceled_at", { mode: "timestamp_ms" }),
    providerUpdatedAt: integer("provider_updated_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("billing_accounts_workspace_id_unique").on(table.workspaceId),
    uniqueIndex("billing_accounts_asaas_customer_id_unique").on(
      table.asaasCustomerId
    ),
    uniqueIndex("billing_accounts_asaas_subscription_id_unique").on(
      table.asaasSubscriptionId
    ),
    uniqueIndex("billing_accounts_checkout_session_id_unique").on(
      table.checkoutSessionId
    ),
    check(
      "billing_accounts_plan_code_check",
      sql`${table.planCode} in ('essential', 'pro', 'scale')`
    ),
    check(
      "billing_accounts_cycle_check",
      sql`${table.billingCycle} in ('monthly', 'annual')`
    ),
    check(
      "billing_accounts_status_check",
      sql`${table.status} in ('pending', 'active', 'past_due', 'suspended', 'canceled', 'refunded', 'chargeback')`
    ),
  ]
);

export const checkoutSessions = sqliteTable(
  "checkout_sessions",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    asaasCheckoutId: text("asaas_checkout_id"),
    externalReference: text("external_reference").notNull(),
    planCode: text("plan_code").notNull(),
    billingCycle: text("billing_cycle").notNull(),
    checkoutUrl: text("checkout_url"),
    status: text("status").notNull().default("pending"),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("checkout_sessions_asaas_checkout_id_unique").on(
      table.asaasCheckoutId
    ),
    uniqueIndex("checkout_sessions_external_reference_unique").on(
      table.externalReference
    ),
    uniqueIndex("checkout_sessions_workspace_pending_unique")
      .on(table.workspaceId)
      .where(sql`${table.status} = 'pending'`),
    index("checkout_sessions_workspace_status_idx").on(
      table.workspaceId,
      table.status
    ),
    check(
      "checkout_sessions_plan_code_check",
      sql`${table.planCode} in ('essential', 'pro', 'scale')`
    ),
    check(
      "checkout_sessions_cycle_check",
      sql`${table.billingCycle} in ('monthly', 'annual')`
    ),
    check(
      "checkout_sessions_status_check",
      sql`${table.status} in ('pending', 'paid', 'expired', 'canceled', 'failed')`
    ),
  ]
);

export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    provider: text("provider").notNull(),
    eventId: text("event_id").notNull(),
    kind: text("kind").notNull(),
    entityId: text("entity_id").notNull(),
    status: text("status").notNull().default("received"),
    attempts: integer("attempts").notNull().default(0),
    errorCode: text("error_code"),
    resultJson: text("result_json", { mode: "json" }).$type<Record<string, unknown>>(),
    resultExpiresAt: integer("result_expires_at", { mode: "timestamp_ms" }),
    receivedAt: integer("received_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
    processedAt: integer("processed_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    uniqueIndex("webhook_events_provider_event_unique").on(
      table.provider,
      table.eventId
    ),
    index("webhook_events_status_received_idx").on(
      table.status,
      table.receivedAt
    ),
    index("webhook_events_workspace_idx").on(table.workspaceId),
    check(
      "webhook_events_provider_check",
      sql`${table.provider} in ('meta', 'baileys', 'asaas')`
    ),
    check(
      "webhook_events_status_check",
      sql`${table.status} in ('received', 'queued', 'processing', 'processed', 'failed')`
    ),
    check("webhook_events_attempts_check", sql`${table.attempts} >= 0`),
  ]
);

export const usageMonthly = sqliteTable(
  "usage_monthly",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    aiReplies: integer("ai_replies").notNull().default(0),
    testReplies: integer("test_replies").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    fileSearchCalls: integer("file_search_calls").notNull().default(0),
    metaMessages: integer("meta_messages").notNull().default(0),
    costMicrosUsd: integer("cost_micros_usd").notNull().default(0),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.month] }),
    check(
      "usage_monthly_month_check",
      sql`length(${table.month}) = 7 and substr(${table.month}, 5, 1) = '-'`
    ),
    check(
      "usage_monthly_nonnegative_check",
      sql`${table.aiReplies} >= 0 and ${table.testReplies} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.fileSearchCalls} >= 0 and ${table.metaMessages} >= 0 and ${table.costMicrosUsd} >= 0`
    ),
  ]
);

export const auditEvents = sqliteTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    kind: text("kind").notNull(),
    metadata: text("metadata", { mode: "json" })
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default(sql`'{}'`),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .default(nowMs),
  },
  (table) => [
    index("audit_events_workspace_created_idx").on(
      table.workspaceId,
      table.createdAt
    ),
  ]
);
