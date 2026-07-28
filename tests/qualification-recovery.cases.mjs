import assert from "node:assert/strict";
import test from "node:test";
import { agentResult, builtWorker, delivery, environment, migratedDatabase, recoveredReadyState, seed, seedReadyRecovery } from "./qualification-flow.fixture.mjs";

function recoveryAccounting(sqlite) {
  return {
    usage: { ...sqlite.prepare(
      `SELECT ai_replies, input_tokens, output_tokens, file_search_calls,
         cost_micros_usd, meta_messages FROM usage_monthly WHERE workspace_id = 'workspace-fixture'`,
    ).get() },
    usageMarkers: sqlite.prepare(
      "SELECT count(*) AS count FROM audit_events WHERE id = 'usage-openai:wamid.inbound.fixture'",
    ).get().count,
    audits: sqlite.prepare("SELECT count(*) AS count FROM audit_events").get().count,
    webhook: { ...sqlite.prepare(
      "SELECT status, attempts, result_json FROM webhook_events WHERE id = 'webhook-fixture'",
    ).get() },
  };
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
      const accountingAfterRetry = recoveryAccounting(sqlite);
      assert.deepEqual(accountingAfterRetry, {
        usage: {
          ai_replies: 1,
          input_tokens: 13,
          output_tokens: 7,
          file_search_calls: 2,
          cost_micros_usd: 345,
          meta_messages: 0,
        },
        usageMarkers: 1,
        audits: 3,
        webhook: { status: "processed", attempts: 2, result_json: null },
      });

      const replay = delivery(event);
      await worker.queue(replay.batch, environment(d1));
      assert.deepEqual(replay.counters, { ack: 1, retry: 0 });
      assert.equal(externalCalls, 0);
      assert.deepEqual(recoveredReadyState(sqlite), afterRetry);
      assert.deepEqual(recoveryAccounting(sqlite), accountingAfterRetry);
      if (process.env.UMI_QUALIFICATION_QA === "1") {
        console.log(JSON.stringify({
          scenario: `purchase-ready-${checkpoint.scenario}-crash-recovery`,
          ...afterRetry,
          accounting: accountingAfterRetry,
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

test("Queue mantém recovery retryable quando a contabilização falha", { concurrency: false }, async () => {
  const { sqlite, d1 } = await migratedDatabase();
  const event = seed(sqlite);
  seedReadyRecovery(sqlite, event, "sent");
  sqlite.exec(`CREATE TRIGGER fail_recovery_usage BEFORE UPDATE OF input_tokens ON usage_monthly
    BEGIN SELECT RAISE(ABORT, 'recovery usage failure'); END;`);
  const originalFetch = globalThis.fetch;
  let externalCalls = 0;
  globalThis.fetch = async () => {
    externalCalls += 1;
    throw new Error("Recuperação persistida não deve acessar HTTP");
  };
  try {
    const worker = await builtWorker();
    const failed = delivery(event);
    await worker.queue(failed.batch, environment(d1));
    assert.deepEqual(failed.counters, { ack: 0, retry: 1 });
    assert.equal(externalCalls, 0);
    assert.deepEqual(recoveryAccounting(sqlite), {
      usage: {
        ai_replies: 1,
        input_tokens: 0,
        output_tokens: 0,
        file_search_calls: 0,
        cost_micros_usd: 0,
        meta_messages: 0,
      },
      usageMarkers: 0,
      audits: 2,
      webhook: {
        status: "failed",
        attempts: 2,
        result_json: JSON.stringify(agentResult()),
      },
    });

    sqlite.exec("DROP TRIGGER fail_recovery_usage");
    const retry = delivery(event);
    await worker.queue(retry.batch, environment(d1));
    assert.deepEqual(retry.counters, { ack: 1, retry: 0 });
    assert.equal(externalCalls, 0);
    assert.deepEqual(recoveryAccounting(sqlite), {
      usage: {
        ai_replies: 1,
        input_tokens: 13,
        output_tokens: 7,
        file_search_calls: 2,
        cost_micros_usd: 345,
        meta_messages: 0,
      },
      usageMarkers: 1,
      audits: 3,
      webhook: { status: "processed", attempts: 3, result_json: null },
    });
  } finally {
    globalThis.fetch = originalFetch;
    sqlite.close();
  }
});
