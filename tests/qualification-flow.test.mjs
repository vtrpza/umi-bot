import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// allow: SIZE_OK — executable Worker/D1/Queue fixture kept together so automated and manual QA cannot drift.

function d1Database(sqlite) {
  function statement(sql) {
    let values = [];
    return {
      bind(...nextValues) {
        values = nextValues;
        return this;
      },
      async first(column) {
        const row = sqlite.prepare(sql).get(...values);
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
      for (const prepared of statements) results.push(await prepared.run());
      return results;
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 0, duration: 0 };
    },
    withSession() { return db; },
  };
  return db;
}

async function migratedDatabase() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) {
    const migration = await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8");
    sqlite.exec(migration.replaceAll("--> statement-breakpoint", ""));
  }
  return { sqlite, d1: d1Database(sqlite) };
}

async function builtWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("qualification-test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

function environment(db) {
  return {
    DB: db,
    APP_BASE_URL: "http://localhost",
    OPENAI_API_KEY: "openai-test-key",
    UMI_SIGNING_SECRET: "test-signing-secret-with-more-than-32-characters",
    WHATSAPP_PROVIDER: "meta", META_GRAPH_VERSION: "v21.0", META_SYSTEM_USER_TOKEN: "meta-test-token",
  };
}

function delivery(body) {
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

function seed(sqlite) {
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

function snapshot(sqlite) {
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

test("Queue persiste a qualificação collecting e torna o replay inerte", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  const calls = { moderation: 0, responses: 0, graph: 0, escaped: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/moderations")) {
      calls.moderation += 1;
      return Response.json({ results: [{ flagged: false }] });
    }
    if (url.endsWith("/responses")) {
      calls.responses += 1;
      return Response.json({
        output_text: JSON.stringify({
          action: "reply",
          replyText: "Qual serviço você precisa?",
          reasonCode: "collect_service",
          qualificationStage: "collecting",
          capturedAnswers: [{ questionId: "q1", value: "Manutenção" }],
          summary: "Synthetic lead requested maintenance.",
          productIds: [],
          replyAsAudio: false,
        }),
        usage: { input_tokens: 12, output_tokens: 5 },
      });
    }
    if (/^https:\/\/graph\.facebook\.com\/v21\.0\/100000000002\/messages$/.test(url)) {
      calls.graph += 1;
      return Response.json({ messages: [{ id: "wamid.outbound.fixture" }] });
    }
    calls.escaped += 1;
    throw new Error(`Unexpected HTTP target: ${url}`);
  };

  try {
    const worker = await builtWorker();
    const first = delivery(event);
    await worker.queue(first.batch, environment(d1));
    assert.deepEqual(first.counters, { ack: 1, retry: 0 });
    assert.deepEqual(calls, { moderation: 2, responses: 1, graph: 1, escaped: 0 });
    const afterFirst = snapshot(sqlite);
    assert.deepEqual(afterFirst, {
      inbound: 1,
      outbound: 1,
      persistedDecisions: 1,
      lead: { count: 1, stage: "collecting", answerCount: 1 },
      sent: 1,
      webhook: { status: "processed", attempts: 1 },
      usage: { ai_replies: 1, input_tokens: 12, output_tokens: 5, meta_messages: 1 },
      usageMarkers: 1,
      audits: 4,
    });

    const replay = delivery(event);
    await worker.queue(replay.batch, environment(d1));
    assert.deepEqual(replay.counters, { ack: 1, retry: 0 });
    assert.deepEqual(calls, { moderation: 2, responses: 1, graph: 1, escaped: 0 });
    assert.deepEqual(snapshot(sqlite), afterFirst);
    if (process.env.UMI_QUALIFICATION_QA === "1") {
      console.log(JSON.stringify({ scenario: "happy-replay", happy: afterFirst, first: first.counters, calls, replay: replay.counters }));
    }
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

test("Queue reconhece evento malformado sem efeitos ou retry", async () => {
  const { sqlite, d1 } = await migratedDatabase();
  try {
    const worker = await builtWorker();
    const malformed = delivery({ provider: "meta", kind: "invalid" });
    await worker.queue(malformed.batch, environment(d1));
    assert.deepEqual(malformed.counters, { ack: 1, retry: 0 });
    const webhookRows = sqlite.prepare("SELECT count(*) AS count FROM webhook_events").get().count;
    assert.equal(webhookRows, 0);
    if (process.env.UMI_QUALIFICATION_QA === "1") {
      console.log(JSON.stringify({ scenario: "malformed", counters: malformed.counters, webhookRows }));
    }
  } finally {
    sqlite.close();
  }
});

test("Queue marca dependência ausente para retry sem sucesso parcial", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  sqlite.prepare("DELETE FROM messages WHERE id = 'inbound-fixture'").run();
  const originalFetch = globalThis.fetch;
  let escaped = 0;
  globalThis.fetch = async () => {
    escaped += 1;
    throw new Error("A dependência ausente não deve alcançar HTTP.");
  };
  try {
    const worker = await builtWorker();
    const failed = delivery(event);
    await worker.queue(failed.batch, environment(d1));
    assert.deepEqual(failed.counters, { ack: 0, retry: 1 });
    assert.deepEqual(
      { ...sqlite.prepare("SELECT status, attempts, error_code FROM webhook_events WHERE id = 'webhook-fixture'").get() },
      { status: "failed", attempts: 1, error_code: "Error" },
    );
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM lead_records").get().count, 0);
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM messages WHERE direction = 'outbound'").get().count, 0);
    assert.equal(escaped, 0);
    if (process.env.UMI_QUALIFICATION_QA === "1") {
      console.log(JSON.stringify({ scenario: "dependency-retry", counters: failed.counters, escaped, status: "failed" }));
    }
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});
