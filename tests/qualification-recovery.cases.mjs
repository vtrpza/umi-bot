import assert from "node:assert/strict";
import test from "node:test";
import { agentResult, builtWorker, delivery, environment, migratedDatabase, recoveredReadyState, seed, seedReadyRecovery } from "./qualification-flow.fixture.mjs";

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
