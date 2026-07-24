import makeWASocket, {
  fetchLatestWaWebVersion,
  jidNormalizedUser,
} from "baileys";
import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { clearAuthState, internalFetch, remoteAuthState } from "./auth.mjs";
import { buildMessageContent, normalizeIncomingMessage, receiptStatus } from "./messages.mjs";
import {
  canStartSession,
  isExpectedRestart,
  PAIRING_BROWSER,
  PAIRING_QR_TIMEOUT_MS,
  qrDataUrl,
  reconnectDelay,
  sessionsToRestore,
  shouldReconnect,
} from "./session-policy.mjs";

const PORT = Number(process.env.PORT || 8080);
const sessions = new Map();
const noop = () => {};
function baileysLog(level, args) {
  const payload = { event: `baileys_${level}` };
  for (const arg of args) {
    if (typeof arg === "string") {
      payload.message = arg;
    } else if (arg instanceof Error) {
      payload.name = arg.name;
      payload.message = String(arg.message).slice(0, 300);
    } else if (arg && typeof arg === "object") {
      Object.assign(payload, arg);
    }
  }
  (level === "warn" ? console.warn : console.error)(JSON.stringify(payload));
}
// Baileys is gated by `level`, so this must stay above "silent" or transport
// failures (e.g. a rejected voice note) stay invisible.
const logger = {
  level: "warn",
  trace: noop,
  debug: noop,
  info: noop,
  warn: (...args) => baileysLog("warn", args),
  error: (...args) => baileysLog("error", args),
  fatal: (...args) => baileysLog("fatal", args),
  child() { return this; },
};

function publicState(entry) {
  return {
    status: entry.status,
    qr: entry.qr,
    pairingCode: entry.pairingCode || null,
    displayPhone: entry.displayPhone,
    error: entry.error,
  };
}

function phoneFromJid(jid) {
  const normalized = jid ? jidNormalizedUser(jid) : "";
  const phone = normalized.split("@", 1)[0].split(":", 1)[0];
  return /^\d{7,20}$/.test(phone) ? phone : null;
}

function disconnectCode(error) {
  if (!error || typeof error !== "object") return 0;
  return Number(error.output?.statusCode ?? error.data?.statusCode ?? error.statusCode ?? 0);
}

// ponytail: in-memory last-good WA web version. Survives transient CDN hiccups
// across reconnects within one container lifecycle. Cross-restart persistence
// (R2 via a /wa-version Worker endpoint) deferred — cold boot + CDN down at the
// same instant is rare and the reconnect loop retries anyway.
let cachedWaVersion = null;

async function resolveWaVersion() {
  try {
    const latest = await fetchLatestWaWebVersion();
    if (latest.version) {
      cachedWaVersion = latest.version;
      if (!latest.isLatest) {
        console.warn(JSON.stringify({ event: "baileys_web_version_not_latest", version: latest.version.join(".") }));
      }
      return latest.version;
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_web_version_fetch_failed", name: error?.name || "unknown" }));
  }
  if (cachedWaVersion) {
    console.warn(JSON.stringify({ event: "baileys_web_version_cached", version: cachedWaVersion.join(".") }));
    return cachedWaVersion;
  }
  throw new Error("WA_WEB_VERSION_UNAVAILABLE");
}

// Durable event spool: every inbound event is written to disk before the first
// delivery attempt, deleted only on ack. Protects against transient Worker
// unavailability (deploys, cold starts) that outlasts the 48s in-memory retry.
// A background timer re-flushes stranded entries; boot replays them.
const SPOOL_DIR = join(process.env.TMPDIR || "/tmp", "baileys-spool");

function spoolPath(id) {
  return join(SPOOL_DIR, `${id}.json`);
}

async function spoolWrite(value, file) {
  await fs.mkdir(SPOOL_DIR, { recursive: true });
  const id = randomUUID();
  await fs.writeFile(spoolPath(id), JSON.stringify({
    value,
    file: file ? Buffer.from(file).toString("base64") : null,
  }));
  return id;
}

async function spoolDelete(id) {
  try { await fs.unlink(spoolPath(id)); } catch { /* already acked/cleared */ }
}

async function spoolIds() {
  try {
    const names = await fs.readdir(SPOOL_DIR);
    return names.filter((n) => n.endsWith(".json")).map((n) => n.slice(0, -5));
  } catch {
    return [];
  }
}

async function spoolRead(id) {
  try {
    const payload = JSON.parse(await fs.readFile(spoolPath(id), "utf8"));
    const file = payload.file ? Buffer.from(payload.file, "base64") : null;
    return { value: payload.value, file };
  } catch {
    return null;
  }
}

function eventInit(value, file) {
  if (!file) {
    return {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    };
  }
  const form = new FormData();
  form.set("metadata", JSON.stringify(value));
  form.set("file", new Blob([file], { type: value.mimeType }), value.messageType);
  return { method: "POST", body: form };
}

async function deliverEvent(spoolId, value, file) {
  let lastError;
  for (const delay of [0, 1, 2, 5, 10, 30]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay * 1_000));
    try {
      const response = await internalFetch("/events", eventInit(value, file));
      if (response.ok) {
        await spoolDelete(spoolId);
        return true;
      }
      lastError = new Error(`internal_event_${response.status}`);
    } catch (error) {
      lastError = error;
    }
  }
  console.error(JSON.stringify({ event: "baileys_event_delivery_failed", name: lastError?.name || "unknown", spooled: true }));
  return false;
}

