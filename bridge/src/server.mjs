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
const starts = new Map();
let connectionEventSequence = 0;
let lastConnectionEventAt = 0;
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

function queueSessionEvent(entry, task) {
  const pending = entry.eventQueue.catch(noop).then(task);
  entry.eventQueue = pending.catch(noop);
  return pending;
}

function postSessionEvent(entry, value) {
  const occurredAt = Math.max(Date.now(), lastConnectionEventAt + 1);
  lastConnectionEventAt = occurredAt;
  const event = value.type === "connection"
    ? {
      ...value,
      occurredAt: new Date(occurredAt).toISOString(),
      eventSequence: ++connectionEventSequence,
    }
    : value;
  return queueSessionEvent(entry, () => postEvent(event));
}

function saveSessionCreds(entry, auth, update) {
  const pending = entry.authWrites.catch(noop).then(() => auth.saveCreds(update));
  entry.authWrites = pending.catch(noop);
  return pending;
}

async function clearSessionAuth(entry) {
  const previous = entry.authCleanup ?? Promise.resolve();
  const cleanup = previous.catch(noop).then(async () => {
    await entry.authPromise?.catch(noop);
    let lastError;
    for (const delay of [0, 1_000, 5_000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      try {
        if (entry.auth?.state?.keys?.clear) return await entry.auth.state.keys.clear();
        return await clearAuthState(entry.id);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  });
  entry.authCleanup = cleanup;
  return cleanup;
}

function retrySessionAuthCleanup(entry) {
  if (entry.cleanupTimer) return;
  entry.cleanupTimer = setTimeout(() => {
    entry.cleanupTimer = null;
    void clearSessionAuth(entry).then(() => {
      if (sessions.get(entry.id) !== entry) return;
      sessions.delete(entry.id);
      void postSessionEvent(entry, { type: "connection", connectionId: entry.id, status: "logged_out" })
        .catch((error) => console.error(JSON.stringify({ event: "baileys_connection_event_failed", name: error?.name || "unknown" })));
    }).catch((error) => {
      console.error(JSON.stringify({ event: "baileys_auth_clear_retry_failed", connectionId: entry.id, name: error?.name || "unknown" }));
      retrySessionAuthCleanup(entry);
    });
  }, 30_000);
}

// Re-flush events stranded past the 48s retry window (Worker was unreachable).
let spoolFlush = null;

async function flushSpool() {
  if (spoolFlush) return spoolFlush;
  const run = flushSpoolOnce();
  spoolFlush = run;
  try {
    await run;
  } finally {
    if (spoolFlush === run) spoolFlush = null;
  }
}

async function flushSpoolOnce() {
  const ids = await spoolIds();
  if (!ids.length) return;
  for (const id of ids) {
    const entry = await spoolRead(id);
    if (!entry) continue;
    const session = entry.value?.type === "connection" && typeof entry.value.connectionId === "string"
      ? sessions.get(entry.value.connectionId)
      : null;
    if (session) await queueSessionEvent(session, () => deliverEvent(id, entry.value, entry.file));
    else await deliverEvent(id, entry.value, entry.file);
  }
}

async function connect(entry) {
  if (entry.stopping) return;
  if (entry.connecting) return entry.connecting;
  const pending = connectOnce(entry);
  entry.connecting = pending;
  try {
    await pending;
  } finally {
    if (entry.connecting === pending) entry.connecting = null;
  }
}

async function connectOnce(entry) {
  if (entry.stopping) return;
  entry.timer = null;
  const generation = (entry.generation += 1);
  if (entry.authCleanup) await entry.authCleanup;
  await entry.auth?.retire?.();
  await entry.authWrites;
  const version = await resolveWaVersion();
  if (entry.stopping) return;
  console.info(JSON.stringify({ event: "baileys_web_version", connectionId: entry.id, version: version.join(".") }));
  const authPromise = remoteAuthState(entry.id);
  entry.authPromise = authPromise;
  const auth = await authPromise;
  entry.auth = auth;
  if (entry.stopping) {
    await auth.state.keys.clear().catch((error) => console.error(JSON.stringify({
      event: "baileys_auth_clear_failed",
      connectionId: entry.id,
      name: error?.name || "unknown",
    })));
    return;
  }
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
  if (entry.stopping) {
    socket.end(undefined);
    socket.signalRepository.close?.();
    return;
  }
  entry.socket = socket;
  const isCurrentSocket = () => !entry.stopping
    && sessions.get(entry.id) === entry
    && entry.generation === generation
    && entry.socket === socket;
  const isCurrentGeneration = () => !entry.stopping
    && sessions.get(entry.id) === entry
    && entry.generation === generation;
  socket.ev.on("creds.update", (update) => {
    if (!isCurrentSocket()) return;
    void saveSessionCreds(entry, auth, update).catch((error) => console.error(JSON.stringify({
      event: "baileys_auth_persist_failed",
      connectionId: entry.id,
      name: error?.name || "unknown",
    })));
  });
  socket.ev.on("connection.update", (update) => {
    void (async () => {
      if (!isCurrentSocket()) return;
      entry.lastEventAt = Date.now();
      if (update.qr) {
        const qr = await qrDataUrl(update.qr);
        if (!isCurrentSocket()) return;
        entry.status = "pending";
        entry.qr = qr;
        entry.error = null;
      }
      if (!isCurrentSocket()) return;
      if (update.connection === "open") {
        entry.status = "connected";
        entry.socketOpen = true;
        entry.qr = null;
        entry.pairingCode = null;
        entry.error = null;
        entry.attempt = 0;
        entry.displayPhone = phoneFromJid(auth.state.creds.me?.id);
        void postSessionEvent(entry, { type: "connection", connectionId: entry.id, status: "connected", displayPhone: entry.displayPhone })
          .catch((error) => console.error(JSON.stringify({ event: "baileys_connection_event_failed", name: error?.name || "unknown" })));
      }
      if (update.connection !== "close") return;
      await saveSessionCreds(entry, auth).catch((error) => console.error(JSON.stringify({
        event: "baileys_auth_persist_failed",
        connectionId: entry.id,
        name: error?.name || "unknown",
      })));
      if (!isCurrentSocket()) return;
      entry.socketOpen = false;
      entry.socket = null;
      socket.signalRepository.close?.();
      const code = disconnectCode(update.lastDisconnect?.error);
      console.error(JSON.stringify({ event: "baileys_connection_closed", connectionId: entry.id, code }));
      if (!shouldReconnect(code)) {
        try {
          await clearSessionAuth(entry);
        } catch (error) {
          entry.stopping = true;
          entry.status = "failed";
          entry.error = "Não foi possível limpar a sessão antiga.";
          console.error(JSON.stringify({ event: "baileys_auth_clear_failed", connectionId: entry.id, name: error?.name || "unknown" }));
          void postSessionEvent(entry, { type: "connection", connectionId: entry.id, status: "failed" })
            .catch((caught) => console.error(JSON.stringify({ event: "baileys_connection_event_failed", name: caught?.name || "unknown" })));
          retrySessionAuthCleanup(entry);
          return;
        }
        if (!isCurrentGeneration()) return;
        sessions.delete(entry.id);
        void postSessionEvent(entry, { type: "connection", connectionId: entry.id, status: "logged_out" })
          .catch((error) => console.error(JSON.stringify({ event: "baileys_connection_event_failed", name: error?.name || "unknown" })));
        return;
      }
      if (!isCurrentGeneration()) return;
      entry.status = "reconnecting";
      entry.qr = null;
      // The forced restart right after a successful pairing is expected, not an error.
      entry.error = isExpectedRestart(code)
        ? null
        : "Não foi possível manter a conexão. Tentando novamente.";
      const delay = reconnectDelay(entry.attempt);
      entry.attempt += 1;
      entry.timer = setTimeout(() => connect(entry).catch((error) => scheduleAfterConnectFailure(entry, error)), delay * 1_000);
      void postSessionEvent(entry, { type: "connection", connectionId: entry.id, status: "reconnecting", disconnectCode: code })
        .catch((error) => console.error(JSON.stringify({ event: "baileys_connection_event_failed", name: error?.name || "unknown" })));
    })().catch((error) => console.error(JSON.stringify({
      event: "baileys_connection_handler_failed",
      connectionId: entry.id,
      name: error?.name || "unknown",
    })));
  });
  socket.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify" || !isCurrentSocket()) return;
    entry.lastEventAt = Date.now();
    for (const message of messages) void handleIncoming(entry, socket, message);
  });
  socket.ev.on("messages.update", (updates) => {
    if (!isCurrentSocket()) return;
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
      }).catch((error) => console.error(JSON.stringify({ event: "baileys_status_event_failed", name: error?.name || "unknown" })));
    }
  });
}

