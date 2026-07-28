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

test("conexão exige onboarding e conteúdo compatível com a oferta", () => {
  const readinessStart = source.indexOf("async function assertAgentReady");
  const readinessEnd = source.indexOf("function methodNotAllowed", readinessStart);
  const readiness = source.slice(readinessStart, readinessEnd);

  assert.match(readiness, /offering_type, onboarded_at/);
  assert.match(readiness, /!agent\?\.onboarded_at/);
  assert.match(readiness, /agent\.offering_type === "services"[\s\S]*agent\.ready_files > 0/);
  assert.match(readiness, /agent\.offering_type === "products"[\s\S]*agent\.products > 0/);
  assert.match(readiness, /agent\.ready_files > 0 && agent\.products > 0/);
});

test("evento conectado do Baileys revalida readiness dentro da ativação", () => {
  const activationStart = source.indexOf("async function activateBaileysConnection");
  const activationEnd = source.indexOf("function bridgeConnection", activationStart);
  const activation = source.slice(activationStart, activationEnd);
  const readiness = activation.indexOf("await assertAgentReady(db, connection.workspace_id)");
  const transition = activation.indexOf("const [updated] = await db.batch", readiness);

  assert.ok(activationStart > -1 && activationEnd > activationStart);
  assert.ok(readiness > -1 && transition > readiness);
  assert.equal(activation.match(/assertAgentReady\(/g)?.length, 2);
  assert.ok(activation.lastIndexOf("assertAgentReady(") > transition);
  assert.ok(activation.indexOf("status = 'connected'", transition) > transition);
  assert.ok(activation.indexOf("UPDATE workspaces SET status = 'trialing'", transition) > transition);
  assert.ok(activation.indexOf("UPDATE bots SET status = 'active'", transition) > transition);
  assert.match(activation, /status = 'failed'/);
  assert.match(activation, /error_code = 'AGENT_NOT_READY'/);
  assert.match(activation, /CURRENT_CONNECTION_AGENT_READY_SQL/);
  assert.match(activation, /destroyBaileysSession\(env, connection\.id, false\)/);
  assert.match(activation, /deleteBaileysAuthState\(env, connection\.id\)/);
  assert.match(activation.slice(readiness, transition), /return rejectActivation\(error\)/);

  const eventStart = source.indexOf('if (\n        !staleConnectionEvent && status === "connected"');
  const eventEnd = source.indexOf('if (!staleConnectionEvent && (status === "pending"', eventStart);
  const connectedEvent = source.slice(eventStart, eventEnd);
  assert.ok(eventStart > -1 && eventEnd > eventStart);
  assert.match(connectedEvent, /const activated = await activateBaileysConnection/);
  assert.match(connectedEvent, /if \(!activated\) persistedConnectionState = "processed"/);
});

test("ativação fecha corridas e eventos Baileys inativos não persistem conteúdo", () => {
  const activationStart = source.indexOf("async function activateBaileysConnection");
  const activationEnd = source.indexOf("function bridgeConnection", activationStart);
  const activation = source.slice(activationStart, activationEnd);
  assert.match(completeMetaConnection, /status = 'pending'[\s\S]*CURRENT_CONNECTION_AGENT_READY_SQL/);
  assert.doesNotMatch(source, /type !== "connection" && connection\.status !== "connected"/);
  assert.match(activation, /connection\.connected_at != null[\s\S]*restoreEstablishedConnection/);
  assert.match(activation, /destroyBaileysSession[\s\S]*deleteBaileysAuthState[\s\S]*if \(cleanupFailure\)[\s\S]*BAILEYS_CLEANUP_REQUIRED[\s\S]*throw cleanupFailure[\s\S]*status = 'processed'/);
  assert.match(activation, /kind = 'baileys\.connection\.updated:cleanup'[\s\S]*enqueueEvents/);
  assert.match(
    source,
    /cleanupRejectedBaileysConnection[\s\S]*claim\.storedKind\.endsWith\(":cleanup"\)[\s\S]*cleanupRejectedBaileysConnection/,
  );

  const statusStart = source.indexOf("async function whatsappConnectionStatus");
  const statusEnd = source.indexOf("async function completeWhatsAppConnection", statusStart);
  const connectionStatus = source.slice(statusStart, statusEnd);
  assert.ok(connectionStatus.indexOf('connection.status === "failed"') < connectionStatus.indexOf("baileysSessionStatus"));

  const inboundStart = source.indexOf("async function processWhatsAppInbound");
  const inboundEnd = source.indexOf("async function processAsaasEntitlement", inboundStart);
  const inbound = source.slice(inboundStart, inboundEnd);
  const consent = inbound.indexOf("await handleConsentCommand");
  const readiness = inbound.indexOf("await assertAgentReady", consent);
  const model = inbound.indexOf("await runAgentDecision", readiness);
  assert.ok(consent > -1 && readiness > consent && model > readiness);
  assert.match(inbound.slice(readiness, model), /automaticHandoff[\s\S]*agent_not_ready/);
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

test("readiness usa resultado discriminado e reconciliação persistida antes do handoff", () => {
  assert.match(source, /type WhatsAppReplyResult =[\s\S]{0,400}"sent"[\s\S]{0,400}"stale"[\s\S]{0,400}"blocked"[\s\S]{0,400}"rejected"[\s\S]{0,400}"unknown"/);
  assert.match(source, /lead_records\.stage = 'ready' THEN 'ready'/);
  assert.match(source, /reason === "purchase_ready"|\?4 = 'purchase_ready'/);
  assert.match(source, /"Perfeito! Vou chamar uma pessoa da equipe para continuar com você\."[\s\S]*"purchase-ready"/);
  assert.match(source, /recoveredResult && isPurchaseReadyDecision\(recoveredResult\)[\s\S]*sendWhatsAppReplyResult[\s\S]*reconcilePurchaseReady/);
  assert.match(source, /existing === "pending" && recoveredAttempts >= 2[\s\S]*status = 'send_unknown'/);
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