async function postEvent(value, file = null) {
  const spoolId = await spoolWrite(value, file);
  await deliverEvent(spoolId, value, file);
}

// Re-flush events stranded past the 48s retry window (Worker was unreachable).
async function flushSpool() {
  const ids = await spoolIds();
  if (!ids.length) return;
  for (const id of ids) {
    const entry = await spoolRead(id);
    if (entry) await deliverEvent(id, entry.value, entry.file);
  }
}

async function connect(entry) {
  if (entry.stopping) return;
  entry.timer = null;
  const version = await resolveWaVersion();
  console.info(JSON.stringify({ event: "baileys_web_version", connectionId: entry.id, version: version.join(".") }));
  const auth = await remoteAuthState(entry.id);
  entry.auth = auth;
  const socket = makeWASocket({
    auth: auth.state,
    browser: PAIRING_BROWSER,
    logger,
    markOnlineOnConnect: false,
    printQRInTerminal: false,
    qrTimeout: PAIRING_QR_TIMEOUT_MS,
    syncFullHistory: false,
    version,
  });
  entry.socket = socket;
  socket.ev.on("creds.update", (update) => {
    if (entry.stopping) return;
    return auth.saveCreds(update);
  });
  socket.ev.on("connection.update", async (update) => {
    if (entry.socket !== socket || entry.stopping) return;
    entry.lastEventAt = Date.now();
    if (update.qr) {
      entry.status = "pending";
      entry.qr = await qrDataUrl(update.qr);
      entry.error = null;
    }
    if (update.connection === "open") {
      entry.status = "connected";
      entry.qr = null;
      entry.pairingCode = null;
      entry.error = null;
      entry.attempt = 0;
      entry.displayPhone = phoneFromJid(auth.state.creds.me?.id);
      await postEvent({ type: "connection", connectionId: entry.id, status: "connected", displayPhone: entry.displayPhone });
    }
    if (update.connection !== "close") return;
    await auth.saveCreds();
    socket.signalRepository.close?.();
    const code = disconnectCode(update.lastDisconnect?.error);
    console.error(JSON.stringify({ event: "baileys_connection_closed", connectionId: entry.id, code }));
    if (!shouldReconnect(code)) {
      sessions.delete(entry.id);
      await clearAuthState(entry.id).catch(noop);
      await postEvent({ type: "connection", connectionId: entry.id, status: "logged_out" });
      return;
    }
    entry.status = "reconnecting";
    entry.qr = null;
    // The forced restart right after a successful pairing is expected, not an error.
    entry.error = isExpectedRestart(code)
      ? null
      : "Não foi possível manter a conexão. Tentando novamente.";
    await postEvent({ type: "connection", connectionId: entry.id, status: "reconnecting", disconnectCode: code });
    const delay = reconnectDelay(entry.attempt);
    entry.attempt += 1;
    entry.timer = setTimeout(() => connect(entry).catch((error) => scheduleAfterConnectFailure(entry, error)), delay * 1_000);
  });
  socket.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify") return;
    entry.lastEventAt = Date.now();
    for (const message of messages) void handleIncoming(entry, socket, message);
  });
  socket.ev.on("messages.update", (updates) => {
    entry.lastEventAt = Date.now();
    for (const item of updates) {
      const status = receiptStatus(item.update.status);
      if (!status || !item.key.fromMe || !item.key.id) continue;
      void postEvent({
        type: "status",
        connectionId: entry.id,
        messageId: item.key.id,
        status,
        timestamp: new Date().toISOString(),
      });
    }
  });
}