function scheduleAfterConnectFailure(entry, error) {
  if (entry.stopping || !sessions.has(entry.id)) return;
  entry.socketOpen = false;
  entry.socket = null;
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
    if (entry.stopping || entry.socket !== socket) return;
    const { file, ...event } = normalized;
    await postEvent({ type: "message", connectionId: entry.id, ...event }, file);
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_message_failed", connectionId: entry.id, name: error?.name || "unknown" }));
  }
}

async function discardPendingSession(entry) {
  entry.stopping = true;
  entry.socketOpen = false;
  if (entry.timer) clearTimeout(entry.timer);
  entry.socket?.end(undefined);
  entry.socket?.signalRepository.close?.();
  try {
    await clearSessionAuth(entry);
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_auth_clear_failed", connectionId: entry.id, name: error?.name || "unknown" }));
    retrySessionAuthCleanup(entry);
    throw error;
  }
  if (sessions.get(entry.id) === entry) sessions.delete(entry.id);
}

async function startSession(id, fresh = false) {
  const pending = starts.get(id);
  if (pending) return pending;
  const run = startSessionOnce(id, fresh);
  starts.set(id, run);
  try {
    return await run;
  } finally {
    if (starts.get(id) === run) starts.delete(id);
  }
}

async function startSessionOnce(id, fresh = false) {
  const current = sessions.get(id);
  if (current) {
    if (current.stopping) {
      await (current.stopPromise ?? current.authCleanup);
      if (sessions.get(id) === current) sessions.delete(id);
    } else {
      if (!fresh || current.status === "connected"
        || (current.status === "pending" && current.auth?.state.creds.me?.id)) return current;
      await discardPendingSession(current);
    }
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
    socketOpen: false,
    auth: null,
    authPromise: null,
    authWrites: Promise.resolve(),
    authCleanup: null,
    cleanupTimer: null,
    stopping: false,
    stopPromise: null,
    connecting: null,
    generation: 0,
    eventQueue: Promise.resolve(),
    lastEventAt: Date.now(),
  };
  sessions.set(id, entry);
  try {
    await connect(entry);
    return entry;
  } catch (error) {
    if (sessions.get(id) === entry) sessions.delete(id);
    throw error;
  }
}

