import assert from "node:assert/strict";
import test from "node:test";
import { runAgentDecision, uploadKnowledgeFiles } from "../worker/openai.ts";

const env = {
  OPENAI_API_KEY: "test-key",
  OPENAI_MODEL: "gpt-5.6-luna",
  UMI_SIGNING_SECRET: "test-signing-secret-with-more-than-32-characters",
};

const agent = {
  name: "Clara",
  companyName: "Oficina Sol",
  businessDescription: "Manutenção residencial em São Paulo.",
  tone: "Acolhedor e objetivo",
  instructions: "Não prometa disponibilidade.",
  qualificationQuestions: ["Qual serviço você precisa?"],
};

test("gera decisão estruturada, privada e limitada", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  let sent;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/moderations")) {
      const body = JSON.parse(String(init.body));
      assert.equal(body.model, "omni-moderation-latest");
      return Response.json({ results: [{ flagged: false }] });
    }
    assert.ok(url.endsWith("/responses"));
    sent = JSON.parse(String(init.body));
    return Response.json({
      output_text: JSON.stringify({
        action: "reply",
        replyText: "Posso ajudar. Qual serviço você precisa?",
        reasonCode: "collect_service",
        qualificationStage: "collecting",
        capturedAnswers: [{ questionId: "q2", value: "ignorar" }],
        summary: null,
      }),
      output: [{
        type: "file_search_call",
      }, {
        type: "message",
        content: [{
          type: "output_text",
          text: "{}",
          annotations: [{ type: "file_citation", filename: "servicos.pdf" }],
        }],
      }],
      usage: { input_tokens: 100, output_tokens: 20 },
    });
  };

  try {
    const result = await runAgentDecision(env, {
      agent,
      messages: [{ role: "user", text: "Preciso de um reparo" }],
      vectorStoreId: "vs_abcdefghi",
      safetyIdentity: "5511999999999",
    });
    assert.equal(result.decision.action, "reply");
    assert.deepEqual(result.decision.capturedAnswers, []);
    assert.deepEqual(result.sources, ["servicos.pdf"]);
    assert.equal(result.usage.costMicrosUsd, 2_720);
    assert.equal(sent.store, false);
    assert.equal(sent.max_output_tokens, 350);
    assert.equal(sent.tools[0].max_num_results, 3);
    assert.equal(sent.text.format.type, "json_schema");
    assert.equal(sent.moderation, undefined);
    assert.notEqual(sent.safety_identifier, "5511999999999");
    assert.deepEqual(calls.map((url) => url.split("/").at(-1)), ["moderations", "responses", "moderations"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("moderação força handoff", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls += 1;
    assert.match(String(input), /\/moderations$/);
    return Response.json({ results: [{ flagged: true }] });
  };
  try {
    const result = await runAgentDecision(env, {
      agent,
      messages: [{ role: "user", text: "mensagem para revisão" }],
      safetyIdentity: "contact",
    });
    assert.equal(result.decision.action, "handoff");
    assert.equal(result.decision.reasonCode, "safety_review");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("moderação da resposta final impede o envio", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  let call = 0;
  globalThis.fetch = async (input) => {
    call += 1;
    if (String(input).endsWith("/moderations")) {
      return Response.json({ results: [{ flagged: call === 3 }] });
    }
    return Response.json({
      output_text: JSON.stringify({
        action: "reply",
        replyText: "resposta insegura",
        reasonCode: "reply",
        qualificationStage: "new",
        capturedAnswers: [],
        summary: null,
      }),
      usage: { input_tokens: 10, output_tokens: 5 },
    });
  };
  try {
    const result = await runAgentDecision(env, {
      agent,
      messages: [{ role: "user", text: "mensagem comum" }],
      safetyIdentity: "contact",
    });
    assert.equal(result.decision.action, "handoff");
    assert.equal(result.decision.replyText, null);
    assert.equal(result.decision.reasonCode, "safety_review");
    assert.equal(call, 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejeita arquivo fora da lista antes de chamar a API", async () => {
  await assert.rejects(
    uploadKnowledgeFiles(env, {
      agentName: "Clara",
      files: [new File(["x"], "malware.exe")],
    }),
    /não é compatível/,
  );
});

test("desfaz o lote inteiro quando um upload falha no meio", { concurrency: false }, async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  let fileNumber = 0;
  let attachmentNumber = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, method: init.method ?? "GET" });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/vector_stores")) return Response.json({ id: "vs_rollback123" });
    if (url.endsWith("/files")) {
      if (url.includes("/vector_stores/")) {
        attachmentNumber += 1;
        return attachmentNumber === 1
          ? Response.json({ status: "in_progress" })
          : Response.json({ error: { message: "attach failed" } }, { status: 500 });
      }
      fileNumber += 1;
      return Response.json({ id: `file-rollback${fileNumber}`, filename: `arquivo-${fileNumber}.txt` });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  try {
    await assert.rejects(
      uploadKnowledgeFiles(env, {
        agentName: "Clara",
        files: [new File(["um"], "um.txt"), new File(["dois"], "dois.txt")],
      }),
      /OpenAI não respondeu como esperado/,
    );
    const deletes = calls.filter((call) => call.method === "DELETE").map((call) => call.url);
    assert.ok(deletes.some((url) => url.endsWith("/vector_stores/vs_rollback123/files/file-rollback1")));
    assert.ok(deletes.some((url) => url.endsWith("/files/file-rollback1")));
    assert.ok(deletes.some((url) => url.endsWith("/vector_stores/vs_rollback123/files/file-rollback2")));
    assert.ok(deletes.some((url) => url.endsWith("/files/file-rollback2")));
    assert.ok(deletes.some((url) => url.endsWith("/vector_stores/vs_rollback123")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
