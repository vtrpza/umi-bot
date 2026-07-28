import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { isSuperUser } from "../worker/access.ts";

const authSecret = "test-secret-with-at-least-thirty-two-characters";

function context() {
  return { waitUntil() {}, passThroughOnException() {} };
}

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
        const before = sqlite.prepare("SELECT total_changes() AS changes").get().changes;
        sqlite.prepare(sql).run(...values);
        const after = sqlite.prepare("SELECT total_changes() AS changes").get().changes;
        return { results: [], success: true, meta: { changes: Number(after - before) } };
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
  for (const name of [
    "0000_glamorous_norrin_radd.sql",
    "0001_graceful_katie_power.sql",
    "0002_silly_aqueduct.sql",
    "0003_chemical_purple_man.sql",
    "0004_lucky_skreet.sql",
    "0005_chunky_nightshade.sql",
    "0006_productive_queen_noir.sql",
    "0007_wakeful_stark_industries.sql",
    "0008_cloudy_captain_universe.sql",
    "0009_abnormal_scarlet_witch.sql",
    "0010_rainy_cannonball.sql",
    "0011_conversation_control.sql",
    "0012_milky_synch.sql",
    "0013_whole_tyger_tiger.sql",
  ]) {
    const migration = await readFile(new URL(`../drizzle/${name}`, import.meta.url), "utf8");
    sqlite.exec(migration.replaceAll("--> statement-breakpoint", ""));
  }
  return { sqlite, d1: d1Database(sqlite) };
}

async function sessionCookie(token) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(authSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return `__Host-umi_session=${token}.${Buffer.from(signature).toString("base64")}`;
}

