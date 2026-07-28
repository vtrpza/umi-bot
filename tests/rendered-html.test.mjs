import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

const root = new URL("../", import.meta.url);

async function builtWorker() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

function context() {
  return { waitUntil() {}, passThroughOnException() {} };
}

function baseEnv(overrides = {}) {
  return {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    ...overrides,
  };
}

async function render(path = "/", env = baseEnv()) {
  const worker = await builtWorker();
  return worker.fetch(
    new Request(`http://localhost${path}`, { headers: { accept: "text/html" } }),
    env,
    context(),
  );
}

function emptyD1() {
  const statement = () => ({
    bind() { return this; },
    async first() { return null; },
    async all() { return { results: [], success: true, meta: {} }; },
    async run() { return { results: [], success: true, meta: { changes: 0 } }; },
    async raw() { return []; },
  });
  const db = {
    prepare() { return statement(); },
    async batch() { return []; },
    async exec() { return { count: 0, duration: 0 }; },
    withSession() { return db; },
  };
  return db;
}

function authEnv() {
  return baseEnv({
    DB: emptyD1(),
    APP_BASE_URL: "http://localhost",
    ENVIRONMENT: "development",
    BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-characters",
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    AGENT_RATE_LIMITER: { limit: async () => ({ success: true }) },
  });
}

test("renderiza a landing comercial e os headers de segurança", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("x-frame-options"), "DENY");

  const html = await response.text();
  assert.match(html, /<html lang="pt-BR">/i);
  assert.match(html, /<title>Chatbot para WhatsApp em poucos cliques \| Umi<\/title>/i);
  assert.match(html, /Seu chatbot no WhatsApp/);
  assert.match(html, /Criar meu chatbot/);
  assert.match(html, /Depois de conectar: até 14 dias ou 100 respostas automáticas/);
  assert.match(html, /Do zero à primeira resposta/);
  assert.match(html, /Pergunta repetida não precisa virar trabalho repetido/);
  assert.match(html, /R\$<\/small><strong>394,68<\/strong>/);
  assert.match(html, /umi-social-card\.png/);
  assert.doesNotMatch(html, /Participar do piloto|Piloto assistido|Criar meu agente grátis|Mais escolhido|integração oficial|responde com voz|responde em áudio|voz de IA|fontes aprovadas|API oficial da Meta|WhatsApp oficial|homologa(?:ção|cao)|Baileys|WhatsApp em breve|consultar_agenda|Clínica Aurora|react-loading-skeleton/i);
});

test("publica preços, páginas SEO, robots, sitemap e manifest", async () => {
  for (const path of [
    "/precos",
    "/catalogo-whatsapp",
    "/agente-ia-whatsapp",
    "/chatbot-whatsapp",
    "/whatsapp",
    "/para/servicos",
    "/privacidade",
    "/termos",
    "/dpa",
    "/suporte",
  ]) {
    const response = await render(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, /<h1>/, path);
    assert.match(html, /name="twitter:card" content="summary_large_image"/, path);
    assert.match(html, /name="twitter:title" content="[^"]+ \| Umi"/, path);
    assert.match(html, /umi-social-card\.png/, path);
  }

  const legacyWhatsapp = await render("/whatsapp-api-oficial");
  assert.equal(legacyWhatsapp.status, 307);
  assert.match(legacyWhatsapp.headers.get("location") ?? "", /\/whatsapp$/);

  const robots = await render("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Disallow: \/api\//);

  const sitemap = await render("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  const sitemapText = await sitemap.text();
  assert.match(sitemapText, /\/agente-ia-whatsapp/);
  assert.match(sitemapText, /\/whatsapp/);
  assert.doesNotMatch(sitemapText, /whatsapp-api-oficial/);
  assert.match(sitemapText, /\/para\/servicos/);

  const manifest = await render("/manifest.webmanifest");
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).display, "standalone");
});

test("mantém APIs privadas sem sessão e protege /app", async () => {
  const worker = await builtWorker();
  const env = authEnv();
  const response = await worker.fetch(new Request("http://localhost/api/agent/test", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost" },
    body: JSON.stringify({ messages: [{ role: "user", text: "Olá" }] }),
  }), env, context());
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "UNAUTHORIZED");

  for (const [path, callbackURL] of [
    ["/app", "/app"],
    ["/app.rsc?_rsc=test", "/app"],
    ["/app/conversas.rsc?mode=human&_rsc=test", "/app/conversas?mode=human"],
  ]) {
    const app = await worker.fetch(
      new Request(`http://localhost${path}`, { headers: { accept: "text/html" } }),
      env,
      context(),
    );
    assert.equal(app.status, 302, path);
    const login = new URL(app.headers.get("location"));
    assert.equal(login.pathname, "/login", path);
    assert.equal(login.searchParams.get("callbackURL"), callbackURL, path);
    assert.equal(app.headers.get("cache-control"), "no-store", path);
  }
});

