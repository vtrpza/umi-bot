import assert from "node:assert/strict";
import test from "node:test";
import {
  isWithinCustomerServiceWindow,
  readVerifiedMetaWebhook,
  routeInboundMessage,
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
          messages: [{
            id: "wamid.12345678",
            from: "5511999999999",
            timestamp: "1784581200",
            type: "text",
            text: { body: "Olá" },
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
  assert.equal(events.length, 1);
  assert.equal(events[0].eventKey, "meta:message:wamid.12345678");
  assert.equal(events[0].text, "Olá");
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
    reason: "unsupported_media",
  });
  const now = Date.UTC(2026, 6, 21, 12);
  assert.equal(isWithinCustomerServiceWindow(now - 23 * 60 * 60_000, now), true);
  assert.equal(isWithinCustomerServiceWindow(now - 25 * 60 * 60_000, now), false);
});

test("checkout usa catálogo do servidor e webhook Asaas é idempotency-ready", async () => {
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
