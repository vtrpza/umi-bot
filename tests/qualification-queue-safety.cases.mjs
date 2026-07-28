import assert from "node:assert/strict";
import test from "node:test";
import { builtWorker, delivery, environment, migratedDatabase, seed, seedFollowUp } from "./qualification-flow.fixture.mjs";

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
