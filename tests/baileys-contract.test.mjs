import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const [router, api, transport, container, page, config, bridge, realtime, worker] = await Promise.all([
  readFile(new URL("worker/integration-router.ts", root), "utf8"),
  readFile(new URL("worker/api.ts", root), "utf8"),
  readFile(new URL("worker/whatsapp.ts", root), "utf8"),
  readFile(new URL("worker/baileys-container.ts", root), "utf8"),
  readFile(new URL("app/_components/umi-experience.tsx", root), "utf8"),
  readFile(new URL("vite.config.ts", root), "utf8"),
  readFile(new URL("bridge/src/server.mjs", root), "utf8"),
  readFile(new URL("worker/realtime.ts", root), "utf8"),
  readFile(new URL("worker/index.ts", root), "utf8"),
]);

test("automatic and human replies share provider dispatch", () => {
  assert.match(router, /sendWhatsAppTextTransport/);
  assert.match(router, /sendWhatsAppMediaTransport/);
  assert.match(router, /wc\.id AS connection_id, wc\.provider/);
  assert.match(api, /sendWhatsAppTextTransport/);
  assert.match(api, /SELECT id, provider, phone_number_id FROM whatsapp_connections/);
  assert.match(transport, /connection\.provider === "meta"/);
  assert.match(transport, /bridge\(env\)\.fetch\(new Request/);
  assert.doesNotMatch(transport, /\.containerFetch/);
  assert.match(transport, /Promise\.race/);
  assert.match(transport, /error\.name = "TimeoutError"/);
  assert.doesNotMatch(transport, /signal: AbortSignal\.timeout/);
});

test("generic connection routes preserve legacy Meta endpoints", () => {
  for (const endpoint of ["start", "status", "complete", "disconnect"])
    assert.match(router, new RegExp(`/api/whatsapp/connect/${endpoint}`));
  for (const endpoint of ["start", "complete", "disconnect"])
    assert.match(router, new RegExp(`/api/meta/connect/${endpoint}`));
  assert.match(router, /method: "qr"/);
  assert.match(router, /method: "embedded_signup"/);
  assert.match(page, /payload\.method === "qr"/);
  assert.match(page, /loadMetaSdk\(payload\.appId\)/);
  assert.match(page, /cache: "no-store"/);
});

test("Meta Cloud API is dormant until second notice (WHATSAPP_PROVIDER=meta)", () => {
  assert.match(transport, /export function metaEnabled\(env: Env\): boolean/);
  assert.match(transport, /env\.WHATSAPP_PROVIDER\?\.trim\(\) === "meta"/);
  assert.match(transport, /if \(!metaEnabled\(input\.env\)\) throw new WhatsAppTransportError\("rejected", 410\)/);
  assert.match(router, /newConnectionProvider\(env: Env\): WhatsAppProvider/);
  assert.match(router, /\|\| "baileys"/);
  assert.match(router, /META_DISABLED/);
  assert.match(router, /path === "\/webhooks\/meta" \|\| path\.startsWith\("\/api\/meta\/"\)/);
});

test("unknown bridge outcome preserves the pending connection for reconciliation", () => {
  assert.match(router, /const rejected = error instanceof WhatsAppTransportError\s+&& \(error\.outcome === "rejected" \|\| error\.status === 503\);/);
  assert.match(router, /if \(rejected\) \{\s+await db\.prepare\(\s+"DELETE FROM whatsapp_connections/);
  assert.match(router, /error\.outcome === "unknown"\) \{\s+return json\(\{ method: "qr", status: "reconnecting"/);
});

test("container is singleton basic and auth stays behind the outbound binding", () => {
  assert.match(config, /instance_type: "basic"/);
  assert.match(config, /max_instances: 1/);
  assert.match(config, /max_concurrency: 10/);
  assert.match(container, /static outboundByHost = \{ "umi\.internal": outbound \}/);
  assert.match(container, /status IN \('pending', 'connected'\)/);
  assert.match(container, /session\.status === "connected" && !session\.socketOpen/);
  assert.doesNotMatch(container, /session\.status === "connected"[\s\S]{0,120}silentSeconds\s*>\s*600/);
  assert.match(bridge, /const sessions = new Map\(\)/);
  assert.match(bridge, /status: "logged_out"/);
  assert.match(transport, /destroyBaileysSession\(env: Env, connectionId: string, notify = true\)/);
  assert.match(transport, /"x-umi-suppress-event": "1"/);
  assert.match(bridge, /if \(notify && !entry\.stopNotified\)/);
  assert.match(bridge, /void postSessionEvent/);
  assert.match(bridge, /entry\.stopPromise = null;[\s\S]*entry\.stopping = false;/);
  assert.doesNotMatch(bridge, /useMultiFileAuthState/);
});

test("Baileys messages and receipts are idempotency-ready", () => {
  assert.match(router, /ON CONFLICT\(meta_message_id\) DO NOTHING/);
  assert.match(router, /baileys:message:\$\{entityId\}/);
  assert.match(router, /baileys:status:\$\{entityId\}:\$\{status\}/);
  assert.match(router, /processWhatsAppStatus/);
  assert.match(router, /WHEN \?1 = 'read' THEN 'read'/);
});

test("pairing code offers a QR-free path validated to Brazilian numbers", () => {
  assert.match(router, /\/api\/whatsapp\/connect\/pair/);
  assert.match(router, /\^55\\d\{10,11\}\$/);
  assert.match(router, /requestBaileysPairingCode/);
  assert.match(router, /baileys\.connect\.pair_requested/);
  assert.match(transport, /requestBaileysPairingCode/);
  assert.match(transport, /\/sessions\/\$\{encodeURIComponent\(connectionId\)\}\/pair/);
  assert.match(bridge, /requestPairingCode\(phone\)/);
  assert.match(bridge, /pairingCode/);
  assert.doesNotMatch(bridge, /console\.\w+\(.*phone/);
  assert.match(page, /pairingMode/);
  assert.match(page, /startAndPair/);
  assert.match(page, /api\/whatsapp\/connect\/pair/);
});

test("connection recovery stays progress and cannot leave a stale error", () => {
  const refreshStart = page.indexOf("const refreshConnection");
  const refreshEnd = page.indexOf("const refreshConversations");
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart);
  const refreshConnection = page.slice(refreshStart, refreshEnd);
  const connectedStart = refreshConnection.indexOf('status.status === "connected"');
  const reconnectingStart = refreshConnection.indexOf('status.status === "reconnecting"');
  assert.ok(connectedStart >= 0 && reconnectingStart > connectedStart);
  const connectedRefresh = refreshConnection.slice(
    connectedStart,
    reconnectingStart,
  );
  assert.doesNotMatch(page, /Reconectando o WhatsApp/);
  assert.doesNotMatch(connectedRefresh, /setWhatsappState\("reconnecting"\)/);
  assert.match(connectedRefresh, /current === "connected" \? current : "finalizing"/);
  assert.doesNotMatch(page, /setLiveState\("syncing"\)/);
  assert.match(page, /status\.status === "reconnecting"[\s\S]{0,160}setWhatsappError\(""\)/);
  assert.match(page, /if \(response\.status === 409\) return null/);
  assert.match(page, /status\.method === "qr"[\s\S]{0,200}completeQrConnection\(\)/);
  assert.match(page, /window\.setTimeout\(\(\) => void poll\(\), 2_000\)/);
  assert.doesNotMatch(page, /setInterval\(\(\) => void poll\(\), 2_000\)/);
  assert.match(page, /title: "Finalizando a conexão"/);
  assert.match(page, /data-state=\{whatsappError \? "error" : whatsappState\}/);
});

test("workspace realtime stays authenticated and D1 remains the snapshot source", () => {
  assert.match(config, /WORKSPACE_REALTIME/);
  assert.match(realtime, /acceptWebSocket\(server\)/);
  assert.match(realtime, /ctx\.getWebSockets\(\)/);
  assert.match(realtime, /type RealtimeResource = "account" \| "connection" \| "conversations" \| "messages"/);
  assert.match(worker, /request\.headers\.get\("origin"\) !== configuredOrigin/);
  assert.match(worker, /WORKSPACE_REALTIME\.idFromName\(workspace\.id\)/);
  assert.match(page, /new WebSocket\(`\$\{protocol\}/);
  assert.match(page, /setInterval\(\(\) => void sync\(resources\), 15_000\)/);
});

test("workspace realtime close callback does not close the socket again", async () => {
  const built = new URL("../dist/server/index.js", import.meta.url);
  built.searchParams.set("realtime-close-test", `${process.pid}-${Date.now()}-${Math.random()}`);
  const { WorkspaceRealtime } = await import(built.href);
  const socket = {
    close() {
      throw new Error("socket.close must not run from webSocketClose");
    },
  };

  assert.doesNotThrow(() => WorkspaceRealtime.prototype.webSocketClose.call({}, socket, 1000, "closed"));
});
