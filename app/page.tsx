"use client";

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";

type View = "landing" | "dashboard" | "wizard" | "inbox" | "settings" | "admin";
type Role = "assistant" | "user";

type Message = {
  role: Role;
  text: string;
  source?: string;
  tool?: string;
};

type SourceStatus = "local" | "indexing" | "ready" | "error";

type KnowledgeSource = {
  id: string;
  name: string;
  status: SourceStatus;
  fileId?: string;
  file?: File;
  content?: string;
};

type AgentDraft = {
  name: string;
  company: string;
  objective: string;
  tone: string;
  instructions: string;
  privacyUrl: string;
};

type ApiKnowledgeFile = {
  id: string;
  fileId: string;
  name: string;
  mediaType: string;
  bytes: number;
  status: string;
};

type Conversation = {
  id: string;
  contactName: string | null;
  lastMessage: string | null;
  mode: "bot" | "human" | "closed";
  optedOutAt?: number | null;
};

type ConversationMessage = {
  id: string;
  direction: "inbound" | "outbound";
  body: string | null;
  status: string;
  createdAt: number;
};

type AdminOverview = {
  month: string;
  totals: {
    users: number;
    workspaces: number;
    activeWorkspaces: number;
    connectedWhatsapps: number;
    responses: number;
    metaMessages: number;
    costMicrosUsd: number;
  };
  workspaces: Array<{
    id: string;
    name: string;
    ownerName: string;
    ownerEmail: string;
    isSuper: boolean;
    planCode: string;
    status: string;
    whatsappStatus: string | null;
    responses: number;
    metaMessages: number;
    costMicrosUsd: number;
    createdAt: number;
  }>;
};

type HomeProps = {
  initialView?: View;
  initialStep?: number;
};

type MetaSdk = {
  init(options: { appId: string; cookie: boolean; xfbml: boolean }): void;
  login(callback: (response: { authResponse?: { code?: string }; status?: string }) => void, options: Record<string, unknown>): void;
};

declare global {
  interface Window {
    FB?: MetaSdk;
    fbAsyncInit?: () => void;
  }
}

let metaSdkPromise: Promise<MetaSdk> | null = null;

const steps = ["Negócio", "Conhecimento", "Comportamento", "Teste", "WhatsApp"];

const toolOptions = [
  {
    id: "transferir_humano",
    name: "Chamar uma pessoa",
    description: "Pausa a IA e entrega a conversa para sua equipe.",
  },
];

const planNames: Record<string, string> = {
  trial: "Teste grátis",
  essential: "Essencial",
  pro: "Pro",
  scale: "Escala",
};

const workspaceStatusNames: Record<string, string> = {
  trial_pending: "Aguardando conexão",
  trialing: "Em teste",
  active: "Ativo",
  past_due: "Em atraso",
  suspended: "Suspenso",
  canceled: "Cancelado",
  export_only: "Somente exportação",
};

function costLabel(micros: number): string {
  return (micros / 1_000_000).toLocaleString("pt-BR", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}

async function responseError(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: string };
    return payload.error || "Não foi possível concluir a solicitação.";
  } catch {
    return "Não foi possível concluir a solicitação.";
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function loadMetaSdk(appId: string): Promise<MetaSdk> {
  if (metaSdkPromise) return metaSdkPromise;
  const promise = new Promise<MetaSdk>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      document.getElementById("facebook-jssdk")?.remove();
      reject(new Error("A conexão da Meta demorou demais para carregar."));
    }, 15_000);
    const initialize = () => {
      window.clearTimeout(timeout);
      if (!window.FB) {
        reject(new Error("O SDK da Meta não ficou disponível."));
        return;
      }
      window.FB.init({ appId, cookie: true, xfbml: false });
      resolve(window.FB);
    };
    if (window.FB) {
      initialize();
      return;
    }
    window.fbAsyncInit = initialize;
    const existing = document.getElementById("facebook-jssdk") as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", initialize, { once: true });
      existing.addEventListener("error", () => {
        window.clearTimeout(timeout);
        reject(new Error("Não foi possível carregar a conexão da Meta."));
      }, { once: true });
      return;
    }
    const script = document.createElement("script");
    script.id = "facebook-jssdk";
    script.async = true;
    script.defer = true;
    script.crossOrigin = "anonymous";
    script.src = "https://connect.facebook.net/pt_BR/sdk.js";
    script.onerror = () => {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error("Não foi possível carregar a conexão da Meta."));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    metaSdkPromise = null;
    throw error;
  });
  metaSdkPromise = promise;
  return promise;
}

function runEmbeddedSignup(sdk: MetaSdk, loginOptions: Record<string, unknown>): Promise<{ code: string; wabaId: string; phoneNumberId: string }> {
  return new Promise((resolve, reject) => {
    let code = "";
    let session: { wabaId: string; phoneNumberId: string } | null = null;
    let timeout = 0;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.clearTimeout(timeout);
    };
    const finish = () => {
      if (!code || !session) return;
      cleanup();
      resolve({ code, ...session });
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== "https://www.facebook.com" && event.origin !== "https://web.facebook.com") return;
      let value = event.data;
      if (typeof value === "string") {
        try { value = JSON.parse(value) as unknown; } catch { return; }
      }
      if (!record(value) || value.type !== "WA_EMBEDDED_SIGNUP") return;
      if (value.event === "CANCEL" || value.event === "ERROR") {
        cleanup();
        reject(new Error("A conexão do WhatsApp foi cancelada na Meta."));
        return;
      }
      if (value.event !== "FINISH" || !record(value.data)) return;
      const wabaId = typeof value.data.waba_id === "string" ? value.data.waba_id : "";
      const phoneNumberId = typeof value.data.phone_number_id === "string" ? value.data.phone_number_id : "";
      if (!/^\d{5,30}$/.test(wabaId) || !/^\d{5,30}$/.test(phoneNumberId)) return;
      session = { wabaId, phoneNumberId };
      finish();
    };
    timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error("A conexão da Meta expirou. Tente novamente."));
    }, 9 * 60_000);
    window.addEventListener("message", onMessage);
    sdk.login((response) => {
      const receivedCode = response.authResponse?.code;
      if (!receivedCode || receivedCode.length > 4_096) {
        cleanup();
        reject(new Error("A conexão do WhatsApp foi cancelada ou não autorizada."));
        return;
      }
      code = receivedCode;
      finish();
    }, loginOptions);
  });
}

function Brand() {
  return (
    <span className="brand" aria-label="Umi">
      <span className="brand-mark" aria-hidden="true" />
      <span>umi</span>
    </span>
  );
}

function StatusDot({ tone = "green" }: { tone?: "green" | "coral" }) {
  return <span className={`status-dot status-dot-${tone}`} aria-hidden="true" />;
}

