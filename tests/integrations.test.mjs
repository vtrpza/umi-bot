import assert from "node:assert/strict";
import test from "node:test";
import {
  downloadWhatsAppMedia,
  isWithinCustomerServiceWindow,
  readVerifiedMetaWebhook,
  routeInboundMessage,
  sendWhatsAppMedia,
  validateMetaWebhookChallenge,
} from "../worker/meta.ts";
import {
  ASAAS_PLANS,
  createHostedCheckout,
  readVerifiedAsaasWebhook,
} from "../worker/asaas.ts";

async function metaSignature(secret, body) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return `sha256=${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

test("valida e normaliza webhook Meta sem confiar no body", async () => {
  const secret = "meta-secret";
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{
      id: "123456789",
      changes: [{
        field: "messages",
        value: {
          metadata: { phone_number_id: "987654321" },
          contacts: [{ wa_id: "5511999999999", profile: { name: "Maria Cliente" } }],
          messages: [{
            id: "wamid.12345678",
            from: "5511999999999",
            timestamp: "1784581200",
            type: "text",
            text: { body: "Olá" },
          }, {
            id: "wamid.image123",
            from: "5511999999999",
            timestamp: "1784581200",
            type: "image",
            image: {
              id: "2754859441498128",
              mime_type: "image/jpeg",
              sha256: "81d3bd8a8db4868c9520ed47186e8b7c5789e61ff79f7f834be6950b808a90d3",
              caption: "Vestido azul",
            },
          }, {
            id: "wamid.audio123",
            from: "5511999999999",
            timestamp: "1784581200",
            type: "audio",
            audio: {
              id: "2754859441498129",
              mime_type: "audio/ogg; codecs=opus",
              sha256: "91d3bd8a8db4868c9520ed47186e8b7c5789e61ff79f7f834be6950b808a90d4",
            },
          }],
        },
      }],
    }],
  });
  const request = new Request("https://umi.example/webhooks/meta", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": await metaSignature(secret, body),
    },
    body,
  });
  const events = await readVerifiedMetaWebhook(request, secret, "2026-07-21T12:00:00Z");
  assert.equal(events.length, 3);
  assert.equal(events[0].eventKey, "meta:message:wamid.12345678");
  assert.equal(events[0].text, "Olá");
  assert.equal(events[0].contactName, "Maria Cliente");
  assert.equal(events[0].media, null);
  assert.deepEqual(events[1].media, {
    id: "2754859441498128",
    mimeType: "image/jpeg",
    sha256: "81d3bd8a8db4868c9520ed47186e8b7c5789e61ff79f7f834be6950b808a90d3",
    caption: "Vestido azul",
  });
  assert.equal(events[2].media.mimeType, "audio/ogg; codecs=opus");
});

test("baixa mídia Meta vinculada ao telefone e confirma bytes, MIME e hash", async () => {
  const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");
  const calls = [];
  const result = await downloadWhatsAppMedia({
    apiVersion: "v26.0",
    phoneNumberId: "987654321",
    accessToken: "meta-token",
    type: "image",
    media: { id: "2754859441498128", mimeType: "image/png", sha256, caption: null },
  }, async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith("https://graph.facebook.com/")) {
      return Response.json({
        messaging_product: "whatsapp",
        id: "2754859441498128",
        mime_type: "image/png",
        sha256,
        file_size: String(bytes.byteLength),
        url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=2754859441498128",
      });
    }
    return new Response(bytes, {
      headers: { "content-type": "image/png", "content-length": String(bytes.byteLength) },
    });
  });
  assert.equal(result.bytes, bytes.byteLength);
  assert.equal(result.file.type, "image/png");
  assert.equal(new URL(calls[0].url).searchParams.get("phone_number_id"), "987654321");
  assert.equal(new Headers(calls[1].init.headers).get("authorization"), "Bearer meta-token");
  assert.equal(calls[1].init.redirect, "error");
});

test("faz upload e envia imagem e áudio pelo helper compartilhado", async () => {
  const png = new Blob([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ], { type: "image/png" });
  const oggBytes = new Uint8Array(32);
  oggBytes.set(new TextEncoder().encode("OggS"), 0);
  oggBytes.set(new TextEncoder().encode("OpusHead"), 12);
  const ogg = new Blob([oggBytes], { type: "audio/ogg; codecs=opus" });
  const messageBodies = [];
  let upload = 0;
  const fetcher = async (input, init = {}) => {
    const url = String(input);
    if (url.endsWith("/media")) {
      upload += 1;
      assert.ok(init.body instanceof FormData);
      assert.equal(init.body.get("messaging_product"), "whatsapp");
      return Response.json({ id: `275485944149812${upload}` });
    }
    messageBodies.push(JSON.parse(String(init.body)));
    return Response.json({ messages: [{ id: `wamid.media${messageBodies.length}` }] });
  };
  const shared = {
    apiVersion: "v26.0",
    phoneNumberId: "987654321",
    accessToken: "meta-token",
    to: "5511999999999",
    lastInboundAt: Date.now(),
  };
  await sendWhatsAppMedia({ ...shared, type: "image", file: png, caption: "R$ 99,90" }, fetcher);
  await sendWhatsAppMedia({ ...shared, type: "audio", file: ogg, voice: true }, fetcher);
  assert.equal(messageBodies[0].type, "image");
  assert.equal(messageBodies[0].image.caption, "R$ 99,90");
  assert.equal(messageBodies[1].type, "audio");
  assert.equal(messageBodies[1].audio.voice, true);
});

test("aplica challenge, handoff e janela de 24 horas", async () => {
  const url = new URL("https://umi.example/webhooks/meta?hub.mode=subscribe&hub.verify_token=token&hub.challenge=42");
  assert.equal(await validateMetaWebhookChallenge(url, "token"), "42");
  assert.deepEqual(routeInboundMessage({ messageType: "text", text: "quero HUMANO" }, "bot"), {
    action: "handoff",
    reason: "human_requested",
  });
  assert.deepEqual(routeInboundMessage({ messageType: "image", text: null }, "bot"), {
    action: "handoff",
    reason: "invalid_image",
  });
  assert.deepEqual(routeInboundMessage({ messageType: "image", text: "Imagem enviada pelo cliente." }, "bot"), {
    action: "reply",
    reason: "image",
  });
  const now = Date.UTC(2026, 6, 21, 12);
  assert.equal(isWithinCustomerServiceWindow(now - 23 * 60 * 60_000, now), true);
  assert.equal(isWithinCustomerServiceWindow(now - 25 * 60 * 60_000, now), false);
});

test("checkout usa catálogo do servidor e webhook Asaas é idempotency-ready", async () => {
  assert.deepEqual(
    Object.values(ASAAS_PLANS).map(({ monthlyCents, annualCents }) => [monthlyCents, annualCents]),
    [[19_668, 196_680], [39_468, 394_680], [79_068, 790_680]],
  );
  let sent;
  const checkout = await createHostedCheckout({
    environment: "sandbox",
    apiKey: "sandbox-key",
    workspaceId: "workspace_123",
    planCode: "essential",
    billingPeriod: "monthly",
    successUrl: "https://umi.example/app?billing=success",
    cancelUrl: "https://umi.example/precos",
    expiredUrl: "https://umi.example/precos?expired=1",
    now: "2026-07-21T12:00:00Z",
  }, async (_url, init) => {
    sent = JSON.parse(String(init.body));
    return Response.json({ id: "chk_12345", link: "https://sandbox.asaas.com/checkout/123" });
  });
  assert.equal(checkout.planCode, "essential");
  assert.equal(sent.items[0].value, ASAAS_PLANS.essential.monthlyCents / 100);
  assert.deepEqual(sent.billingTypes, ["CREDIT_CARD"]);

  const body = JSON.stringify({
    id: "evt_12345",
    event: "PAYMENT_CONFIRMED",
    payment: { id: "pay_12345", externalReference: "workspace_123" },
  });
  const event = await readVerifiedAsaasWebhook(new Request("https://umi.example/webhooks/asaas", {
    method: "POST",
    headers: { "content-type": "application/json", "asaas-access-token": "hook-secret" },
    body,
  }), "hook-secret", "2026-07-21T12:00:00Z");
  assert.equal(event?.eventKey, "asaas:evt_12345");
  assert.equal(event?.entitlementState, "confirmed");

  const deletedPayment = await readVerifiedAsaasWebhook(new Request("https://umi.example/webhooks/asaas", {
    method: "POST",
    headers: { "content-type": "application/json", "asaas-access-token": "hook-secret" },
    body: JSON.stringify({
      id: "evt_deleted_12345",
      event: "PAYMENT_DELETED",
      payment: { id: "pay_12345", externalReference: "workspace_123" },
    }),
  }), "hook-secret", "2026-07-21T12:01:00Z");
  assert.equal(deletedPayment, null, "excluir uma cobrança não cancela a assinatura recorrente");
});