test("usa persistência tenant-bound e remove os contratos anônimos do PoC", async () => {
  const [landing, experience, auth, api, worker, schema, packageJson, wranglerJson] = await Promise.all([
    readFile(new URL("app/page.tsx", root), "utf8"),
    readFile(new URL("app/_components/umi-experience.tsx", root), "utf8"),
    readFile(new URL("worker/auth.ts", root), "utf8"),
    readFile(new URL("worker/api.ts", root), "utf8"),
    readFile(new URL("worker/index.ts", root), "utf8"),
    readFile(new URL("db/schema.ts", root), "utf8"),
    readFile(new URL("package.json", root), "utf8"),
    readFile(new URL("dist/server/wrangler.json", root), "utf8"),
  ]);

  for (const step of ["Seu negócio", "O que a Umi sabe", "Experimente"])
    assert.match(experience, new RegExp(step));
  for (const endpoint of ["/api/me", "/api/agent/generate", "/api/agent/test", "/api/agent/knowledge", "/api/conversations"])
    assert.match(experience, new RegExp(endpoint));
  assert.doesNotMatch(landing, /UmiExperience|\/api\/me|dashboard-skeleton/);
  assert.doesNotMatch(experience, /\/api\/agent\/chat|knowledgeToken|localStorage/);
  assert.doesNotMatch(experience, /gpt-|reasoning none|Catálogo multimodal|OpenAI está indexando/i);
  assert.match(experience, /onboardingCompleted/);
  assert.match(auth, /__Host-umi_session/);
  assert.match(auth, /httpOnly:\s*true/);
  assert.match(auth, /secure:\s*true/);
  assert.match(api, /WHERE id = \?1 AND workspace_id = \?2/);
  assert.match(api, /prepareWorkspaceDeletion\(env, context\.workspace\.id\)/);
  assert.match(api, /idempotency-key/);
  assert.match(api, /new ReadableStream<Uint8Array>/);
  assert.match(api, /content_expires_at > unixepoch\(\) \* 1000/);
  assert.match(experience, /"idempotency-key": idempotencyKey/);
  assert.match(experience, /usedReplies/);
  assert.match(experience, /sidebar-brand-row[\s\S]{0,300}onClick=\{openDashboard\}/);
  assert.match(experience, /setup-topbar[\s\S]{0,300}onClick=\{exitWizard\}/);
  assert.match(experience, /\/api\/auth\/sign-out[\s\S]{0,300}"content-type": "application\/json"[\s\S]{0,300}body: "\{\}"/);
  assert.match(experience, /window\.location\.replace\("\/"\)/);
  assert.match(worker, /processIntegrationBatch/);
  assert.match(worker, /runScheduledMaintenance/);
  assert.match(worker, /function isPrivateAppPath/);
  const workerFirst = JSON.parse(wranglerJson).assets.run_worker_first;
  for (const path of ["/login", "/login.rsc", "/app", "/app.rsc", "/app/*"]) assert.ok(workerFirst.includes(path), path);
  assert.ok(!workerFirst.includes("!/app/*.*"));

  for (const table of [
    "workspaces",
    "bots",
    "knowledge_files",
    "whatsapp_connections",
    "conversations",
    "messages",
    "lead_records",
    "billing_accounts",
    "checkout_sessions",
    "webhook_events",
    "usage_monthly",
    "audit_events",
  ]) assert.match(schema, new RegExp(`\\"${table}\\"`));

  assert.doesNotMatch(packageJson, /react-loading-skeleton/);
  await access(new URL("public/favicon.ico", root));
  await access(new URL("public/umi-mark.png", root));
  await access(new URL("public/umi-social-card.svg", root));
  await access(new URL("public/umi-social-card.png", root));
});

