import {
  IntegrationInputError,
  boundedString,
  isRecord,
  readBoundedJson,
  requireHttpsUrl,
  secureTextEqual,
  toIso,
  type IntegrationEvent,
} from "./integration-events.ts";

const MAX_WEBHOOK_BYTES = 256 * 1024;
const TRANSPARENT_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const PROVIDER_ID = /^[A-Za-z0-9_&-]{5,200}$/;
const WORKSPACE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export type PlanCode = "essential" | "pro" | "scale";
export type BillingPeriod = "monthly" | "annual";

export const ASAAS_PLANS = Object.freeze({
  essential: Object.freeze({
    code: "essential" as const,
    name: "Essencial",
    monthlyCents: 14_900,
    annualCents: 149_000,
    aiReplies: 600,
    maxFiles: 10,
    maxKnowledgeBytes: 25 * 1024 * 1024,
  }),
  pro: Object.freeze({
    code: "pro" as const,
    name: "Pro",
    monthlyCents: 29_900,
    annualCents: 299_000,
    aiReplies: 1_500,
    maxFiles: 50,
    maxKnowledgeBytes: 100 * 1024 * 1024,
  }),
  scale: Object.freeze({
    code: "scale" as const,
    name: "Escala",
    monthlyCents: 59_900,
    annualCents: 599_000,
    aiReplies: 3_000,
    maxFiles: 100,
    maxKnowledgeBytes: 250 * 1024 * 1024,
  }),
});

export type AsaasEntitlementState = "confirmed" | "overdue" | "refunded" | "canceled";

export type NormalizedAsaasEvent = IntegrationEvent & {
  provider: "asaas";
  kind: "asaas.payment.updated" | "asaas.subscription.updated";
  providerEvent: string;
  externalReference: string | null;
  entitlementState: AsaasEntitlementState;
};

export class AsaasApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("O Asaas não concluiu a operação.");
    this.name = "AsaasApiError";
    this.status = status;
  }
}

export function getAsaasPlan(code: string): (typeof ASAAS_PLANS)[PlanCode] {
  if (!Object.hasOwn(ASAAS_PLANS, code)) {
    throw new IntegrationInputError("INVALID_PLAN", "Plano inválido.");
  }
  return ASAAS_PLANS[code as PlanCode];
}

function asaasBaseUrl(environment: "sandbox" | "production"): string {
  return environment === "production" ? "https://api.asaas.com/v3" : "https://api-sandbox.asaas.com/v3";
}

