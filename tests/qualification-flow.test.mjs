import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

// allow: SIZE_OK — executable Worker/D1/Queue fixture kept together so automated and manual QA cannot drift.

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

async function migratedDatabase(hooks) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  const journal = JSON.parse(await readFile(new URL("../drizzle/meta/_journal.json", import.meta.url), "utf8"));
  for (const { tag } of journal.entries) {
    const migration = await readFile(new URL(`../drizzle/${tag}.sql`, import.meta.url), "utf8");
    sqlite.exec(migration.replaceAll("--> statement-breakpoint", ""));
  }
  return { sqlite, d1: d1Database(sqlite, hooks) };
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

function seedFollowUp(sqlite, suffix, body = "Sim, quero essa opção") {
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

function readyDecision() {
  return {
    action: "reply", replyText: "ignorado", reasonCode: "purchase_ready",
    qualificationStage: "ready", capturedAnswers: [{ questionId: "q1", value: "Manutenção" }],
    summary: "Confirmou interesse.", productIds: [], replyAsAudio: false,
  };
}

function agentResult(decision = readyDecision()) {
  return {
    decision,
    sources: [],
    model: "gpt-test",
    usage: { inputTokens: 1, outputTokens: 1, fileSearchCalls: 0, costMicrosUsd: 0 },
  };
}

function seedReadyRecovery(sqlite, event, outboundStatus, leadSaved = false) {
  const result = agentResult();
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

function recoveredReadyState(sqlite) {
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

test("Queue confirma interesse explícito com acknowledgement único e readiness monotônica", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const firstEvent = seed(sqlite);
  const decisions = [
    {
      action: "reply", replyText: "A manutenção é para qual equipamento?", reasonCode: "collect_equipment",
      qualificationStage: "collecting", capturedAnswers: [{ questionId: "q1", value: "Manutenção" }],
      summary: "Solicitou manutenção.", productIds: [], replyAsAudio: false,
    },
    {
      action: "reply", replyText: "texto que não deve ser enviado", reasonCode: "purchase_ready",
      qualificationStage: "ready", capturedAnswers: [{ questionId: "q1", value: "Manutenção industrial" }],
      summary: "Confirmou que quer avançar.", productIds: ["produto-invalido"], replyAsAudio: true,
    },
  ];
  const capturedRequests = [];
  const sentBodies = [];
  const calls = { moderation: 0, responses: 0, graph: 0 };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/moderations")) {
      calls.moderation += 1;
      return Response.json({ results: [{ flagged: false }] });
    }
    if (url.endsWith("/responses")) {
      calls.responses += 1;
      capturedRequests.push(JSON.parse(String(init?.body)));
      return Response.json({
        output_text: JSON.stringify(decisions.shift()),
        usage: { input_tokens: 12, output_tokens: 5 },
      });
    }
    if (/^https:\/\/graph\.facebook\.com\/v21\.0\/100000000002\/messages$/.test(url)) {
      calls.graph += 1;
      sentBodies.push(JSON.parse(String(init?.body)).text.body);
      return Response.json({ messages: [{ id: `wamid.outbound.${calls.graph}` }] });
    }
    throw new Error(`Unexpected HTTP target: ${url}`);
  };

  try {
    const worker = await builtWorker();
    const first = delivery(firstEvent);
    await worker.queue(first.batch, environment(d1));
    assert.deepEqual(first.counters, { ack: 1, retry: 0 });

    const readyEvent = seedFollowUp(sqlite, "ready");
    const ready = delivery(readyEvent);
    await worker.queue(ready.batch, environment(d1));
    assert.deepEqual(ready.counters, { ack: 1, retry: 0 });
    assert.match(JSON.stringify(capturedRequests[1]), /Solicitou manutenção/);
    assert.equal(sentBodies.filter((body) => body.endsWith("Perfeito! Vou chamar uma pessoa da equipe para continuar com você.")).length, 1);
    assert.deepEqual(
      { ...sqlite.prepare("SELECT stage, answers, summary FROM lead_records WHERE conversation_id = 'conversation-fixture'").get() },
      { stage: "ready", answers: JSON.stringify({ q1: "Manutenção industrial" }), summary: "Confirmou que quer avançar." },
    );
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations WHERE id = 'conversation-fixture'").get() },
      { mode: "human", handoff_reason: "purchase_ready" },
    );
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'").get().count, 1);
    assert.deepEqual(calls, { moderation: 4, responses: 2, graph: 2 });

    const replay = delivery(readyEvent);
    await worker.queue(replay.batch, environment(d1));
    assert.deepEqual(replay.counters, { ack: 1, retry: 0 });
    assert.deepEqual(calls, { moderation: 4, responses: 2, graph: 2 });
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'").get().count, 1);
    if (process.env.UMI_QUALIFICATION_QA === "1") {
      console.log(JSON.stringify({
        scenario: "purchase-ready-sent-replay",
        acknowledgement: sentBodies.at(-1),
        lead: { ...sqlite.prepare("SELECT stage, answers, summary FROM lead_records").get() },
        conversation: { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
        calls,
        replay: replay.counters,
      }));
    }
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

for (const transport of [
  { name: "rejeitado", response: () => new Response("{}", { status: 400 }), status: "failed" },
  { name: "incerto", response: () => Response.json({ messages: [] }), status: "send_unknown" },
]) {
  test(`Queue preserva interesse confirmado quando o acknowledgement é ${transport.name}`, { concurrency: false }, async () => {
    const { sqlite, d1 } = await migratedDatabase();
    const event = seed(sqlite);
    const originalFetch = globalThis.fetch;
    let graph = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
      if (url.endsWith("/responses")) {
        return Response.json({ output_text: JSON.stringify(readyDecision()), usage: { input_tokens: 1, output_tokens: 1 } });
      }
      if (url.includes("graph.facebook.com")) {
        graph += 1;
        return transport.response();
      }
      throw new Error(`Unexpected HTTP target: ${url}`);
    };
    try {
      const worker = await builtWorker();
      const attempt = delivery(event);
      await worker.queue(attempt.batch, environment(d1));
      assert.deepEqual(attempt.counters, { ack: 1, retry: 0 });
      assert.equal(graph, 1);
      assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "ready");
      assert.deepEqual(
        { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
        { mode: "human", handoff_reason: "purchase_ready" },
      );
      assert.equal(sqlite.prepare("SELECT status FROM messages WHERE direction = 'outbound'").get().status, transport.status);
      if (process.env.UMI_QUALIFICATION_QA === "1") {
        console.log(JSON.stringify({
          scenario: `purchase-ready-${transport.name}`,
          stage: "ready",
          mode: "human",
          handoffReason: "purchase_ready",
          outboundStatus: transport.status,
          graph,
        }));
      }
    } finally {
      globalThis.fetch = originalFetch;
      sqlite.close();
    }
  });
}

for (const gate of ["stale", "blocked"]) {
  test(`Queue não promove nem faz handoff quando o turno fica ${gate}`, { concurrency: false }, async () => {
    const { sqlite, d1 } = await migratedDatabase();
    const event = seed(sqlite);
    const originalFetch = globalThis.fetch;
    let graph = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
      if (url.endsWith("/responses")) {
        if (gate === "stale") seedFollowUp(sqlite, "became-newer", "Nova mensagem concorrente");
        else sqlite.prepare("UPDATE conversations SET opted_out_at = ? WHERE id = 'conversation-fixture'").run(Date.now());
        return Response.json({ output_text: JSON.stringify(readyDecision()), usage: { input_tokens: 1, output_tokens: 1 } });
      }
      if (url.includes("graph.facebook.com")) graph += 1;
      throw new Error(`Unexpected HTTP target: ${url}`);
    };
    try {
      const worker = await builtWorker();
      const attempt = delivery(event);
      await worker.queue(attempt.batch, environment(d1));
      assert.deepEqual(attempt.counters, { ack: 1, retry: 0 });
      assert.equal(graph, 0);
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM lead_records WHERE stage = 'ready'").get().count, 0);
      assert.equal(sqlite.prepare("SELECT handoff_reason FROM conversations WHERE id = 'conversation-fixture'").get().handoff_reason, null);
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'").get().count, 0);
    } finally {
      globalThis.fetch = originalFetch;
      sqlite.close();
    }
  });
}

test("Queue recupera acknowledgement pending como send_unknown sem reenviar", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  const result = agentResult();
  sqlite.prepare(
    `UPDATE webhook_events SET status = 'failed', attempts = 1, result_json = ?, result_expires_at = ?
     WHERE event_id = ?`,
  ).run(JSON.stringify(result), Date.now() + 60_000, event.eventKey);
  sqlite.prepare(
    `INSERT INTO messages
       (id, workspace_id, conversation_id, direction, type, body, status, content_expires_at)
     VALUES ('out:inbound-fixture:purchase-ready', 'workspace-fixture', 'conversation-fixture',
       'outbound', 'text', 'Perfeito! Vou chamar uma pessoa da equipe para continuar com você.', 'pending', ?)`,
  ).run(Date.now() + 60_000);
  const originalFetch = globalThis.fetch;
  let escaped = 0;
  globalThis.fetch = async () => {
    escaped += 1;
    throw new Error("Retry recuperado não deve acessar HTTP");
  };
  try {
    const worker = await builtWorker();
    const retry = delivery(event);
    await worker.queue(retry.batch, environment(d1));
    assert.deepEqual(retry.counters, { ack: 1, retry: 0 });
    assert.equal(escaped, 0);
    assert.equal(sqlite.prepare("SELECT status FROM messages WHERE id = 'out:inbound-fixture:purchase-ready'").get().status, "send_unknown");
    assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "ready");
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
      { mode: "human", handoff_reason: "purchase_ready" },
    );
    if (process.env.UMI_QUALIFICATION_QA === "1") {
      console.log(JSON.stringify({
        scenario: "purchase-ready-pending-recovery",
        outboundStatus: "send_unknown",
        stage: "ready",
        mode: "human",
        handoffReason: "purchase_ready",
        externalCalls: escaped,
      }));
    }
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

for (const checkpoint of [
  { status: "sent", leadSaved: false, scenario: "sent" },
  { status: "failed", leadSaved: false, scenario: "failed" },
  { status: "send_unknown", leadSaved: false, scenario: "send_unknown" },
  { status: "sent", leadSaved: true, scenario: "post-save" },
]) {
  test(`Queue retoma crash no checkpoint ${checkpoint.scenario} sem modelo nem reenvio`, { concurrency: false }, async () => {
    const { sqlite, d1 } = await migratedDatabase();
    const event = seed(sqlite);
    seedReadyRecovery(sqlite, event, checkpoint.status, checkpoint.leadSaved);
    const originalFetch = globalThis.fetch;
    let externalCalls = 0;
    globalThis.fetch = async () => {
      externalCalls += 1;
      throw new Error("Recuperação persistida não deve acessar HTTP");
    };
    try {
      const worker = await builtWorker();
      const retry = delivery(event);
      await worker.queue(retry.batch, environment(d1));
      assert.deepEqual(retry.counters, { ack: 1, retry: 0 });
      assert.equal(externalCalls, 0);
      const afterRetry = recoveredReadyState(sqlite);
      assert.deepEqual(afterRetry, {
        outboundStatus: checkpoint.status,
        lead: {
          stage: "ready",
          answers: JSON.stringify({ q1: "Manutenção" }),
          summary: "Confirmou interesse.",
        },
        conversation: { mode: "human", handoff_reason: "purchase_ready" },
        handoffAudits: 1,
      });

      const replay = delivery(event);
      await worker.queue(replay.batch, environment(d1));
      assert.deepEqual(replay.counters, { ack: 1, retry: 0 });
      assert.equal(externalCalls, 0);
      assert.deepEqual(recoveredReadyState(sqlite), afterRetry);
      if (process.env.UMI_QUALIFICATION_QA === "1") {
        console.log(JSON.stringify({
          scenario: `purchase-ready-${checkpoint.scenario}-crash-recovery`,
          ...afterRetry,
          externalCalls,
          retry: retry.counters,
          replay: replay.counters,
        }));
      }
    } finally {
      globalThis.fetch = originalFetch;
      sqlite.close();
    }
  });
}

for (const checkpoint of [
  { status: "sent", leadSaved: false, scenario: "sent" },
  { status: "failed", leadSaved: false, scenario: "failed" },
  { status: "send_unknown", leadSaved: false, scenario: "send_unknown" },
  { status: "sent", leadSaved: true, scenario: "post-save" },
]) {
  test(`Queue serializa opt-out concorrente contra recovery ${checkpoint.scenario}`, { concurrency: false }, async () => {
    let optOutCommits = 0;
    const { sqlite, d1 } = await migratedDatabase({
      afterFirst(sql) {
        if (optOutCommits || !sql.includes("SELECT mode, opted_out_at FROM conversations")) return;
        sqlite.exec(`
          BEGIN;
          UPDATE conversations SET opted_out_at = 2000, mode = 'closed', handoff_reason = NULL
            WHERE id = 'conversation-fixture';
          INSERT INTO audit_events (id, workspace_id, kind, metadata)
            VALUES ('opt-out-race', 'workspace-fixture', 'conversation.opted_out', '{}');
          COMMIT;
        `);
        optOutCommits += 1;
      },
    });
    const event = seed(sqlite);
    seedReadyRecovery(sqlite, event, checkpoint.status, checkpoint.leadSaved);
    const usageBefore = { ...sqlite.prepare(
      "SELECT ai_replies, input_tokens, output_tokens, file_search_calls, cost_micros_usd, meta_messages FROM usage_monthly",
    ).get() };
    const auditsBefore = sqlite.prepare("SELECT count(*) AS count FROM audit_events").get().count;
    const originalFetch = globalThis.fetch;
    let externalCalls = 0;
    globalThis.fetch = async () => {
      externalCalls += 1;
      throw new Error("Recuperação após opt-out não deve acessar HTTP");
    };
    try {
      const worker = await builtWorker();
      const retry = delivery(event);
      await worker.queue(retry.batch, environment(d1));
      assert.deepEqual(retry.counters, { ack: 1, retry: 0 });
      assert.equal(optOutCommits, 1);
      assert.equal(externalCalls, 0);
      assert.deepEqual(
        { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations WHERE id = 'conversation-fixture'").get() },
        { mode: "closed", handoff_reason: null },
      );
      assert.equal(
        sqlite.prepare(
          `SELECT count(*) AS count FROM lead_records l JOIN conversations c
             ON c.id = l.conversation_id AND c.workspace_id = l.workspace_id
           WHERE l.stage = 'ready' AND c.opted_out_at IS NULL`,
        ).get().count,
        0,
      );
      assert.equal(
        sqlite.prepare("SELECT count(*) AS count FROM lead_records WHERE stage = 'ready'").get().count,
        checkpoint.leadSaved ? 1 : 0,
      );
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'").get().count, 0);
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE id LIKE 'usage-openai:%'").get().count, 0);
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events").get().count - auditsBefore, 1);
      assert.deepEqual(
        { ...sqlite.prepare(
          "SELECT ai_replies, input_tokens, output_tokens, file_search_calls, cost_micros_usd, meta_messages FROM usage_monthly",
        ).get() },
        usageBefore,
      );
      assert.equal(sqlite.prepare("SELECT status FROM messages WHERE id = 'inbound-fixture'").get().status, "ignored");
      const afterRetry = {
        outbound: sqlite.prepare(
          "SELECT status FROM messages WHERE id = 'out:inbound-fixture:purchase-ready'",
        ).get().status,
        webhook: { ...sqlite.prepare("SELECT status, attempts FROM webhook_events WHERE id = 'webhook-fixture'").get() },
      };
      assert.deepEqual(afterRetry, { outbound: checkpoint.status, webhook: { status: "processed", attempts: 2 } });

      const replay = delivery(event);
      await worker.queue(replay.batch, environment(d1));
      assert.deepEqual(replay.counters, { ack: 1, retry: 0 });
      assert.equal(externalCalls, 0);
      assert.deepEqual(
        {
          outbound: sqlite.prepare(
            "SELECT status FROM messages WHERE id = 'out:inbound-fixture:purchase-ready'",
          ).get().status,
          webhook: { ...sqlite.prepare("SELECT status, attempts FROM webhook_events WHERE id = 'webhook-fixture'").get() },
        },
        afterRetry,
      );
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events").get().count - auditsBefore, 1);
      if (process.env.UMI_QUALIFICATION_QA === "1") {
        console.log(JSON.stringify({
          scenario: `purchase-ready-${checkpoint.scenario}-opt-out-race`,
          optOutCommits,
          externalCalls,
          visibleReady: 0,
          storedReady: checkpoint.leadSaved ? 1 : 0,
          conversation: { mode: "closed", handoffReason: null },
          auditDelta: 1,
          usageDelta: 0,
          retry: retry.counters,
          replay: replay.counters,
          ...afterRetry,
        }));
      }
    } finally {
      globalThis.fetch = originalFetch;
      sqlite.close();
    }
  });
}

test("Queue mascara readiness quando o opt-out vence depois da transição", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const readyEvent = seed(sqlite);
  seedReadyRecovery(sqlite, readyEvent, "sent");
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => {
    externalCalls += 1;
    throw new Error("Transições recuperadas não devem acessar HTTP");
  };
  try {
    const worker = await builtWorker();
    const readiness = delivery(readyEvent);
    await worker.queue(readiness.batch, environment(d1));
    assert.deepEqual(readiness.counters, { ack: 1, retry: 0 });
    assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "ready");
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
      { mode: "human", handoff_reason: "purchase_ready" },
    );

    const optOutEvent = seedFollowUp(sqlite, "after-ready", "SAIR");
    const optOut = delivery(optOutEvent);
    await worker.queue(optOut.batch, environment(d1));
    assert.deepEqual(optOut.counters, { ack: 1, retry: 0 });
    assert.equal(externalCalls, 0);
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
      { mode: "closed", handoff_reason: "purchase_ready" },
    );
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM lead_records WHERE stage = 'ready'").get().count, 1);
    assert.equal(
      sqlite.prepare(
        `SELECT count(*) AS count FROM lead_records l JOIN conversations c
           ON c.id = l.conversation_id AND c.workspace_id = l.workspace_id
         WHERE l.stage = 'ready' AND c.opted_out_at IS NULL`,
      ).get().count,
      0,
    );
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.auto_handoff'").get().count, 1);
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE kind = 'conversation.opted_out'").get().count, 1);
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

test("Queue nunca rebaixa ready em decisão ou handoff posterior", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const firstEvent = seed(sqlite);
  sqlite.prepare(
    `INSERT INTO lead_records (id, workspace_id, conversation_id, stage, answers, summary)
     VALUES ('lead-ready', 'workspace-fixture', 'conversation-fixture', 'ready', '{}', 'Já confirmou.')`,
  ).run();
  const decisions = [{
    action: "reply", replyText: "Posso ajudar em algo mais?", reasonCode: "follow_up",
    qualificationStage: "qualified", capturedAnswers: [], summary: "Atualizado.", productIds: [], replyAsAudio: false,
  }];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
    if (url.endsWith("/responses")) return Response.json({ output_text: JSON.stringify(decisions.shift()), usage: { input_tokens: 1, output_tokens: 1 } });
    if (url.includes("graph.facebook.com")) return Response.json({ messages: [{ id: "wamid.outbound.later" }] });
    throw new Error(`Unexpected HTTP target: ${url}`);
  };
  try {
    const worker = await builtWorker();
    const later = delivery(firstEvent);
    await worker.queue(later.batch, environment(d1));
    assert.deepEqual(later.counters, { ack: 1, retry: 0 });
    assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "ready");

    sqlite.prepare("UPDATE conversations SET mode = 'bot', handoff_reason = NULL WHERE id = 'conversation-fixture'").run();
    const humanEvent = seedFollowUp(sqlite, "human", "HUMANO");
    const human = delivery(humanEvent);
    await worker.queue(human.batch, environment(d1));
    assert.deepEqual(human.counters, { ack: 1, retry: 0 });
    assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "ready");
    assert.equal(sqlite.prepare("SELECT handoff_reason FROM conversations").get().handoff_reason, "human_requested");
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