test("renderiza interesse confirmado sem esconder opt-out na inbox", async (t) => {
  const [experience, css] = await Promise.all([
    readFile(new URL("app/_components/umi-experience.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
  ]);

  const vite = await createServer({ configFile: false, appType: "custom", server: { middlewareMode: true } });
  const { ConversationMetaLine, PurchaseReadyBanner } = await vite.ssrLoadModule("/app/_components/conversation-ready-state.tsx");
  const renderFixture = ({ purchaseReady, optedOutAt = null }) => renderToStaticMarkup(createElement(Fragment, null,
    createElement(ConversationMetaLine, { mode: "human", optedOutAt, purchaseReady }),
    createElement(PurchaseReadyBanner, { optedOutAt, purchaseReady }),
  ));

  try {
    const ready = renderFixture({ purchaseReady: true });
    assert.match(ready, /conversation-owner-amber[^>]*><i><\/i>Com você<\/span>/);
    assert.match(ready, /<span class="conversation-ready-badge">Quer avançar<\/span>/);
    assert.match(ready, /<div class="thread-ready-banner" role="status"><strong>Cliente quer avançar<\/strong><span>Este cliente confirmou interesse\. Revise o resumo e continue o atendimento\.<\/span><\/div>/);

    const ordinary = renderFixture({ purchaseReady: false });
    assert.match(ordinary, /Com você/);
    assert.doesNotMatch(ordinary, /conversation-ready-badge|thread-ready-banner|Quer avançar|Cliente quer avançar/);

    const optedOut = renderFixture({ purchaseReady: true, optedOutAt: 1 });
    assert.match(optedOut, /conversation-owner-red[^>]*><i><\/i>Parou mensagens<\/span>/);
    assert.doesNotMatch(optedOut, /conversation-ready-badge|thread-ready-banner|Quer avançar|Cliente quer avançar/);
    t.diagnostic(JSON.stringify({ ready, ordinary, optedOut }));
  } finally {
    await vite.close();
  }

  assert.match(experience, /purchaseReady:\s*boolean/);
  assert.match(experience, /ready:\s*"Quer avançar"/);
  assert.match(experience, /purchase_ready:\s*"O cliente quer avançar"/);
  assert.match(experience, /if \(conversation\.optedOutAt\) return "red";[\s\S]{0,120}if \(conversation\.purchaseReady\) return "teal";/);
  assert.doesNotMatch(experience, /Compra aprovada|Compra concluída|Pagamento concluído/);
  assert.match(css, /\.conversation-ready-badge[\s\S]{0,400}var\(--app-signal\)[\s\S]{0,400}var\(--app-signal-ink\)/);
  assert.match(css, /\.thread-ready-banner[\s\S]{0,500}overflow-wrap:\s*anywhere/);
});

test("prioriza opt-out e preserva o espaço do detalhe mobile", async () => {
  const [experience, css] = await Promise.all([
    readFile(new URL("app/_components/umi-experience.tsx", root), "utf8"),
    readFile(new URL("app/globals.css", root), "utf8"),
  ]);
  const threadDetail = experience.slice(
    experience.indexOf('className={`thread-ownership-bar'),
    experience.indexOf("<PurchaseReadyBanner"),
  );
  const mobileInboxCss = css.slice(css.indexOf("/* Conversation center"));

  assert.match(threadDetail, /selectedConversation\.optedOutAt\s*\?\s*"Mensagens bloqueadas"\s*:/);
  assert.match(threadDetail, /selectedConversation\.optedOutAt\s*\?\s*"Opt-out confirmado"\s*:/);
  assert.match(mobileInboxCss, /\.app-shell \.dashboard-main:has\(\.inbox-redesign\) \{[\s\S]{0,300}height: calc\(100dvh - 72px - env\(safe-area-inset-bottom\)\);/);
  assert.match(mobileInboxCss, /\.inbox-redesign \{[\s\S]{0,200}flex: 1 1 0;[\s\S]{0,100}height: auto;[\s\S]{0,100}min-height: 0;/);
  assert.match(mobileInboxCss, /\.app-shell \.dashboard-main:has\(\.inbox-redesign\.is-open\) \.inbox-page-header \{[\s\S]{0,100}display: none;/);
  assert.match(mobileInboxCss, /\.inbox-redesign\.is-open \.thread-header,[\s\S]{0,500}\.inbox-redesign\.is-open \.inbox-composer \{[\s\S]{0,100}flex: 0 0 auto;/);
  assert.match(css, /\.thread-messages \{[\s\S]{0,300}flex: 1;[\s\S]{0,150}min-height: 0;[\s\S]{0,300}overflow-y: auto;/);
});