function scheduleAfterConnectFailure(entry, error) {
  if (entry.stopping || !sessions.has(entry.id)) return;
  entry.status = "reconnecting";
  entry.error = "Não foi possível restabelecer a conexão.";
  console.error(JSON.stringify({ event: "baileys_reconnect_failed", connectionId: entry.id, name: error?.name || "unknown" }));
  const delay = reconnectDelay(entry.attempt);
  entry.attempt += 1;
  entry.timer = setTimeout(() => connect(entry).catch((caught) => scheduleAfterConnectFailure(entry, caught)), delay * 1_000);
}

async function handleIncoming(entry, socket, message) {
  try {
    const normalized = await normalizeIncomingMessage(socket, message, logger);
    if (!normalized) return;
    const { file, ...event } = normalized;
    await postEvent({ type: "message", connectionId: entry.id, ...event }, file);
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_message_failed", connectionId: entry.id, name: error?.name || "unknown" }));
  }
}

async function discardPendingSession(entry) {
  entry.stopping = true;
  if (entry.timer) clearTimeout(entry.timer);
  entry.socket?.end(undefined);
  entry.socket?.signalRepository.close?.();
  sessions.delete(entry.id);
  await clearAuthState(entry.id);
}

async function startSession(id, fresh = false) {
  const current = sessions.get(id);
  if (current) {
    if (!fresh || current.status === "connected" || current.auth?.state.creds.me?.id) return current;
    await discardPendingSession(current);
  }
  if (!canStartSession(sessions.size)) {
    const error = new Error("WHATSAPP_CAPACITY_REACHED");
    error.status = 503;
    throw error;
  }
  const entry = {
    id,
    status: "pending",
    qr: null,
    pairingCode: null,
    displayPhone: null,
    error: null,
    attempt: 0,
    timer: null,
    socket: null,
    auth: null,
    stopping: false,
    lastEventAt: Date.now(),
  };
  sessions.set(id, entry);
  try {
    await connect(entry);
    return entry;
  } catch (error) {
    sessions.delete(id);
    throw error;
  }
}

async function stopSession(entry) {
  entry.stopping = true;
  if (entry.timer) clearTimeout(entry.timer);
  try {
    await Promise.race([
      entry.socket?.logout(),
      new Promise((resolve) => setTimeout(resolve, 5_000)),
    ]);
  } catch {
    entry.socket?.end(undefined);
  }
  entry.socket?.signalRepository.close?.();
  sessions.delete(entry.id);
  await clearAuthState(entry.id);
  await postEvent({ type: "connection", connectionId: entry.id, status: "logged_out" });
}

async function requestBody(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 17 * 1024 * 1024) throw Object.assign(new Error("PAYLOAD_TOO_LARGE"), { status: 413 });
  return request.headers.get("content-type")?.startsWith("multipart/form-data")
    ? request.formData()
    : request.json();
}

async function sendMessage(entry, request) {
  if (entry.status !== "connected" || !entry.socket) {
    throw Object.assign(new Error("WHATSAPP_NOT_CONNECTED"), { status: 409 });
  }
  const body = await requestBody(request);
  let metadata = body;
  let file = null;
  if (body instanceof FormData) {
    try {
      metadata = JSON.parse(String(body.get("metadata") || ""));
    } catch {
      throw Object.assign(new Error("INVALID_MESSAGE"), { status: 400 });
    }
    file = body.get("file");
  }
  const to = typeof metadata.to === "string" && /^55\d{10,11}$/.test(metadata.to) ? metadata.to : null;
  if (!to || !["text", "image", "audio"].includes(metadata.type)) {
    throw Object.assign(new Error("INVALID_MESSAGE"), { status: 400 });
  }
  let content;
  if (metadata.type === "text") {
    if (typeof metadata.text !== "string" || !metadata.text.trim() || metadata.text.length > 4_096) {
      throw Object.assign(new Error("INVALID_MESSAGE"), { status: 400 });
    }
    content = { text: metadata.text };
  } else {
    if (!(file instanceof Blob)) throw Object.assign(new Error("INVALID_MESSAGE"), { status: 400 });
    const bytes = Buffer.from(await file.arrayBuffer());
    content = buildMessageContent(metadata, bytes, file.type);
  }
  const jid = `${to}@s.whatsapp.net`;
  let sent;
  try {
    sent = await entry.socket.sendMessage(jid, content);
  } catch (error) {
    console.error(JSON.stringify({
      event: "baileys_send_failed",
      connectionId: entry.id,
      type: metadata.type,
      name: error?.name || "unknown",
      message: String(error?.message || error).slice(0, 300),
    }));
    throw error;
  }
  if (!sent?.key.id) {
    console.error(JSON.stringify({
      event: "baileys_send_no_key",
      connectionId: entry.id,
      type: metadata.type,
      keys: sent ? Object.keys(sent) : [],
    }));
    throw new Error("WHATSAPP_SEND_UNKNOWN");
  }
  return { messageId: `${entry.id}:${sent.key.id}` };
}