function checkoutLink(value: unknown): string | null {
  const link = boundedString(value, 2_048);
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.protocol === "https:" && (url.hostname === "asaas.com" || url.hostname.endsWith(".asaas.com"))
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

type CheckoutInput = {
  environment: "sandbox" | "production";
  apiKey: string;
  workspaceId: string;
  planCode: PlanCode;
  billingPeriod: BillingPeriod;
  successUrl: string;
  cancelUrl: string;
  expiredUrl: string;
  now?: Date | number | string;
};

export async function createHostedCheckout(
  input: CheckoutInput,
  fetcher: typeof fetch = fetch,
): Promise<{ checkoutId: string; checkoutUrl: string; planCode: PlanCode; billingPeriod: BillingPeriod }> {
  const plan = getAsaasPlan(input.planCode);
  const apiKey = boundedString(input.apiKey, 512);
  if (
    !apiKey || !WORKSPACE_ID.test(input.workspaceId)
    || !["sandbox", "production"].includes(input.environment)
    || !["monthly", "annual"].includes(input.billingPeriod)
  ) {
    throw new IntegrationInputError("INVALID_CHECKOUT", "Dados do checkout inválidos.");
  }
  const callback = {
    successUrl: requireHttpsUrl(input.successUrl, "URL de sucesso"),
    cancelUrl: requireHttpsUrl(input.cancelUrl, "URL de cancelamento"),
    expiredUrl: requireHttpsUrl(input.expiredUrl, "URL de expiração"),
  };
  const recurring = input.billingPeriod === "monthly";
  const cents = recurring ? plan.monthlyCents : plan.annualCents;
  const body: Record<string, unknown> = {
    billingTypes: recurring ? ["CREDIT_CARD"] : ["CREDIT_CARD", "PIX"],
    chargeTypes: recurring ? ["RECURRENT"] : ["DETACHED"],
    minutesToExpire: 60,
    externalReference: input.workspaceId,
    callback,
    items: [{
      externalReference: plan.code,
      name: `Umi ${plan.name}`,
      description: recurring ? "Assinatura mensal Umi" : "Assinatura anual Umi",
      imageBase64: TRANSPARENT_PIXEL,
      quantity: 1,
      value: cents / 100,
    }],
  };
  if (recurring) {
    body.subscription = {
      cycle: "MONTHLY",
      nextDueDate: toIso(input.now ?? Date.now()).slice(0, 10),
    };
  }

  let response: Response;
  try {
    response = await fetcher(`${asaasBaseUrl(input.environment)}/checkouts`, {
      method: "POST",
      headers: {
        access_token: apiKey,
        "content-type": "application/json",
        "user-agent": "Umi/1.0",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AsaasApiError(0);
  }
  if (!response.ok) throw new AsaasApiError(response.status);
  const value = await response.json() as unknown;
  const checkoutId = isRecord(value) ? boundedString(value.id, 200) : null;
  const url = isRecord(value) ? checkoutLink(value.link) : null;
  if (!checkoutId || !PROVIDER_ID.test(checkoutId) || !url) throw new AsaasApiError(502);
  return { checkoutId, checkoutUrl: url, planCode: plan.code, billingPeriod: input.billingPeriod };
}

export async function verifyAsaasWebhookToken(
  providedToken: string | null,
  expectedToken: string,
): Promise<boolean> {
  if (!expectedToken.trim()) {
    throw new IntegrationInputError("MISSING_SECRET", "Token do webhook Asaas ausente.");
  }
  return secureTextEqual(providedToken ?? "", expectedToken);
}

export async function readVerifiedAsaasWebhook(
  request: Request,
  expectedToken: string,
  receivedAt: Date | number | string = Date.now(),
): Promise<NormalizedAsaasEvent | null> {
  if (request.method !== "POST") {
    throw new IntegrationInputError("INVALID_METHOD", "O webhook do Asaas exige POST.");
  }
  if (!(await verifyAsaasWebhookToken(request.headers.get("asaas-access-token"), expectedToken))) {
    throw new IntegrationInputError("INVALID_TOKEN", "Token do webhook Asaas inválido.");
  }
  const { value } = await readBoundedJson(request, MAX_WEBHOOK_BYTES);
  return normalizeAsaasWebhook(value, receivedAt);
}

const paymentStates: Readonly<Record<string, AsaasEntitlementState>> = Object.freeze({
  PAYMENT_CONFIRMED: "confirmed",
  PAYMENT_RECEIVED: "confirmed",
  PAYMENT_OVERDUE: "overdue",
  PAYMENT_REFUND_IN_PROGRESS: "refunded",
  PAYMENT_REFUNDED: "refunded",
  PAYMENT_PARTIALLY_REFUNDED: "refunded",
  PAYMENT_CHARGEBACK_REQUESTED: "refunded",
});

const subscriptionStates: Readonly<Record<string, AsaasEntitlementState>> = Object.freeze({
  SUBSCRIPTION_INACTIVATED: "canceled",
  SUBSCRIPTION_DELETED: "canceled",
});

export function normalizeAsaasWebhook(
  value: unknown,
  receivedAt: Date | number | string = Date.now(),
): NormalizedAsaasEvent | null {
  if (!isRecord(value)) {
    throw new IntegrationInputError("INVALID_ASAAS_WEBHOOK", "Payload de webhook do Asaas inválido.");
  }
  const eventId = boundedString(value.id, 200);
  const providerEvent = boundedString(value.event, 100);
  if (!eventId || !PROVIDER_ID.test(eventId) || !providerEvent || !/^[A-Z0-9_]+$/.test(providerEvent)) {
    throw new IntegrationInputError("INVALID_ASAAS_WEBHOOK", "Evento do Asaas inválido.");
  }

  const isPayment = providerEvent.startsWith("PAYMENT_");
  const entity = isPayment ? value.payment : value.subscription;
  const entitlementState = isPayment ? paymentStates[providerEvent] : subscriptionStates[providerEvent];
  if (!entitlementState) return null;
  if (!isRecord(entity)) {
    throw new IntegrationInputError("INVALID_ASAAS_WEBHOOK", "Entidade do evento Asaas ausente.");
  }
  const entityId = boundedString(entity.id, 200);
  const externalReference = boundedString(entity.externalReference, 200);
  if (!entityId || !PROVIDER_ID.test(entityId)) {
    throw new IntegrationInputError("INVALID_ASAAS_WEBHOOK", "Identificador do evento Asaas inválido.");
  }
  return {
    provider: "asaas",
    eventKey: `asaas:${eventId}`,
    kind: isPayment ? "asaas.payment.updated" : "asaas.subscription.updated",
    entityId,
    receivedAt: toIso(receivedAt),
    providerEvent,
    externalReference,
    entitlementState,
  };
}
