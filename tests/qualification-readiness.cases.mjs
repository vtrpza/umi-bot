import assert from "node:assert/strict";
import test from "node:test";
import { builtWorker, delivery, environment, migratedDatabase, readyDecision, seed, seedFollowUp, snapshot } from "./qualification-flow.fixture.mjs";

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
