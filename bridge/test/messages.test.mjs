import assert from "node:assert/strict";
import test from "node:test";
import { proto } from "baileys";
import {
  isIndividualJid,
  normalizeIncomingMessage,
  receiptStatus,
  resolveBrazilianPhone,
} from "../src/messages.mjs";

const logger = { child() { return this; } };

test("accepts individual Brazilian contacts and filters non-conversation JIDs", async () => {
  assert.equal(isIndividualJid("5511999999999@s.whatsapp.net"), true);
  for (const jid of ["120363@g.us", "status@broadcast", "123@broadcast", "123@newsletter"])
    assert.equal(isIndividualJid(jid), false);

  const socket = { signalRepository: { lidMapping: { getPNForLID: async () => "5511888888888@s.whatsapp.net" } } };
  assert.equal(await resolveBrazilianPhone(socket, { remoteJid: "123@lid" }), "5511888888888");
  assert.equal(await resolveBrazilianPhone(socket, { remoteJid: "123@lid", remoteJidAlt: "5511777777777@s.whatsapp.net" }), "5511777777777");
  assert.equal(await resolveBrazilianPhone(socket, { remoteJid: "123@lid", remoteJidAlt: "14155550100@s.whatsapp.net" }), "5511888888888");
});

test("normalizes text and ignores fromMe, groups and status", async () => {
  const socket = { signalRepository: { lidMapping: { getPNForLID: async () => null } } };
  const base = {
    key: { id: "ABC123", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
    pushName: "Maria Cliente",
    messageTimestamp: 1_784_761_200,
    message: { conversation: "  Olá  " },
  };
  assert.deepEqual(await normalizeIncomingMessage(socket, base, logger), {
    messageId: "ABC123",
    from: "5511999999999",
    contactName: "Maria Cliente",
    timestamp: "2026-07-22T23:00:00.000Z",
    messageType: "text",
    text: "Olá",
    file: null,
  });
  assert.equal(await normalizeIncomingMessage(socket, { ...base, key: { ...base.key, fromMe: true } }, logger), null);
  assert.equal(await normalizeIncomingMessage(socket, { ...base, key: { ...base.key, remoteJid: "123@g.us" } }, logger), null);
  assert.equal(await normalizeIncomingMessage(socket, { ...base, key: { ...base.key, remoteJid: "status@broadcast" } }, logger), null);
});

test("maps Baileys receipts to persisted WhatsApp states", () => {
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.SERVER_ACK), "sent");
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.DELIVERY_ACK), "delivered");
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.READ), "read");
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.PLAYED), "read");
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.ERROR), "failed");
  assert.equal(receiptStatus(proto.WebMessageInfo.Status.PENDING), null);
});
