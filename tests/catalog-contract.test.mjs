import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../worker/api.ts", import.meta.url), "utf8");
const router = await readFile(new URL("../worker/integration-router.ts", import.meta.url), "utf8");

test("criação de produto é idempotente e atualização usa compare-and-swap", () => {
  assert.match(api, /function productIdempotencyKey/);
  assert.match(api, /crypto\.subtle\.digest\([\s\S]*"SHA-256"/);
  assert.match(api, /"idempotent-replay": "true"/);
  assert.match(api, /WHERE id = \?10 AND workspace_id = \?11 AND updated_at = \?12/);
  assert.match(api, /DELETE FROM products WHERE id = \?1 AND workspace_id = \?2 AND updated_at = \?3/);
  assert.match(api, /`catalog-product-created:\$\{id\}`/);
  assert.match(api, /'media\.cleanup\.pending'/);
  assert.match(api, /completeMediaCleanup/);
  assert.match(api, /SELECT 1 AS found FROM products WHERE workspace_id = \?1 AND image_key = \?2/);
});

test("mídia é preservada antes de handoff e a retenção drena lotes", () => {
  const inboundStart = router.indexOf("async function processWhatsAppInbound");
  const inboundEnd = router.indexOf("async function processAsaasEntitlement", inboundStart);
  const inbound = router.slice(inboundStart, inboundEnd);
  const cached = inbound.indexOf("await cacheInboundMedia");
  const human = inbound.indexOf('row.mode === "human"');
  const unsupported = inbound.indexOf("unsupported_audio_format");
  const reservation = inbound.indexOf("await reserveAiReply");

  assert.ok(cached > -1 && cached < human && human < unsupported && unsupported < reservation);
  assert.match(router, /async function cleanupPendingProductMedia/);
  assert.match(router, /for \(let batch = 0; batch < 10; batch \+= 1\)/);
  assert.match(router, /if \(backlog\) console\.error\([\s\S]*expired_media_cleanup_backlog/);
});

test("resposta de catálogo descarta texto livre e relê dados confirmados", () => {
  assert.match(router, /if \(result\.decision\.productIds\.length && products\.length !== result\.decision\.productIds\.length\)[\s\S]*catalog_selection_stale/);
  assert.match(router, /catalog_image_missing[\s\S]*sendWhatsAppReply\(db, env, event, row, fallbackText, "catalog-fallback"\)/);
  assert.match(router, /suffix \? `out:\$\{row\.message_id\}:\$\{suffix\}`/);
  assert.match(router, /fallbackId[\s\S]*\["sent", "delivered", "read"\]\.includes\(fallbackStatus/);
  assert.match(router, /row\.disclosure_sent_at === null[\s\S]*"catalog-disclosure"[\s\S]*row\.disclosure_sent_at = Date\.now\(\)/);
  assert.match(router, /status IN \('pending', 'sent', 'delivered', 'read'\)[\s\S]*substr\(id, -length\(\?3\)\) = \?3/);
  assert.match(router, /contextualReply \?\? fallbackText, "catalog-repeat"/);
  assert.match(router, /\[Produto já exibido: \$\{shownProductId\}\]/);
  assert.match(router, /hasWhatsAppMediaSignature\(signature, file\.type\)/);
  assert.match(router, /current\.length !== products\.length/);
  assert.match(router, /products\.length !== result\.decision\.productIds\.length/);
  assert.match(router, /if \(products\.length\) \{[\s\S]*sendCatalogReplies\(db, env, event, row, products, replyText\)/);
  assert.doesNotMatch(router, /Aqui estão os dados confirmados deste item/);
  assert.match(api, /const latestCatalog = await catalogRows/);
  assert.match(api, /result\.decision\.replyText = products\.map\(productTestLine\)\.join/);
});
