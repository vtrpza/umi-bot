import { Browsers, DisconnectReason } from "baileys";
import QRCode from "qrcode";

export const MAX_SESSIONS = 10;
export const PAIRING_BROWSER = Browsers.ubuntu("Chrome");
export const PAIRING_QR_TIMEOUT_MS = 60_000;
const RECONNECT_DELAYS = [1, 2, 5, 10, 30];

export function canStartSession(size, alreadyExists = false) {
  return alreadyExists || size < MAX_SESSIONS;
}

export function reconnectDelay(attempt) {
  return RECONNECT_DELAYS[Math.min(Math.max(0, attempt), RECONNECT_DELAYS.length - 1)];
}

export function shouldReconnect(code) {
  return code !== DisconnectReason.loggedOut;
}

export function isExpectedRestart(code) {
  return code === DisconnectReason.restartRequired;
}

export function sessionsToRestore(ids) {
  return [...new Set(ids)].slice(0, MAX_SESSIONS);
}

// Baileys already emits the WA-Web-compliant payload
// (https://wa.me/settings/linked_devices#ref,noise,identity,adv,platform).
// The phone app rejects legacy stripped payloads, so encode it verbatim.
export function qrDataUrl(value) {
  return QRCode.toDataURL(value, { width: 320, margin: 4, errorCorrectionLevel: "L" });
}