async function stopSession(entry, notify = true) {
  if (!entry.stopPromise) {
    entry.stopping = true;
    entry.stopPromise = stopSessionOnce(entry);
  }
  try {
    await entry.stopPromise;
  } catch (error) {
    entry.stopPromise = null;
    entry.stopping = false;
    throw error;
  }
  if (notify && !entry.stopNotified) {
    entry.stopNotified = true;
    void postSessionEvent(entry, {
      type: "connection",
      connectionId: entry.id,
      status: "logged_out",
    }).catch((error) => {
      console.error(JSON.stringify({ event: "baileys_logout_event_failed", name: error?.name || "unknown" }));
    });
  }
}

async function stopSessionOnce(entry) {
  entry.socketOpen = false;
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
  try {
    await clearSessionAuth(entry);
  } catch (error) {
    console.error(JSON.stringify({ event: "baileys_auth_clear_failed", connectionId: entry.id, name: error?.name || "unknown" }));
    retrySessionAuthCleanup(entry);
    throw error;
  }
  sessions.delete(entry.id);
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

// Force-reconnect a socket found closed by the DO heartbeat without clearing auth.
async function restartSession(entry) {
  if (entry.stopping) throw Object.assign(new Error("WHATSAPP_SESSION_STOPPING"), { status: 409 });
  if (entry.timer) clearTimeout(entry.timer);
  const socket = entry.socket;
  entry.socketOpen = false;
  entry.socket = null;
  entry.status = "reconnecting";
  entry.error = null;
  entry.lastEventAt = Date.now();
  socket?.end(undefined);
  socket?.signalRepository.close?.();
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
        socketOpen: e.socketOpen === true,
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
    await stopSession(entry, request.headers.get("x-umi-suppress-event") !== "1");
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