// Pairing code: alternative to QR for devices that can't scan (mobile-first).
// Phone is normalized to digits; the worker enforces the Brazilian shape.
// ponytail: log only state/name, never the phone or code (PII rule).
async function requestPairingCode(entry, request) {
  if (!entry.socket) throw Object.assign(new Error("WHATSAPP_SESSION_NOT_READY"), { status: 409 });
  if (entry.auth?.state?.creds?.registered) throw Object.assign(new Error("WHATSAPP_ALREADY_REGISTERED"), { status: 409 });
  const body = await requestBody(request);
  const phone = typeof body?.phone === "string" ? body.phone.replace(/\D/g, "") : "";
  if (!/^55\d{10,11}$/.test(phone)) throw Object.assign(new Error("INVALID_PHONE"), { status: 400 });
  try {
    const code = await entry.socket.requestPairingCode(phone);
    entry.pairingCode = code;
    return { pairingCode: code };
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_pairing_failed", connectionId: entry.id, name: error?.name || "unknown" }));
    throw Object.assign(new Error("WHATSAPP_PAIRING_UNAVAILABLE"), { status: 503 });
  }
}

// Force-reconnect a silently hung socket (no close event, no traffic) without
// clearing auth — used by the DO heartbeat (P0-5).
async function restartSession(entry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.socket?.end(undefined);
  entry.socket?.signalRepository.close?.();
  entry.socket = null;
  entry.status = "reconnecting";
  entry.error = null;
  entry.lastEventAt = Date.now();
  await connect(entry);
  return entry;
}

async function route(request) {
  const url = new URL(request.url);
  if (url.pathname === "/health" && request.method === "GET") {
    const now = Date.now();
    return Response.json({
      ok: true,
      sessions: [...sessions.values()].map((e) => ({
        id: e.id,
        status: e.status,
        silentSeconds: Math.round((now - (e.lastEventAt || now)) / 1000),
      })),
    });
  }
  const match = url.pathname.match(/^\/sessions\/([0-9a-f-]{36})(?:\/(start|messages|pair|restart))?$/i);
  if (!match) return Response.json({ code: "NOT_FOUND" }, { status: 404 });
  const [, id, action] = match;
  if (action === "start" && request.method === "POST") {
    return Response.json(publicState(await startSession(id, true)));
  }
  const entry = sessions.get(id);
  if (!entry) return Response.json({ code: "WHATSAPP_SESSION_NOT_FOUND" }, { status: 404 });
  if (action === "pair" && request.method === "POST") {
    return Response.json(await requestPairingCode(entry, request));
  }
  if (action === "restart" && request.method === "POST") {
    return Response.json(publicState(await restartSession(entry)));
  }
  if (!action && request.method === "GET") return Response.json(publicState(entry));
  if (!action && request.method === "DELETE") {
    await stopSession(entry);
    return Response.json({ disconnected: true });
  }
  if (action === "messages" && request.method === "POST") {
    return Response.json(await sendMessage(entry, request));
  }
  return Response.json({ code: "METHOD_NOT_ALLOWED" }, { status: 405 });
}

const server = createServer(async (incoming, response) => {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > 17 * 1024 * 1024) throw Object.assign(new Error("PAYLOAD_TOO_LARGE"), { status: 413 });
      chunks.push(chunk);
    }
    const request = new Request(`http://container${incoming.url}`, {
      method: incoming.method,
      headers: incoming.headers,
      body: ["GET", "HEAD"].includes(incoming.method) ? undefined : Buffer.concat(chunks),
    });
    const result = await route(request);
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (error) {
    const status = Number(error?.status) || 500;
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ code: error?.message || "INTERNAL_ERROR" }));
  }
});

// Background re-flush of stranded spool entries every 60s.
setInterval(() => { flushSpool().catch(noop); }, 60_000).unref();

server.listen(PORT, "0.0.0.0", async () => {
  console.info(JSON.stringify({ event: "baileys_bridge_started", port: PORT }));
  await flushSpool().catch(noop);
  try {
    const response = await internalFetch("/sessions");
    if (!response.ok) throw new Error(`session_restore_${response.status}`);
    const { sessions: ids } = await response.json();
    for (const id of sessionsToRestore(ids)) {
      await startSession(id).catch((error) => {
        console.error(JSON.stringify({ event: "baileys_session_restore_failed", connectionId: id, name: error?.name || "unknown" }));
      });
    }
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_restore_failed", name: error?.name || "unknown" }));
  }
});