test("Queue mantém confirmação ambígua fora de ready", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  sqlite.prepare("UPDATE messages SET body = 'sim' WHERE id = 'inbound-fixture'").run();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
    if (url.endsWith("/responses")) {
      return Response.json({
        output_text: JSON.stringify({
          action: "reply", replyText: "Você quer avançar com esta opção?", reasonCode: "clarify_next_step",
          qualificationStage: "collecting", capturedAnswers: [], summary: "Confirmação ambígua.",
          productIds: [], replyAsAudio: false,
        }),
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    }
    if (url.includes("graph.facebook.com")) return Response.json({ messages: [{ id: "wamid.outbound.ambiguous" }] });
    throw new Error(`Unexpected HTTP target: ${url}`);
  };
  try {
    const worker = await builtWorker();
    const attempt = delivery(event);
    await worker.queue(attempt.batch, environment(d1));
    assert.deepEqual(attempt.counters, { ack: 1, retry: 0 });
    assert.equal(sqlite.prepare("SELECT stage FROM lead_records").get().stage, "collecting");
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
      { mode: "bot", handoff_reason: null },
    );
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});

test("Queue encerra falha persistente do modelo sem promover ready", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/moderations")) return Response.json({ results: [{ flagged: false }] });
    if (url.endsWith("/responses")) return new Response("{}", { status: 500 });
    throw new Error(`Unexpected HTTP target: ${url}`);
  };
  try {
    const worker = await builtWorker();
    const first = delivery(event);
    await worker.queue(first.batch, environment(d1));
    assert.deepEqual(first.counters, { ack: 0, retry: 1 });
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM lead_records WHERE stage = 'ready'").get().count, 0);

    const second = delivery(event);
    await worker.queue(second.batch, environment(d1));
    assert.deepEqual(second.counters, { ack: 1, retry: 0 });
    assert.equal(sqlite.prepare("SELECT count(*) AS count FROM lead_records WHERE stage = 'ready'").get().count, 0);
    assert.deepEqual(
      { ...sqlite.prepare("SELECT mode, handoff_reason FROM conversations").get() },
      { mode: "human", handoff_reason: "integration_failed" },
    );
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
