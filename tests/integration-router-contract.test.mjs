import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(
  new URL("../worker/integration-router.ts", import.meta.url),
  "utf8",
);
const start = source.indexOf("async function completeMetaConnection");
const end = source.indexOf("async function disconnectMeta", start);
const completeMetaConnection = source.slice(start, end);

test("Embedded Signup reserva a conexão antes da inscrição e não sobrescreve conexão ativa", () => {
  const reservation = completeMetaConnection.indexOf("INSERT INTO whatsapp_connections");
  const subscription = completeMetaConnection.indexOf("await subscribeWhatsAppBusinessAccount");

  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  assert.ok(reservation > -1 && reservation < subscription);
  assert.match(
    completeMetaConnection,
    /ON CONFLICT\(workspace_id\) DO UPDATE SET[\s\S]*WHERE whatsapp_connections\.status = 'disconnected'/,
  );
  assert.match(completeMetaConnection, /WHATSAPP_CONNECTION_IN_PROGRESS/);
  assert.match(
    completeMetaConnection,
    /UPDATE whatsapp_connections[\s\S]*status = 'connected'[\s\S]*WHERE id = \?3[\s\S]*status = 'pending'/,
  );
});

test("Embedded Signup desfaz a inscrição Meta quando a persistência posterior falha", () => {
  const subscription = completeMetaConnection.indexOf("await subscribeWhatsAppBusinessAccount");
  const compensation = completeMetaConnection.indexOf(
    "await unsubscribeMeta(env, completed.wabaId)",
    subscription,
  );

  assert.ok(subscription > -1 && compensation > subscription);
  assert.match(completeMetaConnection, /if \(subscriptionAttempted\)/);
  assert.match(
    completeMetaConnection,
    /meta_signup_compensation_failed[\s\S]*UPDATE whatsapp_connections SET status = 'failed'/,
  );
  assert.match(
    completeMetaConnection,
    /DELETE FROM whatsapp_connections[\s\S]*WHERE id = \?1 AND workspace_id = \?2/,
  );
});

test("consumer compartilhado persiste a decisão antes dos efeitos e coalesce por ordem", () => {
  const processStart = source.indexOf("async function processWhatsAppInbound");
  const processEnd = source.indexOf("async function processAsaasEntitlement", processStart);
  const inbound = source.slice(processStart, processEnd);
  const model = inbound.indexOf("await runAgentDecision");
  const persisted = inbound.indexOf("await persistAgentResult", model);
  const usage = inbound.indexOf("await recordAgentUsage", persisted);
  const lead = inbound.indexOf("await saveLead", usage);

  assert.ok(model > -1 && persisted > model && usage > persisted && lead > usage);
  assert.match(inbound, /let result = await persistedAgentResult/);
  assert.match(inbound, /coalesce\(provider_timestamp, created_at\) > \?3/);
  assert.match(inbound, /ORDER BY coalesce\(provider_timestamp, created_at\) DESC/);
});

test("opt-out é inequívoco, reversível e bloqueia o envio final", () => {
  assert.match(source, /\^\(\?:SAIR\|PARAR\|CANCELAR\)\[\.! \]\*\$/);
  assert.match(source, /conversation\.reopted_in/);
  assert.match(source, /consent_provider_timestamp IS NULL OR consent_provider_timestamp < \?3/);
  assert.match(source, /consent_provider_timestamp = \?3 AND coalesce\(consent_message_created_at, 0\) < \?4/);
  assert.match(source, /c\.mode = 'bot' AND c\.opted_out_at IS NULL/);
  assert.match(source, /id LIKE 'out:%' AND status = 'pending'/);
});

test("Asaas ordena transições por evento sem deslocar o período e isola assinaturas", () => {
  assert.match(source, /transitionAt: fallback, periodBaseAt/);
  assert.match(source, /addPeriod\(reconciled\.periodBaseAt, checkout\.billing_cycle\)/);
  assert.match(source, /`billing:\$\{event\.eventKey\}:\$\{state\}`/);
  assert.match(source, /billing\.checkout_session_id !== checkout\.id/);
  assert.match(source, /billing\.asaas_subscription_id !== event\.entityId/);
  assert.match(source, /status = 'pending', asaas_subscription_id = NULL/);
  assert.match(source, /max\(coalesce\(billing_accounts\.current_period_end, 0\), excluded\.current_period_end\)/);
});

test("quota soma testes e respostas e falha persistente termina em handoff", () => {
  assert.match(source, /sum\(ai_replies \+ test_replies\)/);
  assert.match(source, /ai_replies \+ test_replies < \?3/);
  assert.match(source, /event\.kind\.endsWith\("\.message\.received"\) && claim\.attempts >= 2/);
  assert.match(source, /const storedResult = await persistedAgentResult\(db, event\)/);
  assert.match(source, /if \(storedResult\)[\s\S]*await recordAgentUsage[\s\S]*USAGE_RECONCILIATION_FAILED[\s\S]*message\.retry/);
  assert.match(source, /const recoveredResult = await persistedAgentResult[\s\S]*await recordAgentUsage/);
  assert.match(source, /else \{[\s\S]*await releaseAiReply/);
  assert.match(source, /if \(!reservation\) return/);
  assert.match(source, /message\.ack\(\);[\s\S]*continue;/);
  assert.doesNotMatch(source, /unsupported_media[\s\S]{0,240}sendWhatsAppReply/);
});