async function builtWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("super-test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

function env(db) {
  return {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    DB: db,
    APP_BASE_URL: "http://localhost",
    ENVIRONMENT: "development",
    BETTER_AUTH_SECRET: authSecret,
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    SUPER_USER_EMAIL: "  SUPER@EXAMPLE.COM  ",
    OPENAI_API_KEY: "openai-test-key",
    OPENAI_MODEL: "gpt-5.6-luna",
    UMI_SIGNING_SECRET: "test-signing-secret-with-more-than-32-characters",
    AGENT_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
}

async function request(worker, environment, path, cookie, init = {}) {
  const headers = new Headers(init.headers);
  if (cookie) headers.set("cookie", cookie);
  return worker.fetch(new Request(`http://localhost${path}`, { ...init, headers }), environment, context());
}

test("identificação super exige e-mail verificado e segredo válido", () => {
  assert.equal(isSuperUser("Super@Example.com", true, " super@example.COM "), true);
  assert.equal(isSuperUser("super@example.com", false, "super@example.com"), false);
  assert.equal(isSuperUser("other@example.com", true, "super@example.com"), false);
  assert.equal(isSuperUser("super@example.com", true, undefined), false);
  assert.equal(isSuperUser("super@example.com", true, "not-an-email"), false);
});

test("admin, limites e proteções distinguem visitante, cliente e super", async () => {
  const { sqlite, d1 } = await migratedDatabase();
  try {
    const now = Date.now();
    const month = new Date().toISOString().slice(0, 7);
    sqlite.prepare(
      `INSERT INTO user (id, name, email, email_verified) VALUES
       ('user-super', 'Super User', 'super@example.com', 1),
       ('user-normal', 'Normal User', 'normal@example.com', 1)`,
    ).run();
    sqlite.prepare(
      `INSERT INTO session (id, user_id, token, expires_at) VALUES
       ('session-super', 'user-super', 'token-super', ?),
       ('session-normal', 'user-normal', 'token-normal', ?)`,
    ).run(now + 60_000, now + 60_000);
    sqlite.prepare(
      `INSERT INTO workspaces (id, owner_id, name, status, plan_code) VALUES
       ('workspace-super', 'user-super', 'Operação Umi', 'suspended', 'trial'),
       ('workspace-normal', 'user-normal', 'Cliente normal', 'active', 'trial')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO bots
         (id, workspace_id, name, company_name, business_description, offering_type, status)
       VALUES
         ('bot-super', 'workspace-super', 'Umi Super', 'Operação Umi', 'Atendimento de serviços', 'services', 'active'),
         ('bot-normal', 'workspace-normal', 'Umi Normal', 'Cliente normal', 'Venda de produtos', 'products', 'active')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO knowledge_files
         (id, workspace_id, bot_id, openai_file_id, name, media_type, bytes, status)
       VALUES
         ('knowledge-super', 'workspace-super', 'bot-super', 'file-super-ready',
          'servicos.txt', 'text/plain', 10, 'ready')`,
    ).run();
    sqlite.prepare(
      `INSERT INTO usage_monthly
       (workspace_id, month, ai_replies, test_replies, meta_messages, cost_micros_usd)
       VALUES
       ('workspace-super', ?, 120, 30, 44, 1250000),
       ('workspace-normal', ?, 80, 20, 0, 0)`,
    ).run(month, month);

    const worker = await builtWorker();
    const environment = env(d1);
    const rateLimitKeys = [];
    environment.AGENT_RATE_LIMITER = {
      limit: async ({ key }) => {
        rateLimitKeys.push(key);
        return { success: true };
      },
    };
    const superCookie = await sessionCookie("token-super");
    const normalCookie = await sessionCookie("token-normal");

    const activeLogin = await request(
      worker,
      environment,
      "/login?callbackURL=%2Fapp%2Fconversas%3Fmode%3Dhuman",
      normalCookie,
      { headers: { accept: "text/html" } },
    );
    assert.equal(activeLogin.status, 302);
    assert.equal(new URL(activeLogin.headers.get("location")).pathname, "/app/conversas");
    assert.equal(new URL(activeLogin.headers.get("location")).search, "?mode=human");

    const unsafeLogin = await request(
      worker,
      environment,
      "/login?callbackURL=https%3A%2F%2Fevil.example",
      normalCookie,
      { headers: { accept: "text/html" } },
    );
    assert.equal(unsafeLogin.status, 302);
    assert.equal(new URL(unsafeLogin.headers.get("location")).pathname, "/app");

    const normalizedLogin = await request(
      worker,
      environment,
      "/login?callbackURL=%2Fapp%2F..%2Fprecos",
      normalCookie,
      { headers: { accept: "text/html" } },
    );
    assert.equal(normalizedLogin.status, 302);
    assert.equal(new URL(normalizedLogin.headers.get("location")).pathname, "/app");

    const visitorPage = await request(worker, environment, "/app/admin", null, { headers: { accept: "text/html" } });
    assert.equal(visitorPage.status, 302);
    assert.match(visitorPage.headers.get("location"), /\/login\?callbackURL=%2Fapp%2Fadmin$/);

    const visitorApi = await request(worker, environment, "/api/admin/overview");
    assert.equal(visitorApi.status, 401);

    const normalApi = await request(worker, environment, "/api/admin/overview", normalCookie);
    assert.equal(normalApi.status, 403);
    assert.equal((await normalApi.json()).code, "FORBIDDEN");

    const normalPage = await request(worker, environment, "/app/admin", normalCookie, { headers: { accept: "text/html" } });
    assert.equal(normalPage.status, 302);
    assert.equal(new URL(normalPage.headers.get("location")).pathname, "/app");

    const superPage = await request(worker, environment, "/app/admin", superCookie, { headers: { accept: "text/html" } });
    assert.equal(superPage.status, 200);
    assert.match(await superPage.text(), /Visão operacional/);

    const superMe = await request(worker, environment, "/api/me", superCookie);
    assert.equal(superMe.status, 200);
    const superPayload = await superMe.json();
    assert.equal(superPayload.user.isSuper, true);
    assert.deepEqual(superPayload.access, { tier: "super", unlimited: true });
    assert.equal(superPayload.usage.usedReplies, 150);
    assert.equal(superPayload.usage.limits.aiReplies, null);

    const normalMe = await request(worker, environment, "/api/me", normalCookie);
    assert.equal(normalMe.status, 200);
    const normalPayload = await normalMe.json();
    assert.equal(normalPayload.user.isSuper, false);
    assert.deepEqual(normalPayload.access, { tier: "customer", unlimited: false });
    assert.equal(normalPayload.usage.limits.aiReplies, 100);
    assert.equal(normalPayload.agent.offeringType, "products");

    const overview = await request(worker, environment, "/api/admin/overview", superCookie);
    assert.equal(overview.status, 200);
    const overviewPayload = await overview.json();
    assert.equal(overviewPayload.month, month);
    assert.equal(overviewPayload.totals.users, 2);
    assert.equal(overviewPayload.totals.responses, 250);
    assert.equal(overviewPayload.totals.costMicrosUsd, 1250000);
    assert.equal(overviewPayload.workspaces.find((row) => row.id === "workspace-super").isSuper, true);
    assert.equal(JSON.stringify(overviewPayload).includes("phone_number_id"), false);
    assert.equal(JSON.stringify(overviewPayload).includes("display_phone"), false);
    assert.equal(JSON.stringify(overviewPayload).includes("access_token"), false);

    const notReady = await request(worker, environment, "/api/agent/test", normalCookie, {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", text: "Olá" }] }),
    });
    assert.equal(notReady.status, 409);
    assert.equal((await notReady.json()).code, "AGENT_NOT_READY");
    sqlite.prepare(
      `INSERT INTO products
         (id, workspace_id, name, price_cents, image_key, image_media_type)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      "product-normal",
      "workspace-normal",
      "Produto",
      100,
      "workspace/workspace-normal/products/product.jpg",
      "image/jpeg",
    );
    const normalTest = await request(worker, environment, "/api/agent/test", normalCookie, {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", text: "Olá" }] }),
    });
    assert.equal(normalTest.status, 429);
    assert.equal((await normalTest.json()).code, "TEST_QUOTA");

    const originalFetch = globalThis.fetch;
    let rejectNextBriefing = false;
    let concurrentTestGate = null;
    let releaseConcurrentTests = () => {};
    let concurrentTestWaiters = 0;
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input);
      if (url.endsWith("/moderations")) {
        const flagged = rejectNextBriefing;
        rejectNextBriefing = false;
        return Response.json({ results: [{ flagged }] });
      }
      if (url.endsWith("/responses")) {
        const body = JSON.parse(String(init.body));
        if (body.text?.format?.name === "umi_agent_draft") {
          return Response.json({
            output_text: JSON.stringify({
              name: "Clara",
              businessDescription: "Atendimento de manutenção residencial.",
              tone: "Acolhedor e objetivo",
              instructions: "Encaminhe para uma pessoa quando faltar informação.",
              qualificationQuestions: ["Qual serviço você precisa?"],
            }),
            usage: { input_tokens: 40, output_tokens: 10 },
          });
        }
        if (concurrentTestGate) {
          concurrentTestWaiters += 1;
          if (concurrentTestWaiters === 2) releaseConcurrentTests();
          await concurrentTestGate;
        }
        return Response.json({
          output_text: JSON.stringify({
            action: "reply",
            replyText: "Olá! Como posso ajudar?",
            reasonCode: "greeting",
            qualificationStage: "new",
            capturedAnswers: [],
            summary: null,
            productIds: [],
            replyAsAudio: false,
          }),
          usage: { input_tokens: 25, output_tokens: 8 },
        });
      }
      if (url.endsWith("/vector_stores")) return Response.json({ id: "vs_onboarding_upload" });
      if (url.includes("/vector_stores/") && url.endsWith("/files")) {
        return Response.json({ status: "in_progress" });
      }
      if (url.endsWith("/files")) return Response.json({ id: "file-onboarding-upload", filename: "contexto.txt" });
      throw new Error(`unexpected request: ${url}`);
    };
    try {
      const generation = await request(worker, environment, "/api/agent/generate", superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({
          companyName: "Operação Umi",
          offeringType: "services",
          briefing: "Atendimento de manutenção residencial.",
        }),
      });
      assert.equal(generation.status, 200);
      const generated = await generation.json();
      assert.equal(generated.agent.name, "Clara");
      assert.equal(generated.agent.offeringType, "services");
      assert.equal(generated.agent.status, "draft");
      assert.equal(generated.agent.onboarded, false);
      const generationUsage = sqlite.prepare(
        `SELECT ai_replies, test_replies, input_tokens, output_tokens, cost_micros_usd
         FROM usage_monthly WHERE workspace_id = ? AND month = ?`,
      ).get("workspace-super", month);
      assert.deepEqual({ ...generationUsage }, {
        ai_replies: 120,
        test_replies: 30,
        input_tokens: 40,
        output_tokens: 10,
        cost_micros_usd: 1_250_100,
      });

      const knowledgeForm = new FormData();
      knowledgeForm.set("files", new File(["Atendimento residencial."], "contexto.txt", { type: "text/plain" }));
      const knowledgeUpload = await request(worker, environment, "/api/agent/knowledge", superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-length": "512" },
        body: knowledgeForm,
      });
      assert.equal(knowledgeUpload.status, 201);
      const knowledgePayload = await knowledgeUpload.json();
      assert.equal(knowledgePayload.files[0].fileId, "file-onboarding-upload");
      assert.equal(sqlite.prepare("SELECT vector_store_id FROM bots WHERE id = ?").get("bot-super").vector_store_id, "vs_onboarding_upload");

      rejectNextBriefing = true;
      const rejectedGeneration = await request(worker, environment, "/api/agent/generate", superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({
          companyName: "Operação Umi",
          offeringType: "services",
          briefing: "Tentativa recusada.",
        }),
      });
      assert.equal(rejectedGeneration.status, 400);
      assert.equal((await rejectedGeneration.json()).code, "INVALID_BRIEFING");
      assert.equal(sqlite.prepare(
        `SELECT count(*) AS count FROM audit_events
         WHERE workspace_id = ? AND kind IN ('agent.generate.reserved', 'agent.generate.completed')`,
      ).get("workspace-super").count, 1);
      sqlite.prepare(
        `INSERT INTO audit_events (id, workspace_id, actor_user_id, kind, metadata, created_at)
         VALUES (?, ?, ?, 'agent.generate.reserved', '{}', ?)`,
      ).run("stale-generation", "workspace-super", "user-super", Date.now() - 10 * 60_000);

      const concurrentGenerations = await Promise.all([2, 3, 4].map((attempt) =>
        request(worker, environment, "/api/agent/generate", superCookie, {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/json" },
          body: JSON.stringify({
            companyName: "Operação Umi",
            offeringType: "services",
            briefing: `Atendimento de manutenção residencial, versão ${attempt}.`,
          }),
        })
      ));
      assert.deepEqual(concurrentGenerations.map((response) => response.status).sort(), [200, 200, 429]);
      const quotaResponse = concurrentGenerations.find((response) => response.status === 429);
      assert.ok(quotaResponse);
      const quotaPayload = await quotaResponse.json();
      assert.deepEqual(quotaPayload, {
        error: "Você já criou três versões. Faça um teste do agente para continuar.",
        code: "AGENT_GENERATION_LIMIT",
      });
      assert.equal(sqlite.prepare("SELECT count(*) AS count FROM audit_events WHERE id = ?").get("stale-generation").count, 1);
      sqlite.prepare("DELETE FROM audit_events WHERE id = ?").run("stale-generation");
      const generationAudits = sqlite.prepare(
        `SELECT kind, metadata FROM audit_events
         WHERE workspace_id = ? AND kind IN ('agent.generate.reserved', 'agent.generate.completed')
         ORDER BY created_at, id`,
      ).all("workspace-super");
      assert.equal(generationAudits.length, 3);
      assert.ok(generationAudits.every((row) => row.kind === "agent.generate.completed"));
      for (const row of generationAudits) {
        assert.deepEqual(JSON.parse(row.metadata), { status: "completed" });
      }

      const statusPatch = await request(worker, environment, "/api/agent", superCookie, {
        method: "PATCH",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({ status: "active" }),
      });
      assert.equal(statusPatch.status, 400);
      assert.equal(sqlite.prepare("SELECT status FROM bots WHERE id = ?").get("bot-super").status, "draft");

      concurrentTestGate = new Promise((resolve) => { releaseConcurrentTests = resolve; });
      const concurrentTests = await Promise.all(["Olá", "Olá de novo"].map((text) =>
        request(worker, environment, "/api/agent/test", superCookie, {
          method: "POST",
          headers: { origin: "http://localhost", "content-type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", text }] }),
        })
      ));
      concurrentTestGate = null;
      assert.deepEqual(concurrentTests.map((response) => response.status).sort(), [200, 409]);
      const superTest = concurrentTests.find((response) => response.status === 200);
      const staleTest = concurrentTests.find((response) => response.status === 409);
      assert.ok(superTest && staleTest);
      assert.equal((await superTest.json()).onboardingCompleted, true);
      assert.equal((await staleTest.json()).code, "AGENT_CHANGED_DURING_TEST");
      const updatedUsage = sqlite.prepare(
        "SELECT test_replies, input_tokens, output_tokens, cost_micros_usd FROM usage_monthly WHERE workspace_id = ? AND month = ?",
      ).get("workspace-super", month);
      assert.equal(updatedUsage.test_replies, 32);
      assert.equal(updatedUsage.input_tokens, 170);
      assert.equal(updatedUsage.output_tokens, 46);
      assert.equal(updatedUsage.cost_micros_usd, 1_250_446);
      const completed = sqlite.prepare(
        `SELECT b.onboarded_at, b.status, w.status AS workspace_status,
                w.trial_starts_at, w.trial_ends_at
         FROM bots b JOIN workspaces w ON w.id = b.workspace_id WHERE b.id = ?`,
      ).get("bot-super");
      assert.ok(completed.onboarded_at > 0);
      assert.equal(completed.status, "draft");
      assert.equal(completed.workspace_status, "suspended");
      assert.equal(completed.trial_starts_at, null);
      assert.equal(completed.trial_ends_at, null);
      assert.equal(sqlite.prepare(
        "SELECT count(*) AS count FROM audit_events WHERE workspace_id = ? AND kind = 'agent.test.completed'",
      ).get("workspace-super").count, 1);

      const manualPatch = await request(worker, environment, "/api/agent", superCookie, {
        method: "PATCH",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({ offeringType: "both" }),
      });
      assert.equal(manualPatch.status, 200);
      assert.equal((await manualPatch.json()).agent.offeringType, "both");
      const blockedGeneration = await request(worker, environment, "/api/agent/generate", superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({
          companyName: "Operação Umi",
          offeringType: "both",
          briefing: "Nova versão depois do primeiro teste.",
        }),
      });
      assert.equal(blockedGeneration.status, 409);
      assert.equal((await blockedGeneration.json()).code, "AGENT_ALREADY_TESTED");
      sqlite.prepare("UPDATE bots SET onboarded_at = 123 WHERE id = ?").run("bot-super");
      const repeatedTest = await request(worker, environment, "/api/agent/test", superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", text: "Olá novamente" }] }),
      });
      assert.equal(repeatedTest.status, 200);
      assert.equal((await repeatedTest.json()).onboardingCompleted, true);
      assert.equal(sqlite.prepare("SELECT onboarded_at FROM bots WHERE id = ?").get("bot-super").onboarded_at, 123);
      assert.deepEqual(rateLimitKeys, [
        "workspace-normal",
        "agent-generate:workspace-super",
        "agent-generate:workspace-super",
        "agent-generate:workspace-super",
        "agent-generate:workspace-super",
        "agent-generate:workspace-super",
        "workspace-super",
        "workspace-super",
        "workspace-super",
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }

    for (const path of ["/api/billing/checkout", "/api/billing/cancel"]) {
      const response = await request(worker, environment, path, superCookie, {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json" },
        body: "{}",
      });
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).code, "SUPER_BILLING_DISABLED", path);
    }

    const deletion = await request(worker, environment, "/api/account", superCookie, {
      method: "DELETE",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: JSON.stringify({ confirmation: "EXCLUIR" }),
    });
    assert.equal(deletion.status, 403);
    assert.equal((await deletion.json()).code, "SUPER_ACCOUNT_PROTECTED");

    const rejectedLogout = await request(worker, environment, "/api/auth/sign-out", normalCookie, {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    assert.equal(rejectedLogout.status, 403);
    assert.equal(sqlite.prepare("SELECT id FROM session WHERE token = ?").get("token-normal").id, "session-normal");

    const logout = await request(worker, environment, "/api/auth/sign-out", normalCookie, {
      method: "POST",
      headers: { origin: "http://localhost", "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(logout.status, 200);
    assert.deepEqual(await logout.json(), { success: true });
    assert.match(logout.headers.get("set-cookie") ?? "", /__Host-umi_session=;[^,]*Max-Age=0/i);
    assert.equal(sqlite.prepare("SELECT id FROM session WHERE token = ?").get("token-normal"), undefined);

    const loggedOutPage = await request(worker, environment, "/app", normalCookie, { headers: { accept: "text/html" } });
    assert.equal(loggedOutPage.status, 302);
    assert.equal(new URL(loggedOutPage.headers.get("location")).pathname, "/login");
  } finally {
    sqlite.close();
  }
});

test("contratos mantêm quotas normais e liberam super também no consumidor", async () => {
  const [api, router] = await Promise.all([
    readFile(new URL("../worker/api.ts", import.meta.url), "utf8"),
    readFile(new URL("../worker/integration-router.ts", import.meta.url), "utf8"),
  ]);
  assert.match(api, /unlimited[\s\S]*test_replies = test_replies \+ 1/);
  assert.match(api, /!context\.isSuper[\s\S]*KNOWLEDGE_QUOTA/);
  assert.match(api, /ai_replies \+ test_replies < \?3/);
  assert.match(router, /JOIN user owner ON owner\.id = w\.owner_id/);
  assert.match(router, /isSuperUser\([\s\S]*env\.SUPER_USER_EMAIL/);
  assert.match(router, /reserveAiReply\([\s\S]*superWorkspace/);
  assert.match(router, /unlimited[\s\S]*ai_replies = ai_replies \+ 1/);
});

test("inbox expõe purchaseReady pelo lead do workspace sem alterar lista ou thread", async () => {
  const { sqlite, d1 } = await migratedDatabase();
  try {
    const now = Date.now();
    sqlite.exec(`
      INSERT INTO user (id, name, email, email_verified) VALUES
        ('owner-ready-a', 'Owner A', 'owner-a@example.test', 1),
        ('owner-ready-b', 'Owner B', 'owner-b@example.test', 1);
      INSERT INTO session (id, user_id, token, expires_at) VALUES
        ('session-ready-a', 'owner-ready-a', 'token-ready-a', ${now + 60_000}),
        ('session-ready-b', 'owner-ready-b', 'token-ready-b', ${now + 60_000});
      INSERT INTO workspaces (id, owner_id, name, status) VALUES
        ('workspace-ready-a', 'owner-ready-a', 'Workspace A', 'active'),
        ('workspace-ready-b', 'owner-ready-b', 'Workspace B', 'active');
      INSERT INTO bots
        (id, workspace_id, name, company_name, business_description, offering_type, status) VALUES
        ('bot-ready-a', 'workspace-ready-a', 'Bot A', 'Empresa A', 'Atendimento A', 'services', 'active'),
        ('bot-ready-b', 'workspace-ready-b', 'Bot B', 'Empresa B', 'Atendimento B', 'services', 'active');
      INSERT INTO conversations
        (id, workspace_id, wa_contact_id, contact_name, mode, handoff_reason, last_inbound_at, window_expires_at, updated_at) VALUES
        ('conversation-ready', 'workspace-ready-a', '5511000000001', 'Cliente pronto', 'human', 'purchase_ready', ${now}, ${now + 86_400_000}, ${now}),
        ('conversation-collecting', 'workspace-ready-a', '5511000000002', 'Cliente coletando', 'bot', NULL, ${now - 1_000}, ${now + 86_400_000}, ${now - 1_000}),
        ('conversation-other-workspace', 'workspace-ready-b', '5511000000001', 'Cliente de outro workspace', 'human', 'purchase_ready', ${now}, ${now + 86_400_000}, ${now});
      INSERT INTO lead_records (id, workspace_id, conversation_id, stage, answers, summary) VALUES
        ('lead-ready-a', 'workspace-ready-a', 'conversation-ready', 'ready', '{}', 'Interesse confirmado'),
        ('lead-collecting-a', 'workspace-ready-a', 'conversation-collecting', 'collecting', '{}', 'Ainda qualificando'),
        ('lead-ready-b', 'workspace-ready-b', 'conversation-other-workspace', 'ready', '{}', 'Outro workspace');
    `);

    const worker = await builtWorker();
    const environment = env(d1);
    const ownerACookie = await sessionCookie("token-ready-a");
    const ownerBCookie = await sessionCookie("token-ready-b");

    const markedRead = await request(worker, environment, "/api/conversations/conversation-ready/read", ownerACookie, {
      method: "POST",
      headers: { origin: "http://localhost" },
    });
    assert.equal(markedRead.status, 200);
    assert.deepEqual(await markedRead.json(), {
      conversation: { id: "conversation-ready", lastReadAt: now },
    });
    assert.equal(
      sqlite.prepare("SELECT last_read_at FROM conversations WHERE id = ?").get("conversation-ready").last_read_at,
      now,
    );

    const crossWorkspaceRead = await request(
      worker,
      environment,
      "/api/conversations/conversation-ready/read",
      ownerBCookie,
      { method: "POST", headers: { origin: "http://localhost" } },
    );
    assert.equal(crossWorkspaceRead.status, 404);

    const firstPage = await request(worker, environment, "/api/conversations?limit=1", ownerACookie);
    assert.equal(firstPage.status, 200);
    const firstPayload = await firstPage.json();
    assert.deepEqual(firstPayload.counts, { all: 2, bot: 1, human: 1, closed: 0 });
    assert.equal(firstPayload.conversations.length, 1);
    assert.equal(firstPayload.conversations[0].id, "conversation-ready");
    assert.equal(firstPayload.conversations[0].purchaseReady, true);
    assert.equal(firstPayload.conversations[0].canReply, true);
    assert.equal(typeof firstPayload.nextCursor, "string");

    const secondPage = await request(
      worker,
      environment,
      `/api/conversations?limit=1&cursor=${encodeURIComponent(firstPayload.nextCursor)}`,
      ownerACookie,
    );
    assert.equal(secondPage.status, 200);
    const secondPayload = await secondPage.json();
    assert.equal(secondPayload.conversations[0].id, "conversation-collecting");
    assert.equal(secondPayload.conversations[0].purchaseReady, false);
    assert.equal(secondPayload.nextCursor, null);

    const humanOnly = await request(worker, environment, "/api/conversations?mode=human", ownerACookie);
    assert.equal(humanOnly.status, 200);
    assert.deepEqual((await humanOnly.json()).conversations.map((conversation) => conversation.id), ["conversation-ready"]);

    for (const [id, purchaseReady] of [
      ["conversation-ready", true],
      ["conversation-collecting", false],
    ]) {
      const thread = await request(worker, environment, `/api/conversations/${id}/messages`, ownerACookie);
      assert.equal(thread.status, 200);
      assert.equal((await thread.json()).conversation.purchaseReady, purchaseReady);
    }

    const workspaceBList = await request(worker, environment, "/api/conversations", ownerBCookie);
    assert.equal(workspaceBList.status, 200);
    assert.deepEqual((await workspaceBList.json()).conversations.map((conversation) => conversation.id), ["conversation-other-workspace"]);
    const crossWorkspaceThread = await request(worker, environment, "/api/conversations/conversation-ready/messages", ownerBCookie);
    assert.equal(crossWorkspaceThread.status, 404);

    for (const action of ["resume", "close"]) {
      const transition = await request(
        worker,
        environment,
        `/api/conversations/conversation-ready/${action}`,
        ownerACookie,
        { method: "POST", headers: { origin: "http://localhost" } },
      );
      assert.equal(transition.status, 200);
      const thread = await request(worker, environment, "/api/conversations/conversation-ready/messages", ownerACookie);
      const payload = await thread.json();
      assert.equal(payload.conversation.handoffReason, null);
      assert.equal(payload.conversation.purchaseReady, true);
    }
  } finally {
    sqlite.close();
  }
});
