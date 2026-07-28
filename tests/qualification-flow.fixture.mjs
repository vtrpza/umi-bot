import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";


function d1Database(sqlite, hooks = {}) {
  function statement(sql) {
    let values = [];
    return {
      bind(...nextValues) {
        values = nextValues;
        return this;
      },
      async first(column) {
        const row = sqlite.prepare(sql).get(...values);
        await hooks.afterFirst?.(sql);
        if (!row) return null;
        return column ? row[column] ?? null : { ...row };
      },
      async all() {
        return { results: sqlite.prepare(sql).all(...values).map((row) => ({ ...row })), success: true, meta: {} };
      },
      async run() {
        const result = sqlite.prepare(sql).run(...values);
        return { results: [], success: true, meta: { changes: Number(result.changes) } };
      },
      async raw() {
        return sqlite.prepare(sql).all(...values).map((row) => Object.values(row));
      },
    };
  }
  const db = {
    prepare(sql) { return statement(sql); },
    async batch(statements) {
      const results = [];
      sqlite.exec("BEGIN");
      try {
        for (const prepared of statements) results.push(await prepared.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    withSession() { return db; },
  };
  return db;
}

export async function migratedDatabase(hooks) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) {
    const migration = await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8");
    sqlite.exec(migration.replaceAll("--> statement-breakpoint", ""));
  }
  return { sqlite, d1: d1Database(sqlite, hooks) };
}

export async function builtWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("qualification-test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

export function environment(db) {
  return {
    DB: db,
    APP_BASE_URL: "http://localhost",
    OPENAI_API_KEY: "openai-test-key",
    UMI_SIGNING_SECRET: "test-signing-secret-with-more-than-32-characters",
    WHATSAPP_PROVIDER: "meta", META_GRAPH_VERSION: "v21.0", META_SYSTEM_USER_TOKEN: "meta-test-token",
  };
}

export function delivery(body) {
  const counters = { ack: 0, retry: 0 };
  return {
    batch: {
      queue: "integration-events",
      messages: [{
        body,
        ack() { counters.ack += 1; },
        retry() { counters.retry += 1; },
      }],
    },
    counters,
  };
}

export function seed(sqlite) {
  const now = Date.now();
  const contact = "5511000000000";
  sqlite.exec(`
    INSERT INTO user (id, name, email, email_verified)
      VALUES ('user-fixture', 'Fixture User', 'fixture@example.test', 1);
    INSERT INTO workspaces (id, owner_id, name, status, plan_code)
      VALUES ('workspace-fixture', 'user-fixture', 'Fixture Workspace', 'active', 'essential');
    INSERT INTO bots
      (id, workspace_id, name, company_name, business_description, qualification_questions_json,
       status, offering_type, onboarded_at)
      VALUES ('bot-fixture', 'workspace-fixture', 'Umi Fixture', 'Fixture Company',
       'Synthetic maintenance service.', '["Qual serviço você precisa?"]', 'active', 'services', ${now});
    INSERT INTO knowledge_files
      (id, workspace_id, bot_id, openai_file_id, name, media_type, bytes, status)
      VALUES ('knowledge-fixture', 'workspace-fixture', 'bot-fixture', 'file-fixture',
       'fixture.txt', 'text/plain', 10, 'ready');
    INSERT INTO whatsapp_connections
      (id, workspace_id, waba_id, phone_number_id, display_phone, provider, status, connected_at)
      VALUES ('connection-fixture', 'workspace-fixture', '100000000001', '100000000002',
       '+55 11 0000-0000', 'meta', 'connected', ${now});
    INSERT INTO conversations
      (id, workspace_id, wa_contact_id, contact_name, mode, last_inbound_at, window_expires_at)
      VALUES ('conversation-fixture', 'workspace-fixture', '${contact}', 'Synthetic Contact',
       'bot', ${now}, ${now + 86_400_000});
    INSERT INTO messages
      (id, workspace_id, conversation_id, meta_message_id, direction, type, body, status,
       provider_timestamp, content_expires_at, created_at, updated_at)
      VALUES ('inbound-fixture', 'workspace-fixture', 'conversation-fixture', 'wamid.inbound.fixture',
       'inbound', 'text', 'Preciso de manutenção.', 'received', ${now}, ${now + 86_400_000}, ${now}, ${now});
    INSERT INTO webhook_events
      (id, workspace_id, provider, event_id, kind, entity_id, status, received_at, updated_at)
      VALUES ('webhook-fixture', 'workspace-fixture', 'meta', 'meta:event:fixture',
       'meta.message.received', 'wamid.inbound.fixture', 'queued', ${now}, ${now});
  `);
  return {
    provider: "meta",
    kind: "meta.message.received",
    eventKey: "meta:event:fixture",
    workspaceId: "workspace-fixture",
    entityId: "wamid.inbound.fixture",
    receivedAt: new Date(now).toISOString(),
  };
}

export function snapshot(sqlite) {
  const lead = sqlite.prepare("SELECT stage, answers, summary FROM lead_records").get();
  const usage = { ...sqlite.prepare(
    "SELECT ai_replies, input_tokens, output_tokens, meta_messages FROM usage_monthly WHERE workspace_id = ?",
  ).get("workspace-fixture") };
  return {
    inbound: sqlite.prepare("SELECT count(*) AS count FROM messages WHERE direction = 'inbound'").get().count,
    outbound: sqlite.prepare("SELECT count(*) AS count FROM messages WHERE direction = 'outbound'").get().count,
    persistedDecisions: lead?.summary ? 1 : 0,
    lead: {
      count: lead ? 1 : 0,
      stage: lead?.stage ?? null,
      answerCount: lead ? Object.keys(JSON.parse(lead.answers)).length : 0,
    },
    sent: sqlite.prepare("SELECT count(*) AS count FROM messages WHERE direction = 'outbound' AND status = 'sent'").get().count,
    webhook: { ...sqlite.prepare("SELECT status, attempts FROM webhook_events WHERE id = 'webhook-fixture'").get() },
    usage,
    usageMarkers: sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE id LIKE 'usage-openai:%'").get().count,
    audits: sqlite.prepare("SELECT count(*) AS count FROM audit_events").get().count,
  };
}

export function seedFollowUp(sqlite, suffix, body = "Sim, quero essa opção") {
  const now = Date.now() + 1_000;
  const messageId = `inbound-${suffix}`;
  const providerId = `wamid.inbound.${suffix}`;
  const eventKey = `meta:event:${suffix}`;
  sqlite.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, meta_message_id, direction, type, body, status,
        provider_timestamp, content_expires_at, created_at, updated_at)
     VALUES (?1, 'workspace-fixture', 'conversation-fixture', ?2, 'inbound', 'text', ?3,
       'received', ?4, ?5, ?4, ?4)`,
  ).run(messageId, providerId, body, now, now + 86_400_000);
  sqlite.prepare(
    `INSERT INTO webhook_events
       (id, workspace_id, provider, event_id, kind, entity_id, status, received_at, updated_at)
     VALUES (?1, 'workspace-fixture', 'meta', ?2, 'meta.message.received', ?3, 'queued', ?4, ?4)`,
  ).run(`webhook-${suffix}`, eventKey, providerId, now);
  return {
    provider: "meta",
    kind: "meta.message.received",
    eventKey,
    workspaceId: "workspace-fixture",
    entityId: providerId,
    receivedAt: new Date(now).toISOString(),
  };
}

export function readyDecision() {
  return {
    action: "reply", replyText: "ignorado", reasonCode: "purchase_ready",
    qualificationStage: "ready", capturedAnswers: [{ questionId: "q1", value: "Manutenção" }],
    summary: "Confirmou interesse.", productIds: [], replyAsAudio: false,
  };
}

export function agentResult(decision = readyDecision()) {
  return {
    decision,
    sources: [],
    model: "gpt-test",
    usage: { inputTokens: 13, outputTokens: 7, fileSearchCalls: 2, costMicrosUsd: 345 },
  };
}

export function seedReadyRecovery(sqlite, event, outboundStatus, leadSaved = false) {
  const result = agentResult();
  const month = new Date().toISOString().slice(0, 7);
  sqlite.prepare(
    `INSERT INTO usage_monthly (workspace_id, month, ai_replies)
     VALUES ('workspace-fixture', ?, 1)`,
  ).run(month);
  sqlite.prepare(
    `INSERT INTO audit_events (id, workspace_id, kind, metadata)
     VALUES (?, 'workspace-fixture', 'usage.ai_reply_reserved', ?)`,
  ).run(`usage:${event.entityId}`, JSON.stringify({ month }));
  sqlite.prepare(
    `UPDATE webhook_events SET status = 'failed', attempts = 1, result_json = ?, result_expires_at = ?
     WHERE event_id = ?`,
  ).run(JSON.stringify(result), Date.now() + 60_000, event.eventKey);
  sqlite.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, direction, type, body, status, content_expires_at)
     VALUES ('out:inbound-fixture:purchase-ready', 'workspace-fixture', 'conversation-fixture',
       'outbound', 'text', 'Perfeito! Vou chamar uma pessoa da equipe para continuar com você.', ?, ?)`,
  ).run(outboundStatus, Date.now() + 60_000);
  if (leadSaved) {
    sqlite.prepare(
      `INSERT INTO lead_records (id, workspace_id, conversation_id, stage, answers, summary)
       VALUES ('lead-ready-crash', 'workspace-fixture', 'conversation-fixture', 'ready', ?, ?)`,
    ).run(JSON.stringify({ q1: "Manutenção" }), "Confirmou interesse.");
  }
}

export function recoveredReadyState(sqlite) {
  return {
    outboundStatus: sqlite.prepare(
      "SELECT status FROM messages WHERE id = 'out:inbound-fixture:purchase-ready'",
    ).get().status,
    lead: { ...sqlite.prepare(
      "SELECT stage, answers, summary FROM lead_records WHERE conversation_id = 'conversation-fixture'",
    ).get() },
    conversation: { ...sqlite.prepare(
      "SELECT mode, handoff_reason FROM conversations WHERE id = 'conversation-fixture'",
    ).get() },
    handoffAudits: sqlite.prepare(
      "SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'",
    ).get().count,
  };
}
