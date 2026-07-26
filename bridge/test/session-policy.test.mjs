import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { DisconnectReason, getCompanionPlatformId } from "baileys";
import {
  canStartSession,
  isExpectedRestart,
  PAIRING_BROWSER,
  PAIRING_QR_TIMEOUT_MS,
  qrDataUrl,
  reconnectDelay,
  sessionsToRestore,
  shouldReconnect,
} from "../src/session-policy.mjs";

test("enforces ten sessions and restores at most ten isolated IDs", () => {
  assert.equal(canStartSession(9), true);
  assert.equal(canStartSession(10), false);
  assert.equal(canStartSession(10, true), true);
  assert.deepEqual(sessionsToRestore(Array.from({ length: 12 }, (_, index) => `session-${index}`)),
    Array.from({ length: 10 }, (_, index) => `session-${index}`));
});

test("reconnect schedule caps at thirty seconds and logged out never reconnects", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 99].map(reconnectDelay), [1, 2, 5, 10, 30, 30]);
  assert.equal(shouldReconnect(DisconnectReason.loggedOut), false);
  assert.equal(shouldReconnect(DisconnectReason.restartRequired), true);
  assert.equal(isExpectedRestart(DisconnectReason.restartRequired), true);
  assert.equal(isExpectedRestart(DisconnectReason.timedOut), false);
  assert.equal(isExpectedRestart(DisconnectReason.loggedOut), false);
});

test("generates an in-memory QR data URL preserving the WA deep link", async () => {
  assert.deepEqual(PAIRING_BROWSER.slice(0, 2), ["Ubuntu", "Chrome"]);
  assert.equal(getCompanionPlatformId(PAIRING_BROWSER), "1");
  assert.equal(PAIRING_QR_TIMEOUT_MS, 60_000);
  const raw = await qrDataUrl("one,two,three,four,1");
  const deepLink = await qrDataUrl("https://wa.me/settings/linked_devices#one,two,three,four,1");
  assert.match(raw, /^data:image\/png;base64,/);
  assert.match(deepLink, /^data:image\/png;base64,/);
  assert.notEqual(deepLink, raw);
  assert.equal(await qrDataUrl("https://wa.me/settings/linked_devices#one,two,three,four,1"), deepLink);
});

test("persists credentials before reconnecting after the first pairing", async () => {
  const source = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(source, /fetchLatestWaWebVersion\(\)/);
  assert.match(source, /version: latest\.version/);
  assert.doesNotMatch(source, /shouldSyncHistoryMessage/);
  const closeHandler = source.slice(source.indexOf('if (update.connection !== "close") return;'));
  assert.ok(closeHandler.indexOf("await saveSessionCreds(entry, auth)") < closeHandler.indexOf("setTimeout(() => connect(entry)"));
  assert.match(closeHandler, /status: "reconnecting", disconnectCode: code/);
  assert.match(closeHandler, /isExpectedRestart\(code\)/);
});

test("regenerating a pending QR discards its previous auth state", async () => {
  const source = await readFile(new URL("../src/server.mjs", import.meta.url), "utf8");
  assert.match(source, /async function startSessionOnce\(id, fresh = false\)/);
  assert.match(source, /if \(current\.stopping\) \{\s+await \(current\.stopPromise \?\? current\.authCleanup\);/);
  assert.match(source, /if \(!fresh \|\| current\.status === "connected"\s+\|\| \(current\.status === "pending" && current\.auth\?\.state\.creds\.me\?\.id\)\) return current;/);
  assert.match(source, /startSession\(id, true\)/);
});