export function UmiExperience({ initialView = "landing", initialStep = 0 }: HomeProps) {
  const [view, setView] = useState<View>(initialView);
  const [step, setStep] = useState(initialStep);
  const [draft, setDraft] = useState<AgentDraft>({
    name: "",
    company: "",
    objective: "",
    tone: "Acolhedor e objetivo",
    instructions:
      "Responda somente com informações confirmadas. Faça uma pergunta por vez e chame uma pessoa quando faltar contexto, houver urgência ou o cliente pedir.",
    privacyUrl: "",
  });
  const [qualificationQuestions, setQualificationQuestions] = useState([
    "Qual serviço você procura?",
    "Em qual bairro ou cidade será o atendimento?",
    "Quando você precisa do serviço?",
  ]);
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [sourceText, setSourceText] = useState("");
  const [knowledgeError, setKnowledgeError] = useState("");
  const [uploading, setUploading] = useState(false);
  const enabledTools = ["transferir_humano"];
  const [messages, setMessages] = useState<Message[]>([]);
  const [testInput, setTestInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [chatError, setChatError] = useState("");
  const [whatsappState, setWhatsappState] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [whatsappError, setWhatsappError] = useState("");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [inboxError, setInboxError] = useState("");
  const [inboxVersion, setInboxVersion] = useState(0);
  const [conversationAction, setConversationAction] = useState("");
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [conversationMessages, setConversationMessages] = useState<ConversationMessage[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState("");
  const [humanReply, setHumanReply] = useState("");
  const humanReplyKey = useRef<{ conversationId: string; text: string; key: string } | null>(null);
  const [sendingReply, setSendingReply] = useState(false);
  const [checkoutLoading, setCheckoutLoading] = useState("");
  const [checkoutError, setCheckoutError] = useState("");
  const [billingPeriod, setBillingPeriod] = useState<"monthly" | "annual">("monthly");
  const [savingAgent, setSavingAgent] = useState(false);
  const [agentError, setAgentError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const [currentPlan, setCurrentPlan] = useState("trial");
  const [aiUsage, setAiUsage] = useState<{ used: number; limit: number | null } | null>(null);
  const [isSuper, setIsSuper] = useState(false);
  const [accountLoaded, setAccountLoaded] = useState(false);
  const [adminOverview, setAdminOverview] = useState<AdminOverview | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState("");
  const [adminVersion, setAdminVersion] = useState(0);
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [cancelingBilling, setCancelingBilling] = useState(false);
  const [billingMessage, setBillingMessage] = useState("");

  const progress = useMemo(() => `${((step + 1) / steps.length) * 100}%`, [step]);
  const canContinue = step === 0
    ? Boolean(draft.name.trim() && draft.company.trim() && draft.objective.trim())
    : step === 2 ? qualificationQuestions.some((question) => question.trim()) : true;
  const lastAssistant = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant"),
    [messages],
  );
  const identityReady = Boolean(draft.name.trim() && draft.company.trim() && draft.objective.trim());
  const knowledgeReady = sources.length > 0;
  const behaviorReady = qualificationQuestions.some((question) => question.trim()) && enabledTools.includes("transferir_humano");
  const testReady = messages.some((message) => message.role === "assistant");
  const whatsappReady = whatsappState === "connected";
  const readiness = [identityReady, knowledgeReady, behaviorReady, testReady, whatsappReady].filter(Boolean).length * 20;
  const nextStep = !identityReady ? 0 : !knowledgeReady ? 1 : !behaviorReady ? 2 : !testReady ? 3 : 4;
  const nextAction = ["Conte sobre seu negócio", "Adicione uma fonte de conhecimento", "Revise a qualificação", "Teste uma conversa", "Conecte o WhatsApp oficial"][nextStep];
  const aiUsageRatio = aiUsage?.limit ? aiUsage.used / aiUsage.limit : 0;
  const aiUsageState = aiUsageRatio >= 1 ? "paused" : aiUsageRatio >= 0.8 ? "warning" : "normal";

  useEffect(() => {
    if (initialView === "landing") return;
    const controller = new AbortController();
    fetch("/api/me", { signal: controller.signal, credentials: "include" }).then(async (meResponse) => {
      if (meResponse.status === 401) {
        window.location.assign("/login");
        return null;
      }
      if (!meResponse.ok) throw new Error(await responseError(meResponse));
      const me = (await meResponse.json()) as { user: { isSuper: boolean }; access: { tier: "super" | "customer"; unlimited: boolean }; agent: { name: string; companyName: string; businessDescription: string; tone: string; instructions: string; qualificationQuestions: string[]; privacyUrl: string | null }; whatsapp: { status?: string } | null; workspace: { planCode?: string }; usage: { aiReplies: number; testReplies: number; usedReplies?: number; limits: { aiReplies: number | null } } };
      const knowledgeResponse = await fetch("/api/agent/knowledge", { signal: controller.signal, credentials: "include" });
      if (!knowledgeResponse.ok) throw new Error(await responseError(knowledgeResponse));
      const knowledge = (await knowledgeResponse.json()) as { files: ApiKnowledgeFile[] };
      return { me, knowledge };
    }).then((payload) => {
      if (!payload) return;
      const { agent } = payload.me;
      const { knowledge } = payload;
      setDraft({ name: agent.name, company: agent.companyName, objective: agent.businessDescription, tone: agent.tone, instructions: agent.instructions, privacyUrl: agent.privacyUrl ?? "" });
      setQualificationQuestions(agent.qualificationQuestions.length ? agent.qualificationQuestions.slice(0, 3) : ["", "", ""]);
      setSources(knowledge.files.map((file) => ({ id: file.id, fileId: file.fileId, name: file.name, status: file.status === "ready" ? "ready" : file.status === "failed" ? "error" : "indexing" })));
      setWhatsappState(payload.me.whatsapp?.status === "connected" ? "connected" : "idle");
      setCurrentPlan(payload.me.workspace.planCode ?? "trial");
      setIsSuper(payload.me.user.isSuper && payload.me.access.tier === "super" && payload.me.access.unlimited);
      setAiUsage({
        used: Math.max(0, Math.trunc(payload.me.usage.usedReplies ?? payload.me.usage.aiReplies + payload.me.usage.testReplies)),
        limit: payload.me.usage.limits.aiReplies === null
          ? null
          : Math.max(1, Math.trunc(payload.me.usage.limits.aiReplies)),
      });
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setAgentError(error instanceof Error ? error.message : "Não foi possível carregar seu agente.");
    }).finally(() => {
      if (!controller.signal.aborted) setAccountLoaded(true);
    });
    return () => controller.abort();
  }, [initialView]);

  useEffect(() => {
    if (view !== "admin" || !accountLoaded) return;
    if (!isSuper) return;
    const controller = new AbortController();
    Promise.resolve().then(() => {
      setAdminLoading(true);
      setAdminError("");
      return fetch("/api/admin/overview", { signal: controller.signal, credentials: "include" });
    }).then(async (response) => {
      if (response.status === 401) {
        window.location.assign("/login");
        return null;
      }
      if (response.status === 403) {
        window.location.assign("/app");
        return null;
      }
      if (!response.ok) throw new Error(await responseError(response));
      return response.json() as Promise<AdminOverview>;
    }).then((payload) => {
      if (payload) setAdminOverview(payload);
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setAdminError(error instanceof Error ? error.message : "Não foi possível carregar a visão administrativa.");
    }).finally(() => {
      if (!controller.signal.aborted) setAdminLoading(false);
    });
    return () => controller.abort();
  }, [view, accountLoaded, isSuper, adminVersion]);

  useEffect(() => {
    if (view !== "inbox") return;
    const controller = new AbortController();
    Promise.resolve().then(() => {
      setInboxLoading(true);
      setInboxError("");
      return fetch("/api/conversations", { signal: controller.signal });
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await responseError(response));
        return response.json() as Promise<{ conversations?: Conversation[] }>;
      })
      .then((payload) => setConversations(payload.conversations ?? []))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setInboxError(error instanceof Error ? error.message : "Não foi possível carregar as conversas.");
      })
      .finally(() => setInboxLoading(false));
    return () => controller.abort();
  }, [view, inboxVersion]);

  function openDashboard() {
    setView("dashboard");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function updateDraft(field: keyof AgentDraft, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function updateQuestion(index: number, value: string) {
    setQualificationQuestions((current) => current.map((question, questionIndex) => questionIndex === index ? value : question));
  }

  async function connectWhatsapp() {
    setWhatsappState("connecting");
    setWhatsappError("");
    try {
      const response = await fetch("/api/meta/connect/start", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { appId?: string; state?: string; loginOptions?: Record<string, unknown>; connected?: boolean };
      if (payload.connected) {
        setWhatsappState("connected");
        return;
      }
      if (!payload.appId || !/^\d{5,30}$/.test(payload.appId) || !payload.state || payload.state.length > 4_096 || !record(payload.loginOptions)) {
        throw new Error("A conexão da Meta ainda não está configurada neste ambiente.");
      }
      const sdk = await loadMetaSdk(payload.appId);
      const signup = await runEmbeddedSignup(sdk, payload.loginOptions);
      const completeResponse = await fetch("/api/meta/connect/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ state: payload.state, code: signup.code, wabaId: signup.wabaId, phoneNumberId: signup.phoneNumberId }),
      });
      if (!completeResponse.ok) throw new Error(await responseError(completeResponse));
      const completed = (await completeResponse.json()) as { connected?: boolean };
      if (!completed.connected) throw new Error("A Meta não confirmou a conexão do WhatsApp.");
      setWhatsappState("connected");
    } catch (error) {
      setWhatsappState("error");
      setWhatsappError(error instanceof Error ? error.message : "Não foi possível iniciar a conexão.");
    }
  }

  async function disconnectWhatsapp() {
    if (!window.confirm("Desconectar o WhatsApp pausa as respostas automáticas. Deseja continuar?")) return;
    setWhatsappState("connecting");
    setWhatsappError("");
    try {
      const response = await fetch("/api/meta/connect/disconnect", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      setWhatsappState("idle");
    } catch (error) {
      setWhatsappState("error");
      setWhatsappError(error instanceof Error ? error.message : "Não foi possível desconectar o WhatsApp.");
    }
  }

  async function signOut() {
    setLoggingOut(true);
    setLogoutError("");
    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      window.location.assign("/");
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Não foi possível sair da conta.");
      setView("settings");
      setLoggingOut(false);
    }
  }

  async function deleteAccount() {
    if (deleteConfirmation !== "EXCLUIR" || deletingAccount) return;
    setDeletingAccount(true);
    setAccountError("");
    try {
      const response = await fetch("/api/account", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ confirmation: deleteConfirmation }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      window.location.assign("/");
    } catch (error) {
      setAccountError(error instanceof Error ? error.message : "Não foi possível excluir a conta.");
      setDeletingAccount(false);
    }
  }

  async function cancelBilling() {
    if (cancelingBilling || !window.confirm("Cancelar impede novas cobranças e mantém o acesso até o fim do período pago. Deseja continuar?")) return;
    setCancelingBilling(true);
    setCheckoutError("");
    setBillingMessage("");
    try {
      const response = await fetch("/api/billing/cancel", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { currentPeriodEnd?: number | null };
      setBillingMessage(payload.currentPeriodEnd ? `Assinatura cancelada. Acesso mantido até ${new Date(payload.currentPeriodEnd).toLocaleDateString("pt-BR")}.` : "Assinatura cancelada.");
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Não foi possível cancelar a assinatura.");
    } finally {
      setCancelingBilling(false);
    }
  }

  async function startCheckout(planCode: "essential" | "pro" | "scale") {
    setCheckoutLoading(planCode);
    setCheckoutError("");
    try {
      const response = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ planCode, billingPeriod }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { checkoutUrl?: string; url?: string };
      const target = payload.checkoutUrl ?? payload.url;
      if (!target) throw new Error("O checkout ainda não está configurado neste ambiente.");
      window.location.assign(target);
    } catch (error) {
      setCheckoutError(error instanceof Error ? error.message : "Não foi possível abrir o checkout.");
      setCheckoutLoading("");
    }
  }

  async function openConversation(conversation: Conversation) {
    humanReplyKey.current = null;
    setSelectedConversation(conversation);
    setThreadLoading(true);
    setThreadError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/messages`, { credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { conversation?: { mode?: Conversation["mode"]; optedOutAt?: number | null }; messages?: ConversationMessage[] };
      if (payload.conversation?.mode) {
        setSelectedConversation({ ...conversation, mode: payload.conversation.mode, optedOutAt: payload.conversation.optedOutAt ?? null });
      }
      setConversationMessages(payload.messages ?? []);
    } catch (error) {
      setThreadError(error instanceof Error ? error.message : "Não foi possível abrir a conversa.");
    } finally {
      setThreadLoading(false);
    }
  }

  async function changeConversation(conversation: Conversation, action: "handoff" | "resume" | "close") {
    setConversationAction(conversation.id);
    setThreadError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/${action}`, { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const mode = action === "resume" ? "bot" : action === "close" ? "closed" : "human";
      setConversations((current) => current.map((item) => item.id === conversation.id ? { ...item, mode } : item));
      setSelectedConversation((current) => current?.id === conversation.id ? { ...current, mode } : current);
    } catch (error) {
      setThreadError(error instanceof Error ? error.message : "Não foi possível alterar o atendimento.");
    } finally {
      setConversationAction("");
    }
  }

  async function sendHumanReply(event: FormEvent) {
    event.preventDefault();
    const text = humanReply.trim();
    if (!selectedConversation || !text || sendingReply) return;
    setSendingReply(true);
    setThreadError("");
    const previous = humanReplyKey.current;
    const idempotencyKey = previous?.conversationId === selectedConversation.id && previous.text === text
      ? previous.key
      : crypto.randomUUID();
    humanReplyKey.current = { conversationId: selectedConversation.id, text, key: idempotencyKey };
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(selectedConversation.id)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        credentials: "include",
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        humanReplyKey.current = null;
        throw new Error(await responseError(response));
      }
      const payload = (await response.json()) as { message: ConversationMessage };
      setConversationMessages((current) => current.some((message) => message.id === payload.message.id)
        ? current.map((message) => message.id === payload.message.id ? payload.message : message)
        : [...current, payload.message]);
      humanReplyKey.current = null;
      setHumanReply("");
    } catch (error) {
      setThreadError(error instanceof Error ? error.message : "Não foi possível enviar a mensagem.");
    } finally {
      setSendingReply(false);
    }
  }

  async function saveAgent(status: "draft" | "active" = "draft") {
    if (!identityReady) {
      const message = "Preencha nome, negócio e objetivo antes de salvar.";
      setAgentError(message);
      throw new Error(message);
    }
    setSavingAgent(true);
    setAgentError("");
    try {
      const response = await fetch("/api/agent", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: draft.name,
          companyName: draft.company,
          businessDescription: draft.objective,
          tone: draft.tone,
          instructions: draft.instructions,
          qualificationQuestions: qualificationQuestions.filter((question) => question.trim()),
          privacyUrl: draft.privacyUrl,
          status,
        }),
      });
      if (!response.ok) throw new Error(await responseError(response));
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível salvar seu agente.";
      setAgentError(message);
      throw error;
    } finally {
      setSavingAgent(false);
    }
  }

  async function pollKnowledge() {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => window.setTimeout(resolve, 900));
      const response = await fetch("/api/agent/knowledge", { credentials: "include" });
      if (!response.ok) return;
      const payload = (await response.json()) as { files: ApiKnowledgeFile[] };
      const files = new Map(payload.files.flatMap((file) => [[file.id, file], [file.fileId, file]]));
      setSources((current) => current.map((source) => {
        const file = files.get(source.id) ?? (source.fileId ? files.get(source.fileId) : undefined);
        if (!file) return source;
        return { ...source, id: file.id, fileId: file.fileId, status: file.status === "ready" ? "ready" : file.status === "failed" ? "error" : "indexing" };
      }));
      if (payload.files.every((file) => file.status === "ready" || file.status === "failed")) return;
    }
  }

  async function indexSources(items: KnowledgeSource[]) {
    const pendingExisting = sources.filter((source) => (source.status === "local" || source.status === "error") && (source.file || source.content));
    const selected = [...new Map([...pendingExisting, ...items].map((source) => [source.id, source])).values()];
    if (!selected.length) return;

    setUploading(true);
    setKnowledgeError("");
    setSources((current) => current.map((source) =>
      selected.some((item) => item.id === source.id) ? { ...source, status: "indexing" } : source,
    ));

    try {
      const form = new FormData();
      for (const source of selected) {
        const file = source.file ?? new File([source.content ?? ""], source.name, { type: "text/plain" });
        form.append("files", file, source.name);
      }

      const response = await fetch("/api/agent/knowledge", { method: "POST", credentials: "include", body: form });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { files: ApiKnowledgeFile[] };
      setSources((current) => current.map((source) => {
        const index = selected.findIndex((item) => item.id === source.id);
        const indexed = index >= 0 ? payload.files[index] : undefined;
        return indexed
          ? {
              ...source,
              id: indexed.id,
              fileId: indexed.fileId,
              name: indexed.name,
              status: indexed.status === "ready" ? "ready" : indexed.status === "failed" ? "error" : "indexing",
              file: undefined,
              content: undefined,
            }
          : source;
      }));
      void pollKnowledge();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Não foi possível indexar os documentos.";
      setKnowledgeError(message);
      setSources((current) => current.map((source) =>
        selected.some((item) => item.id === source.id) ? { ...source, status: "error" } : source,
      ));
      throw error;
    } finally {
      setUploading(false);
    }
  }

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (!files.length) return;
    const added = files.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name,
      status: "indexing" as const,
      file,
    }));
    setSources((current) => [...current, ...added]);
    try {
      await indexSources(added);
    } catch {
      // The actionable error is rendered next to the knowledge list.
    }
  }

  async function addTextSource() {
    const content = sourceText.trim();
    if (!content || uploading) return;
    const source: KnowledgeSource = {
      id: crypto.randomUUID(),
      name: `Nota do negócio ${sources.filter((item) => item.name.startsWith("Nota do negócio")).length + 1}.txt`,
      status: "indexing",
      content,
    };
    setSources((current) => [...current, source]);
    setSourceText("");
    try {
      await indexSources([source]);
    } catch {
      // The actionable error is rendered next to the knowledge list.
    }
  }

  async function removeSource(source: KnowledgeSource) {
    setKnowledgeError("");
    if (source.fileId) {
      const response = await fetch("/api/agent/knowledge", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ fileId: source.id }),
      });
      if (!response.ok) {
        setKnowledgeError(await responseError(response));
        return;
      }
    }
    setSources((current) => current.filter((item) => item.id !== source.id));
  }

  async function ensureKnowledge() {
    const pending = sources.filter((source) =>
      (source.status === "local" || source.status === "error") && (source.file || source.content),
    );
    if (pending.length) await indexSources(pending);
  }

  async function sendTest(event: FormEvent) {
    event.preventDefault();
    const text = testInput.trim();
    if (!text || typing) return;

    const nextMessages: Message[] = [...messages, { role: "user", text }];
    setMessages(nextMessages);
    setTestInput("");
    setTyping(true);
    setChatError("");

    try {
      await saveAgent();
      await ensureKnowledge();
      const response = await fetch("/api/agent/test", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          messages: nextMessages.slice(-12).map(({ role, text: messageText }) => ({ role, text: messageText })),
        }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as {
        decision: { action: "reply" | "handoff" | "ignore"; replyText: string | null; reasonCode: string };
        sources: string[];
      };
      setMessages((current) => [...current, {
        role: "assistant",
        text: payload.decision.replyText ?? (payload.decision.action === "handoff" ? "Esta conversa seria transferida para uma pessoa." : "Esta mensagem seria ignorada conforme as regras do agente."),
        source: payload.sources.join(" · ") || undefined,
        tool: payload.decision.action === "handoff" ? "transferir_humano" : undefined,
      }]);
    } catch (error) {
      setChatError(error instanceof Error ? error.message : "Não foi possível conversar com o agente.");
    } finally {
      setTyping(false);
    }
  }

  async function continueWizard() {
    try {
      if (step === 0 || step === 2) await saveAgent();
      setStep((current) => current + 1);
    } catch {
      // saveAgent renders the actionable message.
    }
  }

  async function saveAndExit() {
    if (!identityReady) {
      openDashboard();
      return;
    }
    try {
      await saveAgent();
      openDashboard();
    } catch {
      // saveAgent renders the actionable message.
    }
  }

  async function finishAgent() {
    try {
      await saveAgent(whatsappReady ? "active" : "draft");
      openDashboard();
    } catch {
      // saveAgent renders the actionable message.
    }
  }

  if (view === "dashboard" || view === "inbox" || view === "settings" || view === "admin") {
    return (
      <main className="app-shell">
        <aside className="sidebar">
          <button className="brand-button" type="button" onClick={() => window.location.assign("/")}>
            <Brand />
          </button>
          <nav className="side-nav" aria-label="Navegação do produto">
            <button className={`side-link ${view === "dashboard" ? "side-link-active" : ""}`} type="button" onClick={openDashboard}>
              <span aria-hidden="true">⌂</span> Visão geral
            </button>
            <button className={`side-link ${view === "inbox" ? "side-link-active" : ""}`} type="button" onClick={() => setView("inbox")}>
              <span aria-hidden="true">▣</span> Conversas
            </button>
            <button className="side-link" type="button" onClick={() => { setStep(0); setView("wizard"); }}>
              <span aria-hidden="true">◎</span> Meu agente
            </button>
            <button className={`side-link ${view === "settings" ? "side-link-active" : ""}`} type="button" onClick={() => setView("settings")}>
              <span aria-hidden="true">⚙</span> Ajustes
            </button>
            {isSuper ? <button className={`side-link ${view === "admin" ? "side-link-active" : ""}`} type="button" onClick={() => window.location.assign("/app/admin")}>
              <span aria-hidden="true">◇</span> Admin
            </button> : null}
          </nav>
          <div className="sidebar-later">
            <span className="eyebrow">WhatsApp oficial</span>
            <strong>{whatsappState === "connected" ? "Conectado" : "Conexão pendente"}</strong>
            <p>{whatsappState === "connected" ? "Seu agente já pode receber conversas." : "Conecte um número elegível para iniciar o teste."}</p>
            <button className="text-button" type="button" onClick={() => { setStep(4); setView("wizard"); }}>Configurar →</button>
          </div>
          <div className="account-chip">
            <span className="avatar">U</span>
            <span><strong>{isSuper ? "Conta super" : "Sua conta"}</strong><small>{draft.company || "Seu negócio"}</small></span>
            <button className="logout-button" type="button" disabled={loggingOut} onClick={() => void signOut()}>{loggingOut ? "Saindo…" : "Sair"}</button>
          </div>
        </aside>

        <section className="dashboard-main">
          {agentError ? <p className="inline-error dashboard-error" role="alert">{agentError}</p> : null}
          {view === "admin" ? (
            <>
              <header className="dashboard-header">
                <div>
                  <span className="eyebrow">Administração</span>
                  <h1>Visão operacional</h1>
                  <p>Indicadores agregados e workspaces recentes, sem conteúdo de conversas ou credenciais.</p>
                </div>
                <button className="button button-secondary" type="button" disabled={adminLoading || !isSuper} onClick={() => setAdminVersion((version) => version + 1)}>
                  {adminLoading ? "Atualizando…" : "Atualizar"}
                </button>
              </header>
              {!accountLoaded ? <p className="admin-loading" role="status">Validando acesso…</p> : null}
              {accountLoaded && !isSuper ? <p className="inline-error" role="alert">Acesso administrativo restrito.</p> : null}
              {adminError ? <p className="inline-error" role="alert">{adminError}</p> : null}
              {adminOverview ? <>
                <section className="admin-kpi-grid" aria-label={`Indicadores de ${adminOverview.month}`}>
                  <article><span>Usuários</span><strong>{adminOverview.totals.users.toLocaleString("pt-BR")}</strong></article>
                  <article><span>Workspaces</span><strong>{adminOverview.totals.workspaces.toLocaleString("pt-BR")}</strong><small>{adminOverview.totals.activeWorkspaces.toLocaleString("pt-BR")} ativos</small></article>
                  <article><span>WhatsApps conectados</span><strong>{adminOverview.totals.connectedWhatsapps.toLocaleString("pt-BR")}</strong></article>
                  <article><span>Respostas no mês</span><strong>{adminOverview.totals.responses.toLocaleString("pt-BR")}</strong></article>
                  <article><span>Mensagens Meta</span><strong>{adminOverview.totals.metaMessages.toLocaleString("pt-BR")}</strong></article>
                  <article><span>Custo OpenAI</span><strong>{costLabel(adminOverview.totals.costMicrosUsd)}</strong></article>
                </section>
                <section className="admin-workspaces-card">
                  <header><div><span className="eyebrow">Workspaces recentes</span><h2>Contas da Umi</h2></div><small>Mês {adminOverview.month.split("-").reverse().join("/")} · até 100 contas</small></header>
                  {adminOverview.workspaces.length ? <div className="admin-table-wrap">
                    <table className="admin-table">
                      <caption className="sr-only">Até 100 workspaces mais recentes e seu uso mensal agregado</caption>
                      <thead><tr><th>Workspace</th><th>Proprietário</th><th>Plano</th><th>Status</th><th>WhatsApp</th><th>Uso mensal</th><th>Custo</th></tr></thead>
                      <tbody>{adminOverview.workspaces.map((workspace) => <tr key={workspace.id}>
                        <td data-label="Workspace"><span><strong>{workspace.name}</strong><small>Criado em {new Date(workspace.createdAt).toLocaleDateString("pt-BR")}</small></span></td>
                        <td data-label="Proprietário"><span><strong>{workspace.ownerName}</strong><small>{workspace.ownerEmail}</small>{workspace.isSuper ? <em>Super</em> : null}</span></td>
                        <td data-label="Plano"><span>{planNames[workspace.planCode] ?? workspace.planCode}</span></td>
                        <td data-label="Status"><span className={`admin-status admin-status-${workspace.status}`}>{workspaceStatusNames[workspace.status] ?? workspace.status}</span></td>
                        <td data-label="WhatsApp"><span>{workspace.whatsappStatus === "connected" ? "Conectado" : workspace.whatsappStatus === "pending" ? "Pendente" : "Não conectado"}</span></td>
                        <td data-label="Uso mensal"><span><strong>{workspace.responses.toLocaleString("pt-BR")} respostas</strong><small>{workspace.metaMessages.toLocaleString("pt-BR")} mensagens Meta</small></span></td>
                        <td data-label="Custo"><span>{costLabel(workspace.costMicrosUsd)}</span></td>
                      </tr>)}</tbody>
                    </table>
                  </div> : <div className="empty-state"><span aria-hidden="true">◇</span><h2>Nenhum workspace ainda</h2><p>Os novos cadastros aparecerão aqui.</p></div>}
                </section>
              </> : adminLoading ? <p className="admin-loading" role="status">Carregando indicadores…</p> : null}
            </>
          ) : view === "inbox" ? (
            <>
              <header className="dashboard-header">
                <div>
                  <span className="eyebrow">Conversas</span>
                  <h1>Inbox do WhatsApp</h1>
                  <p>Assuma uma conversa ou devolva o atendimento para {draft.name || "seu agente"}.</p>
                </div>
                <button className="button button-secondary" type="button" onClick={() => selectedConversation ? setSelectedConversation(null) : setInboxVersion((version) => version + 1)}>
                  {selectedConversation ? "← Todas as conversas" : "Atualizar"}
                </button>
              </header>
              <section className={`inbox-panel ${selectedConversation ? "inbox-thread-open" : ""}`} aria-live="polite">
                {selectedConversation ? (
                  <div className="conversation-thread">
                    <header><div><span className="avatar">{(selectedConversation.contactName || "Contato").slice(0, 2).toUpperCase()}</span><span><strong>{selectedConversation.contactName || "Contato do WhatsApp"}</strong><small>{selectedConversation.optedOutAt ? "Contato solicitou opt-out" : selectedConversation.mode === "human" ? "Atendimento humano" : selectedConversation.mode === "closed" ? "Conversa encerrada" : `Atendido por ${draft.name || "Umi"}`}</small></span></div><div className="thread-actions">{selectedConversation.optedOutAt ? null : selectedConversation.mode === "human" ? <button type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "resume")}>Devolver à Umi</button> : <button type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "handoff")}>Assumir</button>}<button type="button" disabled={selectedConversation.mode === "closed" || conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "close")}>Encerrar</button></div></header>
                    {threadError ? <p className="inline-error" role="alert">{threadError}</p> : null}
                    <div className="thread-messages">{threadLoading ? <p>Carregando mensagens…</p> : conversationMessages.length ? conversationMessages.map((message) => <div className={`thread-message thread-message-${message.direction}`} key={message.id}><p>{message.body || "Conteúdo expirado"}</p><small>{message.status === "send_unknown" ? "Envio em confirmação" : message.status}</small></div>) : <p>Nenhuma mensagem disponível.</p>}</div>
                    {selectedConversation.mode === "human" && !selectedConversation.optedOutAt ? <form className="human-reply" onSubmit={sendHumanReply}><label className="sr-only" htmlFor="human-message">Responder como pessoa</label><input id="human-message" value={humanReply} maxLength={4096} onChange={(event) => { humanReplyKey.current = null; setHumanReply(event.target.value); }} placeholder="Responder como pessoa…" /><button type="submit" disabled={!humanReply.trim() || sendingReply}>{sendingReply ? "Enviando…" : "Enviar"}</button></form> : <div className="thread-mode-note">{selectedConversation.optedOutAt ? "Novas mensagens estão bloqueadas porque o contato pediu opt-out." : selectedConversation.mode === "closed" ? "Reabra assumindo a conversa para responder." : "Assuma a conversa para responder como pessoa."}</div>}
                  </div>
                ) : (
                  <>
                    {threadError ? <p className="inline-error" role="alert">{threadError}</p> : null}
                    {inboxLoading && <p>Carregando conversas…</p>}
                    {!inboxLoading && inboxError && <div className="empty-state"><span aria-hidden="true">!</span><h2>Inbox indisponível</h2><p>{inboxError}</p></div>}
                    {!inboxLoading && !inboxError && !conversations.length && <div className="empty-state"><span aria-hidden="true">▣</span><h2>Nenhuma conversa ainda</h2><p>As conversas aparecem aqui depois que o WhatsApp oficial estiver conectado.</p><button className="button button-primary" type="button" onClick={() => { setStep(4); setView("wizard"); }}>Conectar WhatsApp</button></div>}
                    {!inboxLoading && !inboxError && conversations.map((conversation) => (
                      <article className="conversation-row" key={conversation.id}>
                        <span className="avatar">{(conversation.contactName || "Contato").slice(0, 2).toUpperCase()}</span>
                        <button className="conversation-open" type="button" onClick={() => void openConversation(conversation)}><strong>{conversation.contactName || "Contato do WhatsApp"}</strong><span>{conversation.lastMessage || "Sem conteúdo disponível"}</span></button>
                        <span className="conversation-controls"><em>{conversation.optedOutAt ? "Opt-out" : conversation.mode === "human" ? "Humano" : conversation.mode === "closed" ? "Encerrada" : "Umi"}</em><button type="button" disabled={Boolean(conversation.optedOutAt) || conversationAction === conversation.id} onClick={() => void changeConversation(conversation, conversation.mode === "human" ? "resume" : "handoff")}>{conversationAction === conversation.id ? "Salvando…" : conversation.mode === "human" ? "Devolver" : "Assumir"}</button></span>
                      </article>
                    ))}
                  </>
                )}
              </section>
            </>
          ) : view === "settings" ? (
            <>
              <header className="dashboard-header">
                <div><span className="eyebrow">Ajustes</span><h1>{isSuper ? "Conexão e acesso" : "Conexão e plano"}</h1><p>{isSuper ? "Gerencie as integrações e acesse a visão operacional da Umi." : "Conecte o canal oficial e escolha a franquia adequada ao seu atendimento."}</p></div><button className="button button-secondary" type="button" disabled={loggingOut} onClick={() => void signOut()}>{loggingOut ? "Saindo…" : "Sair da conta"}</button>
              </header>
              {logoutError ? <p className="inline-error" role="alert">{logoutError}</p> : null}
              <div className="settings-grid">
                <section className="settings-card">
                  <span className="eyebrow">WhatsApp</span><h2>{whatsappReady ? "Número conectado" : "Conexão pendente"}</h2><p>{whatsappReady ? "Acompanhe novas mensagens pela inbox." : "Use o fluxo seguro da Meta para escolher uma conta e um número elegíveis."}</p><button className="button button-primary" type="button" onClick={() => { setStep(4); setView("wizard"); }}>{whatsappReady ? "Ver configuração" : "Conectar WhatsApp"}</button>{whatsappReady ? <button className="button button-secondary" type="button" onClick={() => void disconnectWhatsapp()}>Desconectar</button> : null}{whatsappError ? <p className="inline-error" role="alert">{whatsappError}</p> : null}
                </section>
                {isSuper ? <section className="settings-card super-access-card">
                  <span className="eyebrow">Acesso super</span><h2>Features liberadas</h2><p>Sem franquia comercial de respostas ou conhecimento. Limites técnicos, segurança e custos reais continuam sendo registrados.</p>
                  <button className="button button-primary" type="button" onClick={() => window.location.assign("/app/admin")}>Abrir área administrativa</button>
                </section> : <section className="settings-card">
                  <span className="eyebrow">Assinatura Umi</span><h2>Escolha seu plano</h2><p>Plano atual: <strong>{currentPlan === "trial" ? "Teste grátis" : currentPlan === "essential" ? "Essencial" : currentPlan === "pro" ? "Pro" : "Escala"}</strong>. O checkout é hospedado pelo Asaas; a Umi não recebe dados do seu cartão.</p>
                  <div className="billing-period" aria-label="Período de cobrança"><button className={billingPeriod === "monthly" ? "active" : ""} type="button" onClick={() => setBillingPeriod("monthly")}>Mensal</button><button className={billingPeriod === "annual" ? "active" : ""} type="button" onClick={() => setBillingPeriod("annual")}>Anual · 2 meses grátis</button></div>
                  <div className="billing-options">
                    {([['essential', 'Essencial', 'R$ 149', 'R$ 1.490', '600 respostas'], ['pro', 'Pro', 'R$ 299', 'R$ 2.990', '1.500 respostas'], ['scale', 'Escala', 'R$ 599', 'R$ 5.990', '3.000 respostas']] as const).map(([code, name, monthly, annual, quota]) => <button type="button" key={code} disabled={Boolean(checkoutLoading)} onClick={() => void startCheckout(code)}><span><strong>{name}</strong><small>{quota}/mês</small></span><em>{checkoutLoading === code ? "Abrindo…" : billingPeriod === "annual" ? `${annual}/ano` : `${monthly}/mês`}</em></button>)}
                  </div>
                  {checkoutError ? <p className="inline-error" role="alert">{checkoutError}</p> : null}
                  {billingMessage ? <p className="success-message" role="status">{billingMessage}</p> : null}
                  <small className="settings-disclaimer">{billingPeriod === "annual" ? "Plano anual antecipado por Pix ou cartão. " : "Plano mensal por cartão. "}A confirmação ocorre somente após o webhook do Asaas. Tarifas da Meta são separadas.</small>
                  {currentPlan !== "trial" ? <button className="text-button cancel-plan" type="button" disabled={cancelingBilling} onClick={() => void cancelBilling()}>{cancelingBilling ? "Cancelando…" : "Cancelar assinatura"}</button> : null}
                </section>}
                <section className="settings-card settings-data">
                  <span className="eyebrow">Seus dados</span><h2>{isSuper ? "Exportar dados" : "Exportar ou excluir"}</h2><p>{isSuper ? "A exportação continua disponível. A conta super é protegida contra exclusão." : "Baixe uma cópia da conta antes de excluir. A exclusão remove a conta e inicia a limpeza dos recursos associados."}</p>
                  <button className="button button-secondary" type="button" onClick={() => window.location.assign("/api/account/export")}>Exportar meus dados</button>
                  {isSuper ? <p className="protected-note" role="note">Proteção ativa: esta conta não pode ser excluída pelo painel nem pela API.</p> : <><label className="field"><span>Para excluir, digite EXCLUIR</span><input value={deleteConfirmation} onChange={(event) => setDeleteConfirmation(event.target.value)} autoComplete="off" /></label>
                  <button className="button danger-button" type="button" disabled={deleteConfirmation !== "EXCLUIR" || deletingAccount} onClick={() => void deleteAccount()}>{deletingAccount ? "Excluindo…" : "Excluir conta definitivamente"}</button></>}
                  {accountError ? <p className="inline-error" role="alert">{accountError}</p> : null}
                </section>
              </div>
            </>
          ) : (
            <>
          <header className="dashboard-header">
            <div>
              <span className="eyebrow">Visão geral</span>
              <h1>Seu painel.</h1>
              <p>{identityReady ? `${draft.name || "Seu agente"} está pronto para os próximos passos.` : "Seu primeiro agente está quase pronto."}</p>
            </div>
            <button className="button button-primary" type="button" onClick={() => { setStep(nextStep); setView("wizard"); }}>
              {nextAction} <span aria-hidden="true">→</span>
            </button>
          </header>

          {!whatsappReady && (
            <section className="setup-banner">
              <div className="setup-banner-copy">
                <span className="step-count">{readiness / 20} de 5 etapas concluídas</span>
                <h2>{nextAction}.</h2>
                <p>Seu progresso fica salvo com segurança na sua conta Umi.</p>
              </div>
              <button className="button button-dark" type="button" onClick={() => { setStep(nextStep); setView("wizard"); }}>
                Continuar <span aria-hidden="true">→</span>
              </button>
              <div className="banner-orb" aria-hidden="true">u</div>
            </section>
          )}

          <section className="dashboard-grid">
            <article className="agent-overview">
              <div className="card-heading">
                <div>
                  <span className="eyebrow">Seu agente</span>
                  <h2>{draft.name || "Seu agente"}</h2>
                </div>
                <span className="status-pill"><StatusDot /> {whatsappReady ? "Ativo" : identityReady ? "Configuração salva" : "Em configuração"}</span>
              </div>
              <p className="agent-purpose">{draft.objective}</p>
              <div className="agent-facts">
                <div><span>Tom de voz</span><strong>{draft.tone}</strong></div>
                <div><span>Conhecimento</span><strong>{sources.length} fontes conectadas</strong></div>
                <div><span>Qualificação</span><strong>{qualificationQuestions.filter(Boolean).length} perguntas</strong></div>
              </div>
              <div className="agent-actions">
                <button className="button button-primary" type="button" onClick={() => { setStep(3); setView("wizard"); }}>
                  Conversar com {draft.name || "seu agente"}
                </button>
                <button className="button button-secondary" type="button" onClick={() => { setStep(0); setView("wizard"); }}>
                  Editar agente
                </button>
              </div>
            </article>

            <article className="readiness-card">
              <span className="eyebrow">Prontidão</span>
              <div className="readiness-score"><strong>{readiness}</strong><span>%</span></div>
              <div className="readiness-track"><span style={{ width: `${readiness}%` }} /></div>
              <ul>
                <li className={identityReady ? "" : "muted-item"}><span className="check">{identityReady ? "✓" : "○"}</span> Negócio definido</li>
                <li className={knowledgeReady ? "" : "muted-item"}><span className="check">{knowledgeReady ? "✓" : "○"}</span> Base conectada</li>
                <li className={behaviorReady ? "" : "muted-item"}><span className="check">{behaviorReady ? "✓" : "○"}</span> Qualificação configurada</li>
                <li className={testReady ? "" : "muted-item"}><span className="check">{testReady ? "✓" : "○"}</span> Teste concluído</li>
                <li className={whatsappReady ? "" : "muted-item"}><span className="check">{whatsappReady ? "✓" : "○"}</span> WhatsApp conectado</li>
              </ul>
            </article>

            <article className={`usage-card usage-card-${aiUsageState}`} aria-live="polite">
              <div className="usage-card-heading">
                <div>
                  <span className="eyebrow">{isSuper ? "Uso mensal" : "Franquia mensal"}</span>
                  <h2>{aiUsage ? isSuper ? `${aiUsage.used.toLocaleString("pt-BR")} respostas este mês` : `${aiUsage.used.toLocaleString("pt-BR")} de ${(aiUsage.limit ?? 0).toLocaleString("pt-BR")} respostas` : "Carregando uso…"}</h2>
                </div>
                {isSuper ? <strong>Sem franquia</strong> : aiUsageState === "warning" ? <strong>{Math.floor(aiUsageRatio * 100)}% da franquia</strong> : aiUsageState === "paused" ? <strong>Agente pausado</strong> : null}
              </div>
              {aiUsage ? isSuper ? <p>O acesso comercial é ilimitado; tokens, buscas em arquivos e custos continuam contabilizados.</p> : <>
                <div className="usage-track" role="progressbar" aria-label="Respostas de IA usadas no mês" aria-valuemin={0} aria-valuemax={aiUsage.limit ?? 0} aria-valuenow={Math.min(aiUsage.used, aiUsage.limit ?? 0)}><span style={{ width: `${Math.min(aiUsageRatio * 100, 100)}%` }} /></div>
                <p>{aiUsageState === "paused" ? "A franquia foi atingida. Novas respostas automáticas estão pausadas e as conversas seguem para atendimento humano." : aiUsageState === "warning" ? "Você chegou a 80% da franquia. Faça upgrade antes do limite para manter as respostas automáticas." : "A contagem reinicia no próximo ciclo. Não há cobrança automática por excedente."}</p>
              </> : <p>Consultando a franquia vigente do seu plano.</p>}
            </article>
          </section>

          <section className="activity-section">
            <div className="section-heading-row">
              <div><span className="eyebrow">Atividade recente</span><h2>O que seu agente já sabe fazer</h2></div>
              <button className="text-button" type="button" onClick={() => { setStep(2); setView("wizard"); }}>Ver configuração →</button>
            </div>
            <div className="activity-list">
              <div><span className="activity-icon">⌕</span><span><strong>Busca na base</strong><small>Responde usando somente fontes aprovadas</small></span><em>{knowledgeReady ? "Configurado" : "Pendente"}</em></div>
              <div><span className="activity-icon">?</span><span><strong>Qualificação natural</strong><small>Coleta até três informações antes do handoff</small></span><em>{behaviorReady ? "Configurado" : "Pendente"}</em></div>
              <div><span className="activity-icon">↗</span><span><strong>Transferência humana</strong><small>Reconhece limites e chama sua equipe</small></span><em>{enabledTools.includes("transferir_humano") ? "Configurado" : "Pendente"}</em></div>
            </div>
          </section>
            </>
          )}
        </section>
        <nav className="bottom-nav" aria-label="Navegação mobile">
          <button className={view === "dashboard" ? "active" : ""} type="button" onClick={openDashboard}><span aria-hidden="true">⌂</span>Início</button>
          <button className={view === "inbox" ? "active" : ""} type="button" onClick={() => setView("inbox")}><span aria-hidden="true">▣</span>Conversas</button>
          <button type="button" onClick={() => { setStep(0); setView("wizard"); }}><span aria-hidden="true">◎</span>Agente</button>
          <button className={view === "settings" || view === "admin" ? "active" : ""} type="button" onClick={() => setView("settings")}><span aria-hidden="true">⚙</span>Ajustes</button>
        </nav>
      </main>
    );
  }

  if (view === "wizard") {
    return (
      <main className="wizard-shell">
        <aside className="wizard-aside">
          <button className="brand-button" type="button" onClick={() => setView("landing")}>
            <Brand />
          </button>
          <div className="wizard-intro">
            <span className="eyebrow">Novo agente</span>
            <h1>Vamos criar alguém que atende como você.</h1>
            <p>Cinco passos, sem código. Você pode ajustar tudo antes de conectar.</p>
          </div>
          <ol className="wizard-steps">
            {steps.map((label, index) => (
              <li key={label} className={index === step ? "current" : index < step ? "done" : ""}>
                <button type="button" onClick={() => setStep(index)} aria-current={index === step ? "step" : undefined}>
                  <span>{index < step ? "✓" : index + 1}</span>
                  <div><strong>{label}</strong><small>{index === 0 ? "Quem é o agente" : index === 1 ? "O que ele sabe" : index === 2 ? "Como qualifica e transfere" : index === 3 ? "Converse antes de publicar" : "Conexão oficial da Meta"}</small></div>
                </button>
              </li>
            ))}
          </ol>
          <div className="wizard-aside-note">
            <span aria-hidden="true">✦</span>
            <p><strong>Você está no controle.</strong> O agente só usa as fontes e ações que você aprovar.</p>
          </div>
        </aside>

        <section className="wizard-main">
          <header className="wizard-topbar">
            <button className="back-link" type="button" onClick={openDashboard}>← Voltar ao dashboard</button>
            <span>Etapa {step + 1} de {steps.length}</span>
          </header>
          <div className="mobile-progress" aria-label={`Etapa ${step + 1} de ${steps.length}`}>
            <span style={{ width: progress }} />
          </div>

          <div className={`wizard-content ${step === 3 ? "wizard-content-wide" : ""}`}>
            {step === 0 && (
              <section aria-labelledby="identity-title">
                <span className="eyebrow">01 · Negócio</span>
                <h2 id="identity-title">Conte como seu negócio atende.</h2>
                <p className="section-lead">Isso orienta a personalidade e deixa cada resposta mais coerente com seu negócio.</p>
                <div className="form-grid">
                  <label className="field"><span>Nome do agente</span><input value={draft.name} onChange={(event) => updateDraft("name", event.target.value)} placeholder="Ex.: Lia" /></label>
                  <label className="field"><span>Nome do negócio</span><input value={draft.company} onChange={(event) => updateDraft("company", event.target.value)} placeholder="Ex.: Pronto Lar" /></label>
                  <label className="field"><span>Tom de voz</span><select value={draft.tone} onChange={(event) => updateDraft("tone", event.target.value)}><option>Acolhedor e objetivo</option><option>Próximo e descontraído</option><option>Profissional e direto</option><option>Calmo e didático</option></select></label>
                  <label className="field field-full"><span>Principal objetivo</span><textarea value={draft.objective} onChange={(event) => updateDraft("objective", event.target.value)} rows={3} /></label>
                </div>
                <div className="live-preview"><span className="avatar avatar-agent">{draft.name.slice(0, 1).toUpperCase() || "U"}</span><div><small>Primeira mensagem</small><p>Sou o assistente virtual da {draft.company || "sua empresa"}, operado com IA. Posso errar. Não envie senhas ou dados de cartão. Digite HUMANO para falar com uma pessoa. Privacidade: {draft.privacyUrl || "adicione o link da sua empresa"}.</p></div></div>
              </section>
            )}

            {step === 1 && (
              <section aria-labelledby="knowledge-title">
                <span className="eyebrow">02 · Conhecimento</span>
                <h2 id="knowledge-title">Mostre o que seu agente precisa saber.</h2>
                <p className="section-lead">Adicione documentos ou uma nota. A OpenAI indexa o conteúdo e cada resposta pode citar a fonte usada.</p>
                <label className="upload-zone">
                  <input type="file" multiple accept=".pdf,.docx,.txt,.md" onChange={addFiles} disabled={uploading} />
                  <span className="upload-icon" aria-hidden="true">↑</span>
                  <strong>{uploading ? "Enviando e indexando..." : "Solte arquivos aqui ou clique para escolher"}</strong>
                  <small>PDF, DOCX, TXT ou MD · até 10 MB por arquivo</small>
                </label>
                <div className="or-divider"><span>ou cole uma informação</span></div>
                <div className="url-row"><label className="field"><span>Nota do negócio</span><textarea rows={3} value={sourceText} onChange={(event) => setSourceText(event.target.value)} placeholder="Ex.: atendemos de segunda a sexta, das 8h às 18h." /></label><button className="button button-secondary" type="button" disabled={!sourceText.trim() || uploading} onClick={addTextSource}>Adicionar</button></div>
                {knowledgeError && <p className="inline-error" role="alert">{knowledgeError}</p>}
                <div className="source-list" aria-live="polite">
                  {sources.map((source) => (
                    <div key={source.id}><span className="file-mark">{source.name.includes(".") ? source.name.split(".").pop()?.toUpperCase() : "TXT"}</span><span><strong>{source.name}</strong><small className={`source-status source-status-${source.status}`}>{source.status === "ready" ? "Pronta para consulta" : source.status === "indexing" ? "OpenAI está indexando" : source.status === "error" ? "Falha ao indexar · tente novamente no teste" : "Será indexada no primeiro teste"}</small></span><button type="button" aria-label={`Remover ${source.name}`} disabled={uploading} onClick={() => void removeSource(source)}>×</button></div>
                  ))}
                </div>
              </section>
            )}

            {step === 2 && (
              <section aria-labelledby="behavior-title">
                <span className="eyebrow">03 · Comportamento</span>
                <h2 id="behavior-title">Defina como ele conversa e age.</h2>
                <p className="section-lead">A conversa fica natural; as ações continuam previsíveis e visíveis para você.</p>
                <label className="field"><span>Orientações importantes</span><textarea value={draft.instructions} onChange={(event) => updateDraft("instructions", event.target.value)} rows={5} /></label>
                <label className="field privacy-field"><span>Política de privacidade da sua empresa <small>opcional no teste</small></span><input type="url" value={draft.privacyUrl} onChange={(event) => updateDraft("privacyUrl", event.target.value)} placeholder="https://suaempresa.com.br/privacidade" /></label>
                <fieldset className="qualification-fieldset">
                  <legend>Perguntas de qualificação <small>até 3</small></legend>
                  {qualificationQuestions.map((question, index) => (
                    <label className="field" key={index}><span>Pergunta {index + 1}</span><input value={question} maxLength={140} onChange={(event) => updateQuestion(index, event.target.value)} placeholder="Deixe em branco para não perguntar" /></label>
                  ))}
                  <p>O agente faz uma pergunta por vez e respeita o contexto da conversa.</p>
                </fieldset>
                <fieldset className="tool-fieldset">
                  <legend>Ações permitidas</legend>
                  {toolOptions.map((tool) => (
                    <label key={tool.id} className="tool-option">
                      <span className="tool-icon" aria-hidden="true">↗</span>
                      <span><strong>{tool.name}</strong><small>{tool.description}</small></span>
                      <input type="checkbox" checked readOnly aria-label="Transferência humana sempre ativa" />
                    </label>
                  ))}
                </fieldset>
                <div className="safety-note"><span aria-hidden="true">✓</span><p><strong>Limite seguro ativado.</strong> Se não houver fonte ou ação aprovada, {draft.name || "o agente"} pede contexto ou transfere para alguém.</p></div>
              </section>
            )}

            {step === 3 && (
              <section className="test-layout" aria-labelledby="test-title">
                <div className="test-copy">
                  <span className="eyebrow">04 · Teste</span>
                  <h2 id="test-title">Converse com {draft.name || "seu agente"}.</h2>
                  <p className="section-lead">Teste dúvidas reais, a qualificação e o pedido de atendimento humano antes de conectar.</p>
                  <div className="test-prompts">
                    <span>Experimente:</span>
                    {["Vocês atendem no Centro?", "Preciso de um orçamento", "Quero falar com uma pessoa"].map((prompt) => <button type="button" key={prompt} onClick={() => setTestInput(prompt)}>{prompt}</button>)}
                  </div>
                  <div className="trace-card">
                    <span className="eyebrow">Por trás da resposta</span>
                    <div><span className="check">✓</span><p><strong>Modelo</strong><small>gpt-5.6-luna · reasoning none</small></p></div>
                    <div><span className="check">{lastAssistant?.source ? "✓" : "○"}</span><p><strong>Fonte recuperada</strong><small>{lastAssistant?.source ?? "aguardando pergunta"}</small></p></div>
                    <div><span className="check">{lastAssistant?.tool ? "✓" : "○"}</span><p><strong>Ação executada</strong><small>{lastAssistant?.tool ?? "nenhuma ação nesta conversa"}</small></p></div>
                  </div>
                </div>
                <div className="chat-card">
                  <header><span className="avatar avatar-agent">{draft.name.slice(0, 1).toUpperCase() || "U"}</span><span><strong>{draft.name || "Seu agente"}</strong><small><StatusDot /> Online para teste</small></span><em>OpenAI · GPT-5.6 Luna</em></header>
                  <div className="chat-body" aria-live="polite">
                    <div className="day-label">Hoje</div>
                    {!messages.length && <div className="chat-empty"><strong>Pronta para conversar.</strong><span>Escolha uma sugestão ou escreva sua própria pergunta.</span></div>}
                    {messages.map((message, index) => (
                      <div className={`message message-${message.role}`} key={`${message.text}-${index}`}>
                        <p>{message.text}</p>
                        {message.tool && <span className="message-meta">⌘ {message.tool}</span>}
                        {message.source && <span className="message-meta">▤ Fonte: {message.source}</span>}
                      </div>
                    ))}
                    {typing && <div className="typing" aria-label={`${draft.name || "O agente"} está digitando`}><i /><i /><i /></div>}
                    {chatError && <div className="chat-error" role="alert">{chatError}</div>}
                  </div>
                  <form className="chat-input" onSubmit={sendTest}>
                    <label className="sr-only" htmlFor="test-message">Mensagem de teste</label>
                    <input id="test-message" value={testInput} onChange={(event) => setTestInput(event.target.value)} placeholder={`Converse com ${draft.name || "seu agente"}...`} />
                    <button type="submit" disabled={!testInput.trim() || typing} aria-label="Enviar mensagem">→</button>
                  </form>
                </div>
              </section>
            )}

            {step === 4 && (
              <section aria-labelledby="whatsapp-title">
                <span className="eyebrow">05 · WhatsApp</span>
                <h2 id="whatsapp-title">Conecte seu WhatsApp oficial.</h2>
                <p className="section-lead">A Meta abre uma janela segura para você escolher uma conta e um número elegíveis. A Umi não pede sua senha do WhatsApp.</p>
                <div className="whatsapp-connect-card">
                  <span className="whatsapp-mark" aria-hidden="true">W</span>
                  <div><strong>WhatsApp Cloud API</strong><p>{whatsappState === "connected" ? "Número conectado com sucesso." : "O teste de 14 dias ou 100 respostas começa apenas após a conexão."}</p></div>
                  <button className="button button-primary" type="button" disabled={whatsappState === "connecting" || whatsappState === "connected"} onClick={() => void connectWhatsapp()}>{whatsappState === "connecting" ? "Abrindo Meta…" : whatsappState === "connected" ? "Conectado" : "Conectar com a Meta"}</button>
                </div>
                {whatsappError && <p className="inline-error" role="alert">{whatsappError}</p>}
                <div className="connection-notes">
                  <h3>Antes de conectar</h3>
                  <ul><li>Use um número brasileiro (+55) elegível para a API oficial.</li><li>A disponibilidade de Coexistence depende da elegibilidade informada pela Meta.</li><li>Fora da janela de atendimento de 24 horas, mensagens livres são bloqueadas.</li><li>Você pode assumir qualquer conversa pela inbox.</li></ul>
                </div>
              </section>
            )}
          </div>

          {agentError ? <p className="wizard-save-error" role="alert">{agentError}</p> : null}
          <footer className="wizard-footer">
            <button className="button button-secondary" type="button" disabled={savingAgent} onClick={() => step === 0 ? void saveAndExit() : setStep((current) => current - 1)}>{step === 0 ? "Salvar e sair" : "Voltar"}</button>
            {step < steps.length - 1 ? (
              <button className="button button-primary" type="button" disabled={!canContinue || savingAgent || uploading} onClick={() => void continueWizard()}>{savingAgent ? "Salvando…" : "Continuar"} <span aria-hidden="true">→</span></button>
            ) : (
              <button className="button button-primary" type="button" disabled={savingAgent} onClick={() => void finishAgent()}>{savingAgent ? "Salvando…" : "Salvar e ir ao painel"} <span aria-hidden="true">✓</span></button>
            )}
          </footer>
        </section>
      </main>
    );
  }

  return (
    <main className="landing">
      <nav className="topnav" aria-label="Navegação principal">
        <Link className="brand-button" href="/" aria-label="Umi, página inicial"><Brand /></Link>
        <div className="nav-links"><a href="#como-funciona">Como funciona</a><Link href="/para/servicos">Para serviços</Link><Link href="/precos">Preços</Link></div>
        <div className="nav-actions"><Link className="button button-ghost" href="/login">Entrar</Link><Link className="button button-primary" href="/login">Criar meu agente</Link></div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <span className="announcement"><StatusDot tone="coral" /> Agente de IA para WhatsApp oficial</span>
          <h1>Seu WhatsApp responde clientes, qualifica oportunidades e <em>chama você na hora certa.</em></h1>
          <p>Ensine a Umi com as informações da sua empresa, conecte o WhatsApp oficial e acompanhe tudo pelo celular. Sem código e sem fluxos complicados.</p>
          <div className="hero-actions"><Link className="button button-primary button-large" href="/login">Criar meu agente grátis <span aria-hidden="true">→</span></Link><a className="button button-play" href="#como-funciona"><span aria-hidden="true">▶</span> Ver como funciona</a></div>
          <div className="trust-line" aria-label="Tecnologias e controle"><span>API oficial da Meta</span><span>IA da OpenAI</span><span>Você assume quando quiser</span></div>
        </div>

        <div className="hero-product" aria-label="Prévia do Umi">
          <div className="hero-organic-shape" aria-hidden="true" />
          <div className="preview-window">
            <div className="preview-bar"><span className="preview-brand"><span aria-hidden="true" /> Umi workspace</span><div><i /><i /><span className="avatar">PL</span></div></div>
            <div className="preview-layout">
              <aside><span className="preview-nav-active">⌂</span><span>◎</span><span>▤</span><span>⌘</span></aside>
              <div className="preview-main">
                <div className="preview-title"><span><small>Seu agente</small><strong>Lia</strong></span><em><StatusDot /> Pronta para teste</em></div>
                <div className="preview-chat">
                  <div className="preview-user">Preciso consertar um vazamento na cozinha.</div>
                  <div className="preview-bot"><span className="mini-avatar">L</span><div><p>Posso ajudar a encaminhar seu pedido. <strong>Em qual bairro</strong> será o atendimento?</p><small>▤ FAQ de atendimento &nbsp; · &nbsp; ? Qualificação 1 de 3</small></div></div>
                </div>
                <div className="preview-input"><span>Digite uma mensagem...</span><b>→</b></div>
              </div>
              <aside className="preview-inspector"><small>Por trás da resposta</small><div><span>✓</span><p><strong>Fonte</strong><em>FAQ aprovado</em></p></div><div><span>✓</span><p><strong>Qualificação</strong><em>bairro</em></p></div><div><span>○</span><p><strong>Handoff</strong><em>quando necessário</em></p></div></aside>
            </div>
          </div>
          <div className="floating-note"><span>✦</span><p><strong>Resposta com contexto</strong><small>Baseada em uma fonte aprovada</small></p></div>
        </div>
      </section>

      <section className="audience-strip" id="para-quem"><span>Feito para pequenas empresas de serviços</span><div><strong>Estética não médica</strong><strong>Educação</strong><strong>Imobiliárias</strong><strong>Manutenção</strong></div></section>

      <section className="how-section" id="como-funciona">
        <div className="section-kicker">Do zero ao primeiro atendimento</div>
        <div className="section-title-row"><h2>Coloque seu conhecimento<br /><em>para conversar.</em></h2><p>Você ensina a Umi, testa as respostas e conecta um número elegível pela API oficial da Meta.</p></div>
        <div className="steps-grid">
          <article><span>01</span><div className="step-visual identity-visual"><i>L</i><b>Lia</b><small>Acolhedora e objetiva</small></div><h3>Conte sobre seu negócio</h3><p>Defina objetivo, tom e limites em perguntas simples.</p></article>
          <article><span>02</span><div className="step-visual files-visual"><i>PDF</i><i>DOCX</i><i>TXT</i></div><h3>Envie seus materiais</h3><p>Documentos e notas viram respostas apoiadas em fontes.</p></article>
          <article><span>03</span><div className="step-visual action-visual"><i>?</i><b>qualificar lead</b><em>✓</em></div><h3>Defina a qualificação</h3><p>Escolha até três perguntas e quando chamar sua equipe.</p></article>
          <article><span>04</span><div className="step-visual chat-visual"><i>Preciso de ajuda</i><b>Em qual bairro?</b></div><h3>Teste e conecte</h3><p>Ajuste a conversa e conecte o WhatsApp oficial.</p></article>
        </div>
      </section>

      <section className="feature-section" id="recursos">
        <div className="feature-copy"><span className="section-kicker">Não é só mais um chatbot</span><h2>Atendimento útil.<br />Controle humano.</h2><p>A Umi responde com o conhecimento da empresa, entende o que o cliente procura e sai do caminho quando sua equipe precisa assumir.</p><Link className="button button-dark" href="/login">Experimentar agora →</Link></div>
        <div className="feature-list">
          <article><span>01</span><div><h3>Responde com o que sua empresa sabe</h3><p>A Umi consulta seus materiais antes de responder.</p></div><em>FONTES</em></article>
          <article><span>02</span><div><h3>Qualifica sem virar formulário</h3><p>Faz até três perguntas importantes de forma natural.</p></div><em>LEADS</em></article>
          <article><span>03</span><div><h3>Chama uma pessoa na hora certa</h3><p>O cliente digita HUMANO ou o agente reconhece dúvidas e limites.</p></div><em>HANDOFF</em></article>
        </div>
      </section>

      <section className="whatsapp-later">
        <span className="soon-tag">Integração oficial</span><h2>WhatsApp Cloud API,<br /><em>sem atalhos não oficiais.</em></h2><p>A conexão é feita pela Meta com uma conta e um número elegíveis. A disponibilidade de Coexistence depende da elegibilidade da conta.</p><Link className="text-link" href="/whatsapp-api-oficial">Entenda a conexão oficial →</Link>
      </section>

      <section className="pricing-section" id="precos">
        <div className="section-kicker">Planos simples e previsíveis</div><h2>Comece pequeno. Cresça quando precisar.</h2><p>Todos os planos incluem um agente, um número, inbox, qualificação e handoff humano.</p>
        <div className="pricing-grid">
          <article><span className="plan-name">Essencial</span><h3><small>R$</small>149<em>/mês</em></h3><p>600 respostas de IA por mês</p><ul><li>10 arquivos · 25 MB</li><li>Suporte em até 2 dias úteis</li><li>R$ 1.490 no anual</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
          <article className="plan-featured"><span className="plan-badge">Mais escolhido</span><span className="plan-name">Pro</span><h3><small>R$</small>299<em>/mês</em></h3><p>1.500 respostas de IA por mês</p><ul><li>50 arquivos · 100 MB</li><li>Revisão de lançamento</li><li>R$ 2.990 no anual</li></ul><Link className="button button-primary" href="/login">Começar grátis</Link></article>
          <article><span className="plan-name">Escala</span><h3><small>R$</small>599<em>/mês</em></h3><p>3.000 respostas de IA por mês</p><ul><li>100 arquivos · 250 MB</li><li>Suporte prioritário</li><li>R$ 5.990 no anual</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
        </div>
        <p className="pricing-note">Teste por 14 dias ou 100 respostas, sem cartão. Tarifas da Meta, quando aplicáveis, são cobradas separadamente. Sem cobrança automática por excedente.</p><Link className="text-link" href="/precos">Ver todos os detalhes dos planos →</Link>
      </section>

      <section className="faq-section" id="duvidas">
        <div><span className="section-kicker">Dúvidas frequentes</span><h2>Antes de conectar</h2></div>
        <div className="faq-list">
          <details><summary>A Umi usa a API oficial do WhatsApp?</summary><p>Sim. A integração prevista é a WhatsApp Cloud API da Meta. Não usamos automações baseadas em QR code.</p></details>
          <details><summary>Posso usar meu número atual?</summary><p>Depende da elegibilidade informada pela Meta. Quando Coexistence não estiver disponível, será necessário usar um número novo ou migrado.</p></details>
          <details><summary>Uma pessoa pode assumir a conversa?</summary><p>Sim. O cliente pode digitar HUMANO e sua equipe também pode pausar ou retomar o agente pela inbox.</p></details>
          <details><summary>Quando começa o teste grátis?</summary><p>O teste começa após a conexão bem-sucedida do WhatsApp e termina em 14 dias ou 100 respostas, o que ocorrer primeiro.</p></details>
        </div>
      </section>

      <section className="final-cta"><div className="cta-orb" aria-hidden="true">u</div><span className="section-kicker">Comece agora</span><h2>Coloque seu primeiro atendimento com IA no ar sem escrever uma linha de código.</h2><Link className="button button-coral button-large" href="/login">Criar meu agente grátis →</Link></section>
      <footer className="site-footer"><Link className="brand-button" href="/"><Brand /></Link><div className="footer-links"><Link href="/precos">Preços</Link><Link href="/privacidade">Privacidade</Link><Link href="/termos">Termos</Link><Link href="/suporte">Suporte</Link></div><span>© 2026 Umi</span></footer>
      <script type="application/ld+json">{JSON.stringify({ "@context": "https://schema.org", "@graph": [{ "@type": "Organization", name: "Umi", url: "/" }, { "@type": "SoftwareApplication", name: "Umi", applicationCategory: "BusinessApplication", operatingSystem: "Web", description: "Agente de IA para WhatsApp oficial que responde, qualifica e transfere conversas para uma pessoa.", offers: [{ "@type": "Offer", name: "Essencial", price: "149", priceCurrency: "BRL" }, { "@type": "Offer", name: "Pro", price: "299", priceCurrency: "BRL" }, { "@type": "Offer", name: "Escala", price: "599", priceCurrency: "BRL" }] }, { "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "A Umi usa a API oficial do WhatsApp?", acceptedAnswer: { "@type": "Answer", text: "Sim. A integração prevista é a WhatsApp Cloud API da Meta." } }, { "@type": "Question", name: "Uma pessoa pode assumir a conversa?", acceptedAnswer: { "@type": "Answer", text: "Sim. O cliente pode pedir uma pessoa e a equipe pode pausar ou retomar o agente pela inbox." } }] }] })}</script>
    </main>
  );
}

export default function Home() {
  return <UmiExperience />;
}
