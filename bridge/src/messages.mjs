import {
  downloadMediaMessage,
  normalizeMessageContent,
  proto,
  toNumber,
} from "baileys";
import { createHash } from "node:crypto";

const INDIVIDUAL = "@s.whatsapp.net";
const BLOCKED_SUFFIXES = ["@g.us", "@broadcast", "@newsletter"];

export function isIndividualJid(jid) {
  return typeof jid === "string"
    && jid.endsWith(INDIVIDUAL)
    && jid !== "status@broadcast"
    && !BLOCKED_SUFFIXES.some((suffix) => jid.endsWith(suffix));
}

function jidPhone(jid) {
  if (!isIndividualJid(jid)) return null;
  const phone = jid.slice(0, -INDIVIDUAL.length).split(":", 1)[0];
  return /^55\d{10,11}$/.test(phone) ? phone : null;
}

function contactName(message) {
  const name = typeof message?.pushName === "string" ? message.pushName.trim() : "";
  return name ? name.slice(0, 160) : null;
}

export async function resolveBrazilianPhone(socket, key) {
  const direct = jidPhone(key.remoteJidAlt) ?? jidPhone(key.remoteJid);
  if (direct) return direct;
  if (typeof key.remoteJid !== "string" || !key.remoteJid.endsWith("@lid")) return null;
  const mapped = await socket.signalRepository.lidMapping.getPNForLID(key.remoteJid);
  return jidPhone(mapped);
}

export function receiptStatus(status) {
  if (status === proto.WebMessageInfo.Status.SERVER_ACK) return "sent";
  if (status === proto.WebMessageInfo.Status.DELIVERY_ACK) return "delivered";
  if (status === proto.WebMessageInfo.Status.READ || status === proto.WebMessageInfo.Status.PLAYED) return "read";
  if (status === proto.WebMessageInfo.Status.ERROR) return "failed";
  return null;
}

export async function normalizeIncomingMessage(socket, message, logger) {
  if (!message?.message || message.key?.fromMe) return null;
  const remoteJid = message.key?.remoteJid;
  if (typeof remoteJid !== "string" || remoteJid === "status@broadcast"
    || BLOCKED_SUFFIXES.some((suffix) => remoteJid.endsWith(suffix))) return null;
  const from = await resolveBrazilianPhone(socket, message.key);
  if (!from || !message.key.id) {
    console.info(JSON.stringify({ event: "baileys_message_ignored", reason: "unresolved_brazilian_phone" }));
    return null;
  }
  const content = normalizeMessageContent(message.message);
  if (!content) return null;
  const seconds = toNumber(message.messageTimestamp);
  if (!Number.isFinite(seconds) || seconds < 946_684_800 || seconds > 4_102_444_800) return null;
  const timestamp = new Date(seconds * 1_000).toISOString();
  const name = contactName(message);
  if (content.conversation || content.extendedTextMessage?.text) {
    const text = (content.conversation ?? content.extendedTextMessage?.text ?? "").trim();
    return text ? {
      messageId: message.key.id,
      from,
      timestamp,
      messageType: "text",
      text,
      ...(name ? { contactName: name } : {}),
      file: null,
    } : null;
  }
  if (content.imageMessage) {
    const file = await downloadMediaMessage(message, "buffer", {}, {
      logger,
      reuploadRequest: socket.updateMediaMessage,
    });
    if (file.byteLength > 5 * 1024 * 1024) throw new Error("image_too_large");
    return {
      messageId: message.key.id,
      from,
      timestamp,
      messageType: "image",
      text: content.imageMessage.caption?.trim() || "Imagem enviada pelo cliente.",
      ...(name ? { contactName: name } : {}),
      file,
      mimeType: content.imageMessage.mimetype || "image/jpeg",
      sha256: createHash("sha256").update(file).digest("hex"),
    };
  }
  if (content.audioMessage) {
    const file = await downloadMediaMessage(message, "buffer", {}, {
      logger,
      reuploadRequest: socket.updateMediaMessage,
    });
    if (file.byteLength > 16 * 1024 * 1024) throw new Error("audio_too_large");
    return {
      messageId: message.key.id,
      from,
      timestamp,
      messageType: "audio",
      text: null,
      ...(name ? { contactName: name } : {}),
      file,
      mimeType: content.audioMessage.mimetype || "audio/ogg; codecs=opus",
      sha256: createHash("sha256").update(file).digest("hex"),
    };
  }
  const hasUserContent = Object.keys(content).some((key) => ![
    "protocolMessage", "senderKeyDistributionMessage", "messageContextInfo",
  ].includes(key));
  return hasUserContent
    ? {
      messageId: message.key.id,
      from,
      timestamp,
      messageType: "unsupported",
      text: null,
      ...(name ? { contactName: name } : {}),
      file: null,
    }
    : null;
}

export function buildMessageContent(metadata, bytes, fileMimeType) {
  if (metadata.type === "image") {
    return {
      image: bytes,
      caption: typeof metadata.caption === "string" ? metadata.caption : undefined,
      mimetype: fileMimeType,
    };
  }
  return {
    audio: bytes,
    mimetype: fileMimeType,
    ptt: Boolean(metadata.voice),
  };
}
