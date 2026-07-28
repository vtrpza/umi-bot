import assert from "node:assert/strict";
import test from "node:test";
import { builtWorker, delivery, environment, migratedDatabase, seed, seedFollowUp, seedReadyRecovery } from "./qualification-flow.fixture.mjs";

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
