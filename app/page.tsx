"use client";

import { ChangeEvent, Fragment, KeyboardEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { toast, Toaster } from "./_components/toast";
import { Skeleton } from "./_components/skeleton";

type View = "landing" | "dashboard" | "wizard" | "inbox" | "settings" | "admin";
type Role = "assistant" | "user";
type AgentStatus = "draft" | "active" | "paused";
type LiveState = "syncing" | "live" | "reconnecting" | "offline";
type LiveResource = "account" | "connection" | "conversations" | "messages";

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
  contactId?: string | null;
  lastMessage: string | null;
  lastMessageType?: ConversationMessage["type"];
  lastMessageAt?: number | null;
  lastInboundAt?: number | null;
  windowExpiresAt?: number | null;
  updatedAt?: number | null;
  mode: "bot" | "human" | "closed";
  optedOutAt?: number | null;
  lastReadAt?: number | null;
  hasUnread?: boolean;
  canReply?: boolean;
  handoffReason?: string | null;
  qualificationStage?: string | null;
  summary?: string | null;
};

type ConversationCounts = {
  all: number;
  bot: number;
  human: number;
  closed: number;
};

type ConversationMessage = {
  id: string;
  direction: "inbound" | "outbound";
  body: string | null;
  type?: "text" | "image" | "audio" | "template" | "unsupported";
  mediaUrl?: string | null;
  mediaType?: string | null;
  status: string;
  createdAt: number;
  providerTimestamp?: number | null;
};

type CatalogProduct = {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  priceCents: number;
  options: string[];
  available: boolean;
  imageUrl: string | null;
  updatedAt?: number;
};

type ProductForm = {
  name: string;
  sku: string;
  description: string;
  price: string;
  options: string;
  available: boolean;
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
  mode?: "onboarding" | "edit";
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

const emptyProductForm: ProductForm = {
  name: "",
  sku: "",
  description: "",
  price: "",
  options: "",
  available: true,
};

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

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
      reject(new Error("A conexão do WhatsApp demorou demais para carregar."));
    }, 15_000);
    const initialize = () => {
      window.clearTimeout(timeout);
      if (!window.FB) {
        reject(new Error("A conexão do WhatsApp não ficou disponível."));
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
        reject(new Error("Não foi possível carregar a conexão do WhatsApp."));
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
      reject(new Error("Não foi possível carregar a conexão do WhatsApp."));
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
        reject(new Error("A conexão do WhatsApp foi cancelada."));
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
      reject(new Error("A conexão do WhatsApp expirou. Tente novamente."));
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

// Masks a local Brazilian number (10-11 digits, no country code) for typing.
// The 55 country code is prepended before sending, matching the backend /^55\d{10,11}$/ rule.
function maskBrPhone(value: string) {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

type ConversationStatusTone = "teal" | "amber" | "gray" | "red";

function conversationStatus(mode: Conversation["mode"], optedOutAt?: number | null): { label: string; tone: ConversationStatusTone } {
  if (optedOutAt) return { label: "Opt-out", tone: "red" };
  if (mode === "human") return { label: "Com você", tone: "amber" };
  if (mode === "closed") return { label: "Encerrada", tone: "gray" };
  return { label: "Com a Umi", tone: "teal" };
}

function conversationLabel(conversation: Conversation): string {
  if (conversation.contactName?.trim()) return conversation.contactName.trim();
  const digits = (conversation.contactId ?? "").replace(/\D/g, "");
  if (digits.startsWith("55") && digits.length >= 12) return maskBrPhone(digits.slice(2));
  return digits ? `+${digits}` : "Contato do WhatsApp";
}

function conversationInitials(conversation: Conversation): string {
  const label = conversationLabel(conversation);
  if (conversation.contactName?.trim()) {
    const parts = label.split(/\s+/).filter(Boolean);
    return (parts.length > 1 ? `${parts[0][0]}${parts.at(-1)?.[0] ?? ""}` : label.slice(0, 2)).toUpperCase();
  }
  return label.replace(/\D/g, "").slice(-2) || "WA";
}

const handoffReasons: Record<string, string> = {
  human_requested: "O cliente pediu uma pessoa",
  unsupported_media: "A mensagem precisa de contexto humano",
  unsupported_audio_format: "O áudio não pôde ser processado",
  quota_reached: "A franquia automática foi atingida",
  automation_unavailable: "A automação está indisponível",
  invalid_text: "A mensagem não pôde ser entendida",
  manual: "Você assumiu esta conversa",
};

const qualificationStages: Record<string, string> = {
  new: "Novo contato",
  collecting: "Coletando informações",
  qualified: "Qualificado",
  handoff: "Pronto para atendimento",
};

function handoffLabel(reason?: string | null): string {
  return reason ? handoffReasons[reason] ?? "A conversa precisa de uma pessoa" : "A conversa precisa de uma pessoa";
}

function qualificationLabel(stage?: string | null): string {
  return stage ? qualificationStages[stage] ?? stage : "Atendimento WhatsApp";
}

function relativeTime(ms?: number | null): string {
  if (!ms) return "";
  const date = new Date(ms);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "ontem";
  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86_400_000);
  if (diffDays < 7) return date.toLocaleDateString("pt-BR", { weekday: "short" });
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

function clockTime(ms?: number | null): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function daySeparator(ms: number): string {
  const date = new Date(ms);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Hoje";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Ontem";
  return date.toLocaleDateString("pt-BR", { day: "2-digit", month: "long" });
}

function isSameDay(a: number, b: number): boolean {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export function UmiExperience({ initialView = "landing", initialStep = 0, mode = "edit" }: HomeProps) {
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
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(initialView !== "landing");
  const [catalogError, setCatalogError] = useState("");
  const [savingProduct, setSavingProduct] = useState(false);
  const [deletingProductId, setDeletingProductId] = useState("");
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [productForm, setProductForm] = useState<ProductForm>(emptyProductForm);
  const [productPhoto, setProductPhoto] = useState<File | null>(null);
  const productPhotoRef = useRef<HTMLInputElement>(null);
  const catalogFormRef = useRef<HTMLFormElement>(null);
  const productCreateKeyRef = useRef("");
  const enabledTools = ["transferir_humano"];
  const [messages, setMessages] = useState<Message[]>([]);
  const [testInput, setTestInput] = useState("");
  const [typing, setTyping] = useState(false);
  const [chatError, setChatError] = useState("");
  const [whatsappState, setWhatsappState] = useState<"idle" | "connecting" | "qr" | "reconnecting" | "connected" | "error">("idle");
  const [whatsappMethod, setWhatsappMethod] = useState<"qr" | "embedded_signup" | null>(null);
  const [whatsappQr, setWhatsappQr] = useState<string | null>(null);
  const [whatsappError, setWhatsappError] = useState("");
  const [agentStatus, setAgentStatus] = useState<AgentStatus>("draft");
  const [liveState, setLiveState] = useState<LiveState>("syncing");
  const [clockNow, setClockNow] = useState(0);
  const [pairingMode, setPairingMode] = useState<"qr" | "code">("qr");
  const [pairPhone, setPairPhone] = useState("");
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [requestingCode, setRequestingCode] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [inboxCounts, setInboxCounts] = useState<ConversationCounts>({ all: 0, bot: 0, human: 0, closed: 0 });
  const [inboxNextCursor, setInboxNextCursor] = useState<string | null>(null);
  const [inboxLoadingMore, setInboxLoadingMore] = useState(false);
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
  const [inboxSearch, setInboxSearch] = useState("");
  const [inboxFilter, setInboxFilter] = useState<"all" | "bot" | "human" | "closed">("all");
  const [inboxUrlInitialized, setInboxUrlInitialized] = useState(false);
  const threadAnchorRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const selectedConversationRef = useRef<Conversation | null>(null);
  const threadRequestRef = useRef(0);
  const threadAbortRef = useRef<AbortController | null>(null);
  const openConversationRef = useRef<(conversation: Conversation) => Promise<void>>(async () => {});
  const inboxSearchRef = useRef("");
  const inboxFilterRef = useRef<"all" | "bot" | "human" | "closed">("all");
  const viewRef = useRef<View>(initialView);
  const initialConversationRef = useRef<string | null>(null);
  const inboxUrlReadyRef = useRef(false);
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
    : step === 1 ? Boolean(sources.length || products.length)
    : step === 2 ? qualificationQuestions.some((question) => question.trim()) : true;
  const lastAssistant = useMemo(
    () => [...messages].reverse().find((message) => message.role === "assistant"),
    [messages],
  );
  const identityReady = Boolean(draft.name.trim() && draft.company.trim() && draft.objective.trim());
  const knowledgeReady = sources.length > 0 || products.length > 0;
  const behaviorReady = qualificationQuestions.some((question) => question.trim()) && enabledTools.includes("transferir_humano");
  const testReady = messages.some((message) => message.role === "assistant");
  const whatsappReady = whatsappState === "connected";
  const readiness = [identityReady, knowledgeReady, behaviorReady, testReady, whatsappReady].filter(Boolean).length * 20;
  const nextStep = !identityReady ? 0 : !knowledgeReady ? 1 : !behaviorReady ? 2 : !testReady ? 3 : 4;
  const nextAction = ["Conte sobre seu negócio", "Adicione uma fonte ou produto", "Revise a qualificação", "Teste uma conversa", "Conecte o WhatsApp"][nextStep];
  const aiUsageRatio = aiUsage?.limit ? aiUsage.used / aiUsage.limit : 0;
  const aiUsageState = aiUsageRatio >= 1 ? "paused" : aiUsageRatio >= 0.8 ? "warning" : "normal";
  const liveStateLabel = liveState === "live"
    ? "Ao vivo"
    : liveState === "syncing"
      ? "Sincronizando"
      : liveState === "reconnecting"
        ? "Reconectando"
        : "Sem sinal";
  const liveStateTone = liveState === "live" ? "live" : liveState === "offline" ? "offline" : "waiting";

  const localConversationCounts = useMemo(() => ({
    all: conversations.length,
    bot: conversations.filter((c) => c.mode === "bot").length,
    human: conversations.filter((c) => c.mode === "human").length,
    closed: conversations.filter((c) => c.mode === "closed").length,
  }), [conversations]);
  const conversationCounts = inboxCounts.all || conversations.length ? inboxCounts : localConversationCounts;
  const filteredConversations = conversations;

  useEffect(() => {
    selectedConversationRef.current = selectedConversation;
  }, [selectedConversation]);

  useEffect(() => {
    const tick = () => setClockNow(Date.now());
    tick();
    const interval = window.setInterval(tick, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (initialView === "landing") return;
    const timer = window.setTimeout(() => {
      const url = new URL(window.location.href);
      const requestedFilter = url.searchParams.get("mode");
      if (initialView === "inbox" || url.pathname === "/app/conversas") {
        setInboxSearch(url.searchParams.get("q") ?? "");
        if (requestedFilter === "bot" || requestedFilter === "human" || requestedFilter === "closed") {
          setInboxFilter(requestedFilter);
        }
        initialConversationRef.current = url.searchParams.get("conversation");
      }
      inboxUrlReadyRef.current = true;
      setInboxUrlInitialized(true);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialView]);

  useEffect(() => {
    if (!inboxUrlReadyRef.current || !inboxUrlInitialized || initialView === "landing") return;
    const url = new URL(window.location.href);
    const path = mode === "onboarding"
      ? "/app/onboarding"
      : view === "inbox"
        ? "/app/conversas"
        : view === "wizard"
          ? step === 4 ? "/app/configuracoes/whatsapp" : "/app/agente"
          : view === "settings"
            ? "/app/configuracoes/plano"
            : view === "admin" ? "/app/admin" : "/app";
    url.pathname = path;
    if (view === "inbox") {
      if (inboxSearch.trim()) url.searchParams.set("q", inboxSearch.trim());
      else url.searchParams.delete("q");
      if (inboxFilter !== "all") url.searchParams.set("mode", inboxFilter);
      else url.searchParams.delete("mode");
      if (selectedConversation?.id) url.searchParams.set("conversation", selectedConversation.id);
      else url.searchParams.delete("conversation");
    } else {
      url.search = "";
    }
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }, [initialView, inboxFilter, inboxSearch, inboxUrlInitialized, mode, selectedConversation?.id, step, view]);

  useEffect(() => {
    inboxSearchRef.current = inboxSearch;
    inboxFilterRef.current = inboxFilter;
    viewRef.current = view;
  }, [inboxFilter, inboxSearch, view]);

  useEffect(() => {
    if (!selectedConversation) return;
    threadAnchorRef.current?.scrollIntoView({ block: "end" });
  }, [selectedConversation, conversationMessages.length]);

  useEffect(() => {
    if (initialView === "landing") return;
    const controller = new AbortController();
    fetch("/api/me", { signal: controller.signal, credentials: "include" }).then(async (meResponse) => {
      if (meResponse.status === 401) {
        window.location.assign("/login");
        return null;
      }
      if (!meResponse.ok) throw new Error(await responseError(meResponse));
       const me = (await meResponse.json()) as { user: { isSuper: boolean }; access: { tier: "super" | "customer"; unlimited: boolean }; agent: { name: string; companyName: string; businessDescription: string; tone: string; instructions: string; qualificationQuestions: string[]; privacyUrl: string | null; status?: AgentStatus }; whatsapp: { status?: string } | null; workspace: { planCode?: string }; usage: { aiReplies: number; testReplies: number; usedReplies?: number; limits: { aiReplies: number | null } } };
      const [knowledgeResponse, catalogResponse] = await Promise.all([
        fetch("/api/agent/knowledge", { signal: controller.signal, credentials: "include" }),
        fetch("/api/catalog", { signal: controller.signal, credentials: "include" }),
      ]);
      if (!knowledgeResponse.ok) throw new Error(await responseError(knowledgeResponse));
      const knowledge = (await knowledgeResponse.json()) as { files: ApiKnowledgeFile[] };
      let catalog: { products: CatalogProduct[] } = { products: [] };
      if (catalogResponse.ok) catalog = (await catalogResponse.json()) as { products: CatalogProduct[] };
      else setCatalogError(await responseError(catalogResponse));
      return { me, knowledge, catalog };
    }).then((payload) => {
      if (!payload) return;
      const { agent } = payload.me;
      const { knowledge, catalog } = payload;
      setDraft({ name: agent.name, company: agent.companyName, objective: agent.businessDescription, tone: agent.tone, instructions: agent.instructions, privacyUrl: agent.privacyUrl ?? "" });
      setQualificationQuestions(agent.qualificationQuestions.length ? agent.qualificationQuestions.slice(0, 3) : ["", "", ""]);
       setSources(knowledge.files.map((file) => ({ id: file.id, fileId: file.fileId, name: file.name, status: file.status === "ready" ? "ready" : file.status === "failed" ? "error" : "indexing" })));
       setProducts(catalog.products ?? []);
       setWhatsappState(payload.me.whatsapp?.status === "connected" ? "connected" : "idle");
       setAgentStatus(payload.me.agent.status ?? "draft");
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
      if (!controller.signal.aborted) {
        setAccountLoaded(true);
        setCatalogLoading(false);
      }
    });
    return () => controller.abort();
  }, [initialView]);

  useEffect(() => {
    if (whatsappMethod !== "qr" || ["idle", "connected", "error"].includes(whatsappState)) return;
    let stopped = false;
    const poll = async () => {
      try {
        const response = await fetch("/api/whatsapp/connect/status", { credentials: "include", cache: "no-store" });
        if (!response.ok) throw new Error(await responseError(response));
        const status = (await response.json()) as {
          status?: string;
          connected?: boolean;
          qr?: string | null;
          pairingCode?: string | null;
          error?: string | null;
        };
        if (stopped) return;
        setWhatsappQr(status.qr ?? null);
        setPairingCode(status.pairingCode ?? null);
        if (status.connected || status.status === "connected") {
          const completed = await fetch("/api/whatsapp/connect/complete", { method: "POST", credentials: "include" });
          if (!completed.ok) throw new Error(await responseError(completed));
          setWhatsappState("connected");
          setWhatsappError("");
          toast.success("WhatsApp conectado com sucesso.");
        } else if (status.status === "reconnecting") {
          setWhatsappState("reconnecting");
          setWhatsappError(status.error ?? "Reconectando o WhatsApp…");
        } else if (status.status === "failed") {
          setWhatsappState("error");
          setWhatsappError(status.error ?? "Não foi possível conectar o WhatsApp.");
        } else {
          setWhatsappState(status.qr ? "qr" : "connecting");
        }
      } catch (error) {
        if (!stopped) {
          setWhatsappState("reconnecting");
          setWhatsappError(error instanceof Error ? error.message : "A conexão está sendo restabelecida.");
        }
      }
    };
    void poll();
    const interval = window.setInterval(() => void poll(), 2_000);
    return () => {
      stopped = true;
      window.clearInterval(interval);
    };
  }, [whatsappMethod, whatsappState]);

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
    if (!accountLoaded || (view !== "dashboard" && view !== "inbox")) return;
    const controller = new AbortController();
    const delay = view === "inbox" && inboxSearch.trim() ? 220 : 0;
    const timer = window.setTimeout(() => {
      if (view === "inbox") setInboxLoading(true);
      setInboxError("");
      const params = new URLSearchParams({ limit: view === "inbox" ? "40" : "100" });
      if (view === "inbox" && inboxFilter !== "all") params.set("mode", inboxFilter);
      if (view === "inbox" && inboxSearch.trim()) params.set("q", inboxSearch.trim());
      void fetch(`/api/conversations?${params.toString()}`, { signal: controller.signal, credentials: "include" })
      .then(async (response) => {
        if (!response.ok) throw new Error(await responseError(response));
        return response.json() as Promise<{ conversations?: Conversation[]; counts?: Partial<ConversationCounts>; nextCursor?: string | null }>;
      })
      .then((payload) => {
        const next = payload.conversations ?? [];
        setConversations(next);
        setInboxCounts({
          all: Number(payload.counts?.all ?? next.length),
          bot: Number(payload.counts?.bot ?? next.filter((item) => item.mode === "bot").length),
          human: Number(payload.counts?.human ?? next.filter((item) => item.mode === "human").length),
          closed: Number(payload.counts?.closed ?? next.filter((item) => item.mode === "closed").length),
        });
        setInboxNextCursor(payload.nextCursor ?? null);
        const wantedId = initialConversationRef.current;
        const wanted = wantedId ? next.find((item) => item.id === wantedId) : null;
        if (wanted) {
          initialConversationRef.current = null;
          void openConversationRef.current(wanted);
        }
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setInboxError(error instanceof Error ? error.message : "Não foi possível carregar as conversas.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setInboxLoading(false);
      });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [accountLoaded, inboxFilter, inboxSearch, inboxVersion, view]);

  useEffect(() => {
    if (initialView === "landing" || !accountLoaded) return;
    let stopped = false;
    let socket: WebSocket | null = null;
    let retryTimer = 0;
    let retryAttempt = 0;
    let syncing = false;
    const pending = new Set<LiveResource>();
    const resources: LiveResource[] = ["account", "connection", "conversations", "messages"];

    const refreshAccount = async () => {
      const response = await fetch("/api/me", { credentials: "include", cache: "no-store" });
      if (response.status === 401) {
        window.location.assign("/login");
        throw new Error("session_expired");
      }
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as {
        user: { isSuper: boolean };
        access: { tier: "super" | "customer"; unlimited: boolean };
        agent?: { status?: AgentStatus };
        whatsapp?: { status?: string } | null;
        workspace?: { planCode?: string };
        usage?: { aiReplies: number; testReplies: number; usedReplies?: number; limits: { aiReplies: number | null } };
      };
      setAgentStatus(payload.agent?.status ?? "draft");
      setWhatsappState(payload.whatsapp?.status === "connected" ? "connected" : "idle");
      setCurrentPlan(payload.workspace?.planCode ?? "trial");
      setIsSuper(payload.user.isSuper && payload.access.tier === "super" && payload.access.unlimited);
      if (payload.usage) {
        setAiUsage({
          used: Math.max(0, Math.trunc(payload.usage.usedReplies ?? payload.usage.aiReplies + payload.usage.testReplies)),
          limit: payload.usage.limits.aiReplies === null ? null : Math.max(1, Math.trunc(payload.usage.limits.aiReplies)),
        });
      }
    };

    const refreshConnection = async () => {
      const response = await fetch("/api/whatsapp/connect/status", { credentials: "include", cache: "no-store" });
      if (response.status === 401) {
        window.location.assign("/login");
        throw new Error("session_expired");
      }
      if (!response.ok) throw new Error(await responseError(response));
      const status = (await response.json()) as { status?: string; connected?: boolean; qr?: string | null; pairingCode?: string | null };
      setWhatsappQr(status.qr ?? null);
      setPairingCode(status.pairingCode ?? null);
      if (status.connected || status.status === "connected") setWhatsappState("connected");
      else if (status.status === "reconnecting") setWhatsappState("reconnecting");
      else if (status.qr) setWhatsappState("qr");
      else if (status.status === "failed" || status.status === "error") setWhatsappState("error");
      else setWhatsappState("idle");
    };

    const refreshConversations = async () => {
      const params = new URLSearchParams({ limit: "100" });
      if (viewRef.current === "inbox" && inboxFilterRef.current !== "all") params.set("mode", inboxFilterRef.current);
      if (viewRef.current === "inbox" && inboxSearchRef.current.trim()) params.set("q", inboxSearchRef.current.trim());
      const response = await fetch(`/api/conversations?${params.toString()}`, { credentials: "include", cache: "no-store" });
      if (response.status === 401) {
        window.location.assign("/login");
        throw new Error("session_expired");
      }
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { conversations?: Conversation[]; counts?: Partial<ConversationCounts>; nextCursor?: string | null };
      const next = payload.conversations ?? [];
      setConversations(next);
      setInboxCounts({
        all: Number(payload.counts?.all ?? next.length),
        bot: Number(payload.counts?.bot ?? next.filter((item) => item.mode === "bot").length),
        human: Number(payload.counts?.human ?? next.filter((item) => item.mode === "human").length),
        closed: Number(payload.counts?.closed ?? next.filter((item) => item.mode === "closed").length),
      });
      setInboxNextCursor(payload.nextCursor ?? null);
      setInboxError("");
      const selectedId = selectedConversationRef.current?.id;
      if (selectedId) {
        const current = next.find((conversation) => conversation.id === selectedId);
        if (current) setSelectedConversation(current);
      }
    };

    const refreshMessages = async () => {
      const selected = selectedConversationRef.current;
      if (!selected) return;
      const response = await fetch(`/api/conversations/${encodeURIComponent(selected.id)}/messages`, { credentials: "include", cache: "no-store" });
      if (response.status === 401) {
        window.location.assign("/login");
        throw new Error("session_expired");
      }
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { conversation?: Conversation; messages?: ConversationMessage[] };
      if (selectedConversationRef.current?.id !== selected.id) return;
      if (payload.conversation) setSelectedConversation((current) => current?.id === selected.id ? { ...current, ...payload.conversation } : current);
      setConversationMessages(payload.messages ?? []);
    };

    const sync = async (nextResources: LiveResource[]) => {
      nextResources.forEach((resource) => pending.add(resource));
      if (syncing) return;
      syncing = true;
      setLiveState("syncing");
      try {
        while (pending.size) {
          const current = new Set(pending);
          pending.clear();
          if (current.has("account")) await refreshAccount();
          if (current.has("connection")) await refreshConnection();
          if (current.has("conversations")) await refreshConversations();
          if (current.has("messages")) await refreshMessages();
        }
        if (!stopped) setLiveState("live");
      } catch (error) {
        if (!stopped && !(error instanceof Error && error.message === "session_expired")) setLiveState("offline");
      } finally {
        syncing = false;
      }
    };

    const scheduleReconnect = () => {
      if (stopped || retryTimer) return;
      const delay = Math.min(30_000, 1_000 * (2 ** Math.min(retryAttempt, 5))) + Math.round(Math.random() * 500);
      retryAttempt += 1;
      retryTimer = window.setTimeout(() => {
        retryTimer = 0;
        connect();
      }, delay);
    };

    const connect = () => {
      if (stopped || socket?.readyState === WebSocket.OPEN || socket?.readyState === WebSocket.CONNECTING) return;
      setLiveState("reconnecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${window.location.host}/api/realtime`);
      socket.addEventListener("open", () => {
        retryAttempt = 0;
        setLiveState("live");
        void sync(resources);
      });
      socket.addEventListener("message", (event) => {
        if (String(event.data) === "pong") return;
        try {
          const payload = JSON.parse(String(event.data)) as { type?: string; resources?: LiveResource[] };
          if (payload.type === "ready") return;
          if (payload.type !== "invalidate" || !Array.isArray(payload.resources)) return;
          const changed = payload.resources.filter((resource): resource is LiveResource => resources.includes(resource));
          if (changed.length) void sync(changed);
        } catch {
          return;
        }
      });
      socket.addEventListener("close", () => {
        socket = null;
        if (!stopped) {
          setLiveState("reconnecting");
          scheduleReconnect();
        }
      });
      socket.addEventListener("error", () => setLiveState("offline"));
    };

    const onOnline = () => {
      retryAttempt = 0;
      connect();
      void sync(resources);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        connect();
        void sync(resources);
      }
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    const watchdog = window.setInterval(() => void sync(resources), 15_000);
    const heartbeat = window.setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) socket.send("ping");
    }, 25_000);
    connect();
    void sync(resources);
    return () => {
      stopped = true;
      window.clearInterval(watchdog);
      window.clearInterval(heartbeat);
      window.clearTimeout(retryTimer);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
      socket?.close(1000, "page_closed");
    };
  }, [initialView, accountLoaded]);

  function openDashboard() {
    setView("dashboard");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function exitWizard() {
    if (initialView === "wizard") window.location.assign("/app");
    else openDashboard();
  }

  function updateDraft(field: keyof AgentDraft, value: string) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function updateQuestion(index: number, value: string) {
    setQualificationQuestions((current) => current.map((question, questionIndex) => questionIndex === index ? value : question));
  }

  function resetProductForm() {
    setEditingProductId(null);
    setProductForm(emptyProductForm);
    setProductPhoto(null);
    productCreateKeyRef.current = "";
    if (productPhotoRef.current) productPhotoRef.current.value = "";
  }

  function editProduct(product: CatalogProduct) {
    setEditingProductId(product.id);
    setProductForm({
      name: product.name,
      sku: product.sku ?? "",
      description: product.description ?? "",
      price: (product.priceCents / 100).toFixed(2),
      options: product.options.join("\n"),
      available: product.available,
    });
    setProductPhoto(null);
    setCatalogError("");
    if (productPhotoRef.current) productPhotoRef.current.value = "";
    window.requestAnimationFrame(() => catalogFormRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function selectProductPhoto(event: ChangeEvent<HTMLInputElement>) {
    const photo = event.target.files?.[0] ?? null;
    if (photo && (!["image/jpeg", "image/png"].includes(photo.type) || photo.size > 5 * 1024 * 1024)) {
      event.target.value = "";
      setProductPhoto(null);
      setCatalogError("Use uma imagem JPG ou PNG de até 5 MB.");
      return;
    }
    setProductPhoto(photo);
    setCatalogError("");
  }

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingProduct) return;
    const price = Number(productForm.price.replace(",", "."));
    if (!productForm.name.trim() || !Number.isFinite(price) || price < 0) {
      setCatalogError("Informe o nome e um preço válido.");
      return;
    }
    if (!editingProductId && !productPhoto) {
      setCatalogError("Adicione uma foto do produto.");
      return;
    }
    if (!editingProductId && products.length >= 100) {
      setCatalogError("Seu catálogo atingiu o limite de 100 produtos.");
      return;
    }

    setSavingProduct(true);
    setCatalogError("");
    try {
      const form = new FormData();
      form.append("name", productForm.name.trim());
      form.append("priceCents", String(Math.round(price * 100)));
      form.append("sku", productForm.sku.trim());
      form.append("description", productForm.description.trim());
      form.append("options", JSON.stringify(productForm.options.split("\n").map((option) => option.trim()).filter(Boolean)));
      form.append("available", String(productForm.available));
      if (productPhoto) form.append("photo", productPhoto);

      if (!editingProductId && !productCreateKeyRef.current) {
        productCreateKeyRef.current = crypto.randomUUID();
      }
      const response = await fetch(editingProductId ? `/api/catalog/${encodeURIComponent(editingProductId)}` : "/api/catalog", {
        method: editingProductId ? "PATCH" : "POST",
        credentials: "include",
        headers: editingProductId ? undefined : { "idempotency-key": productCreateKeyRef.current },
        body: form,
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { product: CatalogProduct };
      setProducts((current) => editingProductId
        ? current.map((product) => product.id === editingProductId ? payload.product : product)
        : [...current, payload.product]);
      resetProductForm();
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : "Não foi possível salvar o produto.");
    } finally {
      setSavingProduct(false);
    }
  }

  async function deleteProduct(product: CatalogProduct) {
    if (deletingProductId || !window.confirm(`Excluir ${product.name} do catálogo?`)) return;
    setDeletingProductId(product.id);
    setCatalogError("");
    try {
      const response = await fetch(`/api/catalog/${encodeURIComponent(product.id)}`, { method: "DELETE", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      setProducts((current) => current.filter((item) => item.id !== product.id));
      if (editingProductId === product.id) resetProductForm();
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : "Não foi possível excluir o produto.");
    } finally {
      setDeletingProductId("");
    }
  }

  async function connectWhatsapp(): Promise<"qr" | "embedded_signup" | null> {
    setWhatsappState("connecting");
    setWhatsappError("");
    try {
      const response = await fetch("/api/whatsapp/connect/start", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as {
        method?: "qr" | "embedded_signup";
        appId?: string;
        state?: string;
        loginOptions?: Record<string, unknown>;
        connected?: boolean;
        status?: string;
        qr?: string | null;
      };
      if (payload.method !== "qr" && payload.method !== "embedded_signup") {
        throw new Error("A conexão do WhatsApp não está disponível.");
      }
      setWhatsappMethod(payload.method);
      if (payload.connected || payload.status === "connected") {
        setWhatsappState("connected");
        return payload.method;
      }
      if (payload.method === "qr") {
        setWhatsappQr(payload.qr ?? null);
        setPairingCode(null);
        setWhatsappState(payload.qr ? "qr" : "connecting");
        return payload.method;
      }
      if (!payload.appId || !/^\d{5,30}$/.test(payload.appId) || !payload.state || payload.state.length > 4_096 || !record(payload.loginOptions)) {
        throw new Error("A conexão do WhatsApp ainda não está configurada.");
      }
      const sdk = await loadMetaSdk(payload.appId);
      const signup = await runEmbeddedSignup(sdk, payload.loginOptions);
      const completeResponse = await fetch("/api/whatsapp/connect/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ state: payload.state, code: signup.code, wabaId: signup.wabaId, phoneNumberId: signup.phoneNumberId }),
      });
      if (!completeResponse.ok) throw new Error(await responseError(completeResponse));
      const completed = (await completeResponse.json()) as { connected?: boolean };
      if (!completed.connected) throw new Error("O WhatsApp não confirmou a conexão.");
      setWhatsappState("connected");
      toast.success("WhatsApp conectado com sucesso.");
      return payload.method;
    } catch (error) {
      setWhatsappState("error");
      setWhatsappError(error instanceof Error ? error.message : "Não foi possível iniciar a conexão.");
      return null;
    }
  }

  async function requestWhatsappPairingCode() {
    setRequestingCode(true);
    setWhatsappError("");
    try {
      const phone = `55${pairPhone.replace(/\D/g, "")}`;
      const response = await fetch("/api/whatsapp/connect/pair", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ phone }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { pairingCode?: string };
      if (!payload.pairingCode) throw new Error("Não foi possível gerar o código.");
      setPairingCode(payload.pairingCode);
    } catch (error) {
      setWhatsappError(error instanceof Error ? error.message : "Não foi possível gerar o código de pareamento.");
    } finally {
      setRequestingCode(false);
    }
  }

  // Code mode: ensure a session is running, then request a pairing code.
  async function startAndPair() {
    setWhatsappError("");
    const local = pairPhone.replace(/\D/g, "");
    if (!/^(\d{10}|\d{11})$/.test(local)) {
      setWhatsappError("Informe um número brasileiro válido com DDD.");
      return;
    }
    const method = whatsappMethod !== "qr" || !["qr", "connecting", "reconnecting"].includes(whatsappState)
      ? await connectWhatsapp()
      : whatsappMethod;
    if (method !== "qr") return;
    await requestWhatsappPairingCode();
  }

  async function disconnectWhatsapp() {
    if (!window.confirm("Desconectar o WhatsApp pausa as respostas automáticas. Deseja continuar?")) return;
    setWhatsappState("connecting");
    setWhatsappError("");
    try {
      const response = await fetch("/api/whatsapp/connect/disconnect", { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      setWhatsappState("idle");
      setWhatsappMethod(null);
      setWhatsappQr(null);
      setPairingCode(null);
      toast.success("WhatsApp desconectado.");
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

  async function loadMoreConversations() {
    if (!inboxNextCursor || inboxLoadingMore) return;
    setInboxLoadingMore(true);
    try {
      const params = new URLSearchParams({ limit: "40", cursor: inboxNextCursor });
      if (inboxFilter !== "all") params.set("mode", inboxFilter);
      if (inboxSearch.trim()) params.set("q", inboxSearch.trim());
      const response = await fetch(`/api/conversations?${params.toString()}`, { credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = await response.json() as { conversations?: Conversation[]; nextCursor?: string | null };
      setConversations((current) => {
        const ids = new Set(current.map((item) => item.id));
        return [...current, ...(payload.conversations ?? []).filter((item) => !ids.has(item.id))];
      });
      setInboxNextCursor(payload.nextCursor ?? null);
    } catch (error) {
      setInboxError(error instanceof Error ? error.message : "Não foi possível carregar mais conversas.");
    } finally {
      setInboxLoadingMore(false);
    }
  }

  async function markConversationRead(id: string) {
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(id)}/read`, { method: "POST", credentials: "include" });
      if (!response.ok) return;
      const payload = await response.json() as { conversation?: { lastReadAt?: number | null } };
      const lastReadAt = payload.conversation?.lastReadAt ?? 0;
      setConversations((current) => current.map((item) => item.id === id ? { ...item, hasUnread: false, lastReadAt } : item));
      setSelectedConversation((current) => current?.id === id ? { ...current, hasUnread: false, lastReadAt } : current);
    } catch {
      // Reading is best effort; the conversation remains usable if the hint fails.
    }
  }

  async function openConversation(conversation: Conversation) {
    threadAbortRef.current?.abort();
    const requestId = ++threadRequestRef.current;
    const controller = new AbortController();
    threadAbortRef.current = controller;
    humanReplyKey.current = null;
    setView("inbox");
    setSelectedConversation(conversation);
    setConversationMessages([]);
    setHumanReply("");
    setThreadLoading(true);
    setThreadError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/messages`, { credentials: "include", signal: controller.signal });
      if (!response.ok) throw new Error(await responseError(response));
      const payload = (await response.json()) as { conversation?: Partial<Conversation>; messages?: ConversationMessage[] };
      if (requestId !== threadRequestRef.current) return;
      if (payload.conversation) setSelectedConversation({ ...conversation, ...payload.conversation, id: conversation.id });
      setConversationMessages(payload.messages ?? []);
      void markConversationRead(conversation.id);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (requestId === threadRequestRef.current) setThreadError(error instanceof Error ? error.message : "Não foi possível abrir a conversa.");
    } finally {
      if (requestId === threadRequestRef.current) setThreadLoading(false);
    }
  }

  useEffect(() => {
    openConversationRef.current = openConversation;
  });

  function closeConversationThread() {
    threadAbortRef.current?.abort();
    threadAbortRef.current = null;
    threadRequestRef.current += 1;
    setSelectedConversation(null);
    setConversationMessages([]);
    setThreadLoading(false);
    setThreadError("");
  }

  async function changeConversation(conversation: Conversation, action: "handoff" | "resume" | "close") {
    setConversationAction(conversation.id);
    setThreadError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/${action}`, { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error(await responseError(response));
      const mode = action === "resume" ? "bot" : action === "close" ? "closed" : "human";
      const handoffReason = mode === "human" ? "manual" : null;
      setConversations((current) => current.map((item) => item.id === conversation.id ? { ...item, mode, handoffReason } : item));
      setSelectedConversation((current) => current?.id === conversation.id ? { ...current, mode, handoffReason } : current);
      toast.success(action === "handoff" ? "Conversa assumida por você." : action === "resume" ? "Conversa devolvida à Umi." : "Conversa encerrada.");
    } catch (error) {
      setThreadError(error instanceof Error ? error.message : "Não foi possível alterar o atendimento.");
    } finally {
      setConversationAction("");
    }
  }

  async function submitReply() {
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
      setConversations((current) => current.map((conversation) => conversation.id === selectedConversation.id
        ? { ...conversation, lastMessage: text, lastMessageType: "text", lastMessageAt: payload.message.createdAt, updatedAt: payload.message.createdAt }
        : conversation));
      humanReplyKey.current = null;
      setHumanReply("");
      if (composerRef.current) composerRef.current.style.height = "auto";
    } catch (error) {
      setThreadError(error instanceof Error ? error.message : "Não foi possível enviar a mensagem.");
    } finally {
      setSendingReply(false);
    }
  }

  function sendHumanReply(event: FormEvent) {
    event.preventDefault();
    void submitReply();
  }

  function autoGrow(event: ChangeEvent<HTMLTextAreaElement>) {
    const el = event.target;
    humanReplyKey.current = null;
    setHumanReply(el.value);
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }

  function replyKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitReply();
    }
  }

  async function saveAgent(status: AgentStatus = agentStatus) {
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
      setAgentStatus(status);
      toast.success(status === "active" ? "Agente ativado e salvo." : "Rascunho salvo.");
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
      exitWizard();
      return;
    }
    try {
      await saveAgent();
      exitWizard();
    } catch {
      // saveAgent renders the actionable message.
    }
  }

  async function finishAgent() {
    try {
      await saveAgent(whatsappReady ? "active" : "draft");
      exitWizard();
    } catch {
      // saveAgent renders the actionable message.
    }
  }

  const appSidebar = (
    <aside className="sidebar">
      <div className="sidebar-brand-row">
        <button className="brand-button" type="button" onClick={() => window.location.assign("/")}>
          <Brand />
        </button>
        <span className="sidebar-overline">painel</span>
      </div>
      <nav className="side-nav" aria-label="Navegação do produto">
        <button className={`side-link ${view === "dashboard" ? "side-link-active" : ""}`} type="button" onClick={openDashboard}>
          <span aria-hidden="true">◒</span> Visão geral
        </button>
        <button className={`side-link ${view === "inbox" ? "side-link-active" : ""}`} type="button" onClick={() => setView("inbox")}>
          <span aria-hidden="true">◌</span> Conversas {conversationCounts.human ? <b>{conversationCounts.human}</b> : null}
        </button>
        <button className={`side-link ${view === "wizard" ? "side-link-active" : ""}`} type="button" onClick={() => window.location.assign("/app/agente")}>
          <span aria-hidden="true">✳</span> Meu agente
        </button>
        <button className={`side-link ${view === "settings" ? "side-link-active" : ""}`} type="button" onClick={() => setView("settings")}>
          <span aria-hidden="true">⊙</span> Ajustes
        </button>
        {isSuper ? <button className={`side-link ${view === "admin" ? "side-link-active" : ""}`} type="button" onClick={() => window.location.assign("/app/admin")}>
          <span aria-hidden="true">⌘</span> Admin
        </button> : null}
      </nav>
      <div className={`sidebar-pulse sidebar-pulse-${liveStateTone}`}>
        <span className="pulse-rail" aria-hidden="true"><i /></span>
        <span className="sidebar-pulse-copy">
          <span className="eyebrow">Canal ao vivo</span>
          <strong>{liveStateLabel}</strong>
          <small>{whatsappState === "connected" ? "WhatsApp recebendo mensagens" : "WhatsApp aguardando conexão"}</small>
        </span>
        <button className="text-button" type="button" onClick={() => { setStep(4); setView("wizard"); }}>Configurar →</button>
      </div>
      <div className="account-chip">
        <span className="avatar">{(draft.company || "U").slice(0, 1).toUpperCase()}</span>
        <span><strong>{isSuper ? "Conta super" : "Sua conta"}</strong><small>{draft.company || "Seu negócio"}</small></span>
        <button className="logout-button" type="button" disabled={loggingOut} onClick={() => void signOut()}>{loggingOut ? "Saindo…" : "Sair"}</button>
      </div>
    </aside>
  );

  const bottomNav = (
    <nav className="bottom-nav" aria-label="Navegação mobile">
      <button className={view === "dashboard" ? "active" : ""} type="button" onClick={openDashboard}><span aria-hidden="true">◒</span>Início</button>
      <button className={view === "inbox" ? "active" : ""} type="button" onClick={() => setView("inbox")}><span aria-hidden="true">◌</span>Conversas</button>
      <button className={view === "wizard" ? "active" : ""} type="button" onClick={() => window.location.assign("/app/agente")}><span aria-hidden="true">✳</span>Agente</button>
      <button className={view === "settings" || view === "admin" ? "active" : ""} type="button" onClick={() => setView("settings")}><span aria-hidden="true">⊙</span>Ajustes</button>
    </nav>
  );

  if (view === "dashboard" || view === "inbox" || view === "settings" || view === "admin") {
    return (
      <main className="app-shell">
        <Toaster />
        {appSidebar}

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
                  <article><span>Mensagens WhatsApp</span><strong>{adminOverview.totals.metaMessages.toLocaleString("pt-BR")}</strong></article>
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
                        <td data-label="Uso mensal"><span><strong>{workspace.responses.toLocaleString("pt-BR")} respostas</strong><small>{workspace.metaMessages.toLocaleString("pt-BR")} mensagens WhatsApp</small></span></td>
                        <td data-label="Custo"><span>{costLabel(workspace.costMicrosUsd)}</span></td>
                      </tr>)}</tbody>
                    </table>
                  </div> : <div className="empty-state"><span aria-hidden="true">◇</span><h2>Nenhum workspace ainda</h2><p>Os novos cadastros aparecerão aqui.</p></div>}
                </section>
              </> : adminLoading ? <p className="admin-loading" role="status">Carregando indicadores…</p> : null}
            </>
           ) : view === "inbox" ? (
              <>
               <header className="dashboard-header inbox-page-header inbox-redesign-header">
                 <div>
                   <div className="header-kicker"><span className="eyebrow">Central de conversas</span><span className={`live-state live-state-${liveStateTone}`}><i />{liveStateLabel}</span></div>
                   <h1>Assuma só o que precisa de você.</h1>
                   <p>{conversationCounts.human ? `${conversationCounts.human} conversa${conversationCounts.human === 1 ? " pede" : "s pedem"} sua atenção. A ${draft.name || "Umi"} segue cuidando das outras.` : `A ${draft.name || "Umi"} está cuidando das conversas em tempo real.`}</p>
                 </div>
                 <div className="header-actions">
                   <span className="header-readout"><strong>{conversationCounts.all.toLocaleString("pt-BR")}</strong><small>{inboxSearch.trim() ? "encontradas" : "conversas"}</small></span>
                   {liveState !== "live" || inboxError ? <button className="button button-secondary" type="button" onClick={() => setInboxVersion((version) => version + 1)}>{inboxError ? "Tentar novamente" : "Atualizar fila"}</button> : null}
                 </div>
               </header>
               <section className={`inbox-shell inbox-redesign${selectedConversation ? " is-open" : ""}`} aria-label="Central de conversas">
                  <div className="inbox-list-pane" aria-label="Lista de conversas">
                    <div className="inbox-list-toolbar">
                      <div className="inbox-list-heading"><div><span className="operator-label">fila atual</span><h2>Conversas</h2></div><span className="inbox-queue-note">{conversationCounts.human ? `${conversationCounts.human} com você` : "tudo em dia"}</span></div>
                      <div className="inbox-search">
                       <span aria-hidden="true">⌕</span>
                       <input type="search" value={inboxSearch} onChange={(event) => setInboxSearch(event.target.value)} placeholder="Buscar nome ou número" aria-label="Buscar nome ou número" />
                     </div>
                     <div className="inbox-filters" role="group" aria-label="Filtrar conversas">
                       {([["all", "Todas"], ["human", "Com você"], ["bot", "Com a Umi"], ["closed", "Encerradas"]] as const).map(([key, label]) => (
                         <button key={key} type="button" aria-pressed={inboxFilter === key} className={`inbox-filter${inboxFilter === key ? " is-active" : ""}`} onClick={() => setInboxFilter(key)}>
                           <span>{label}</span><span className="inbox-filter-count">{conversationCounts[key]}</span>
                         </button>
                       ))}
                     </div>
                   </div>
                   <div className="inbox-list" aria-live="polite">
                     {inboxLoading ? (
                       <ul className="inbox-skeleton" aria-hidden="true">
                         {Array.from({ length: 7 }).map((_, index) => (
                           <li key={index}><span className="inbox-skeleton-avatar" /><span className="inbox-skeleton-lines"><i /><b /><em /></span></li>
                         ))}
                       </ul>
                     ) : inboxError && !conversations.length ? (
                       <div className="inbox-list-empty inbox-error-state"><span aria-hidden="true">!</span><h2>Fila indisponível</h2><p>{inboxError}</p><button className="button button-secondary" type="button" onClick={() => setInboxVersion((version) => version + 1)}>Tentar novamente</button></div>
                     ) : !conversations.length ? (
                       <div className="inbox-list-empty">
                         <span aria-hidden="true">◌</span>
                         <h2>{inboxSearch.trim() || inboxFilter !== "all" ? "Nenhuma conversa encontrada" : "Nenhuma conversa ainda"}</h2>
                         <p>{inboxSearch.trim() || inboxFilter !== "all" ? "Tente outro nome, número ou filtro." : "As conversas aparecem aqui depois que o WhatsApp estiver conectado."}</p>
                         {!inboxSearch.trim() && inboxFilter === "all" ? <button className="button button-primary" type="button" onClick={() => { setStep(4); setView("wizard"); }}>Conectar WhatsApp</button> : null}
                       </div>
                     ) : (
                       <>
                         <ul className="conversation-list">
                           {filteredConversations.map((conversation) => {
                             const status = conversationStatus(conversation.mode, conversation.optedOutAt);
                             const active = selectedConversation?.id === conversation.id;
                             return (
                               <li key={conversation.id}>
                                 <button type="button" aria-current={active ? "true" : undefined} className={`conversation-row inbox-conversation-row${active ? " is-active" : ""}${conversation.hasUnread ? " is-unread" : ""}`} onClick={() => void openConversation(conversation)}>
                                   <span className={`conversation-rail conversation-rail-${status.tone}`} aria-hidden="true" />
                                   <span className="conversation-avatar">{conversationInitials(conversation)}</span>
                                   <span className="conversation-main">
                                     <span className="conversation-top">
                                       <strong>{conversationLabel(conversation)}</strong>
                                       <span className="conversation-time">{relativeTime(conversation.lastMessageAt ?? conversation.updatedAt)}</span>
                                     </span>
                                     <span className="conversation-preview">{conversation.lastMessage || (conversation.lastMessageType === "image" ? "Imagem enviada" : conversation.lastMessageType === "audio" ? "Áudio enviado" : "Sem conteúdo disponível")}</span>
                                     <span className="conversation-meta-line"><span className={`conversation-owner conversation-owner-${status.tone}`}><i />{status.label}</span>{conversation.mode === "human" && conversation.handoffReason ? <span className="conversation-reason">{handoffLabel(conversation.handoffReason)}</span> : null}</span>
                                   </span>
                                   {conversation.hasUnread ? <span className="conversation-unread" aria-label="Não lida" /> : null}
                                 </button>
                               </li>
                             );
                           })}
                         </ul>
                         {inboxNextCursor ? <button className="inbox-load-more" type="button" disabled={inboxLoadingMore} onClick={() => void loadMoreConversations()}>{inboxLoadingMore ? "Carregando…" : "Carregar mais conversas"}</button> : null}
                       </>
                     )}
                   </div>
                 </div>

                 <div className="inbox-thread-pane" aria-label="Conversa selecionada" tabIndex={-1}>
                   {threadError && selectedConversation ? <p className="inline-error thread-pane-error" role="alert">{threadError}</p> : null}
                   {!selectedConversation ? (
                     <div className="thread-placeholder inbox-thread-placeholder"><span aria-hidden="true">↗</span><strong>Abra uma conversa</strong><p>O contexto, a janela de resposta e a próxima ação aparecem aqui.</p></div>
                   ) : (
                     <div className="conversation-thread inbox-conversation-thread">
                       <header className="thread-header inbox-thread-header">
                         <button type="button" className="thread-back" aria-label="Voltar para conversas" onClick={closeConversationThread}>←</button>
                         <span className={`conversation-avatar conversation-avatar-lg conversation-avatar-${conversationStatus(selectedConversation.mode, selectedConversation.optedOutAt).tone}`}>{conversationInitials(selectedConversation)}</span>
                         <span className="thread-identity">
                           <strong>{conversationLabel(selectedConversation)}</strong>
                           <span className="thread-sub"><span className={`thread-owner-mark thread-owner-mark-${conversationStatus(selectedConversation.mode, selectedConversation.optedOutAt).tone}`} /><span>{conversationStatus(selectedConversation.mode, selectedConversation.optedOutAt).label}</span>{selectedConversation.contactId ? <span className="thread-contact-number">{conversationLabel({ ...selectedConversation, contactName: null })}</span> : null}</span>
                         </span>
                         <span className="thread-actions">
                           <span className="thread-live-mark"><i />{liveStateLabel}</span>
                           {selectedConversation.optedOutAt ? null : selectedConversation.mode === "human"
                             ? <button className="button button-secondary" type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "resume")}>{conversationAction === selectedConversation.id ? "Salvando…" : "Devolver à Umi"}</button>
                             : <button className="button button-primary" type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "handoff")}>{conversationAction === selectedConversation.id ? "Salvando…" : "Assumir conversa"}</button>}
                           {selectedConversation.mode !== "closed" ? <button className="button button-secondary" type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "close")}>Encerrar</button> : null}
                         </span>
                       </header>
                       <div className={`thread-ownership-bar thread-ownership-${conversationStatus(selectedConversation.mode, selectedConversation.optedOutAt).tone}`}><span className="thread-ownership-line" aria-hidden="true" /><span><strong>{selectedConversation.mode === "human" ? "Você está no comando" : selectedConversation.mode === "closed" ? "Conversa encerrada" : "A Umi está no comando"}</strong><small>{selectedConversation.mode === "human" ? handoffLabel(selectedConversation.handoffReason) : selectedConversation.mode === "closed" ? "Uma nova mensagem pode reabrir o atendimento automático." : "Assuma quando a conversa precisar de contexto humano."}</small></span></div>
                       <div className={`thread-context-bar${selectedConversation.windowExpiresAt && selectedConversation.windowExpiresAt < clockNow ? " is-closed" : ""}`}>
                         <span><b>{qualificationLabel(selectedConversation.qualificationStage)}</b>{selectedConversation.summary ? ` · ${selectedConversation.summary}` : ""}</span>
                         <span>{selectedConversation.windowExpiresAt && selectedConversation.windowExpiresAt > clockNow ? `Respostas abertas até ${clockTime(selectedConversation.windowExpiresAt)}` : "Janela de 24h encerrada"}</span>
                       </div>
                       <div className="thread-messages" role="log" aria-live="polite" aria-label={`Mensagens de ${conversationLabel(selectedConversation)}`}>
                         {threadLoading ? (
                           <div className="thread-loading-card"><span /><span /><span /></div>
                         ) : conversationMessages.length ? (
                           conversationMessages.map((message, index) => {
                             const time = message.providerTimestamp ?? message.createdAt;
                             const prev = conversationMessages[index - 1];
                             const outbound = message.direction === "outbound";
                             const humanSender = outbound && message.id.startsWith("human:");
                             const sender = outbound ? humanSender ? "Você" : draft.name || "Umi" : conversationLabel(selectedConversation);
                             const showSeparator = !prev || !isSameDay(prev.providerTimestamp ?? prev.createdAt, time);
                             const deliveryLabel = message.status === "failed" ? "Falha no envio" : message.status === "send_unknown" ? "Envio não confirmado" : message.status === "read" ? "Lida" : message.status === "delivered" ? "Entregue" : message.status === "pending" ? "Enviando" : "Enviada";
                             return (
                               <Fragment key={message.id}>
                                 {showSeparator ? <div className="thread-day">{daySeparator(time)}</div> : null}
                                 <div className={`thread-message${outbound ? " thread-message-out" : " thread-message-in"}${humanSender ? " thread-message-human" : ""}`}>
                                   <span className="thread-sender"><i aria-hidden="true" />{sender}</span>
                                   {message.type === "image" ? (
                                     <div className="thread-media">
                                       {message.mediaUrl ? <Image unoptimized src={message.mediaUrl} width={480} height={480} alt="Imagem enviada na conversa" /> : <span className="thread-media-fallback">Imagem indisponível</span>}
                                       {message.body ? <p>{message.body}</p> : null}
                                     </div>
                                   ) : message.type === "audio" ? (
                                     <div className="thread-media">
                                       {message.mediaUrl ? <audio controls preload="metadata" src={message.mediaUrl} aria-label="Mensagem de áudio">Seu navegador não consegue reproduzir este áudio.</audio> : <span className="thread-media-fallback">Áudio indisponível</span>}
                                       {message.body ? <p>{message.body}</p> : null}
                                     </div>
                                   ) : <p>{message.body || "Conteúdo expirado"}</p>}
                                   <span className="thread-meta">{clockTime(time)}{outbound ? <i className="thread-delivery" data-status={message.status} title={deliveryLabel} aria-label={deliveryLabel}>{message.status === "failed" ? "!" : message.status === "send_unknown" ? "?" : message.status === "read" || message.status === "delivered" ? "✓✓" : "✓"}</i> : null}</span>
                                 </div>
                               </Fragment>
                             );
                           })
                         ) : <p className="thread-loading">Nenhuma mensagem disponível.</p>}
                         <div ref={threadAnchorRef} />
                       </div>
                       {selectedConversation.mode === "human" && !selectedConversation.optedOutAt && selectedConversation.canReply === true ? (
                         <form className="human-reply inbox-composer" onSubmit={sendHumanReply}>
                           <span className="composer-label"><i aria-hidden="true" />Respondendo como pessoa</span>
                           <div className="composer-row"><textarea id="human-message" ref={composerRef} value={humanReply} rows={1} maxLength={4096} onChange={autoGrow} onKeyDown={replyKeyDown} placeholder={`Mensagem para ${conversationLabel(selectedConversation)}`} aria-label={`Responder para ${conversationLabel(selectedConversation)}`} /><button type="submit" className="button button-primary" disabled={!humanReply.trim() || sendingReply}>{sendingReply ? "Enviando…" : "Enviar"}</button></div>
                           <small>Enter envia · Shift + Enter cria uma linha</small>
                         </form>
                       ) : (
                         <div className={`thread-mode-bar inbox-mode-bar${selectedConversation.optedOutAt ? " thread-mode-bar-locked" : ""}`}>
                           {selectedConversation.optedOutAt ? (
                             <><span className="thread-mode-icon" aria-hidden="true">⊘</span><p>Novas mensagens estão bloqueadas porque o contato pediu opt-out.</p></>
                           ) : selectedConversation.mode === "human" ? (
                             <><span className="thread-mode-icon" aria-hidden="true">!</span><p>{selectedConversation.lastInboundAt ? "A janela de resposta de 24 horas encerrou. Aguarde uma nova mensagem do contato." : "Ainda não há uma mensagem recebida que permita responder."}</p></>
                           ) : selectedConversation.mode === "closed" ? (
                             <><span className="thread-mode-icon" aria-hidden="true">✓</span><p>Reabra assumindo o atendimento para responder.</p><button className="button button-secondary" type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "handoff")}>Assumir conversa</button></>
                           ) : (
                             <><span className="thread-mode-icon" aria-hidden="true">◎</span><p>A Umi está cuidando desta conversa.</p><button className="button button-primary" type="button" disabled={conversationAction === selectedConversation.id} onClick={() => void changeConversation(selectedConversation, "handoff")}>{conversationAction === selectedConversation.id ? "Salvando…" : "Assumir conversa"}</button></>
                           )}
                         </div>
                       )}
                     </div>
                   )}
                 </div>
               </section>
             </>
          ) : view === "settings" ? (
            <>
              <header className="dashboard-header">
                <div><span className="eyebrow">Ajustes</span><h1>{isSuper ? "Conexão e acesso" : "Conexão e plano"}</h1><p>{isSuper ? "Gerencie as integrações e acesse a visão operacional da Umi." : "Conecte seu WhatsApp e escolha a franquia adequada ao atendimento."}</p></div><button className="button button-secondary" type="button" disabled={loggingOut} onClick={() => void signOut()}>{loggingOut ? "Saindo…" : "Sair da conta"}</button>
              </header>
              {logoutError ? <p className="inline-error" role="alert">{logoutError}</p> : null}
              <div className="settings-grid">
                <section className="settings-card">
                  <span className="eyebrow">WhatsApp</span><h2>{whatsappReady ? "Número conectado" : "Conexão pendente"}</h2><p>{whatsappReady ? "Acompanhe novas mensagens pela inbox." : "Conecte o número usado no atendimento da sua empresa."}</p><button className="button button-primary" type="button" onClick={() => { setStep(4); setView("wizard"); }}>{whatsappReady ? "Ver configuração" : "Conectar WhatsApp"}</button>{whatsappReady ? <button className="button button-secondary" type="button" onClick={() => void disconnectWhatsapp()}>Desconectar</button> : null}{whatsappError ? <p className="inline-error" role="alert">{whatsappError}</p> : null}
                </section>
                {isSuper ? <section className="settings-card super-access-card">
                  <span className="eyebrow">Acesso super</span><h2>Features liberadas</h2><p>Sem franquia comercial de respostas ou conhecimento. Limites técnicos, segurança e custos reais continuam sendo registrados.</p>
                  <button className="button button-primary" type="button" onClick={() => window.location.assign("/app/admin")}>Abrir área administrativa</button>
                </section> : <section className="settings-card">
                  <span className="eyebrow">Assinatura Umi</span><h2>Escolha seu plano</h2><p>Plano atual: <strong>{currentPlan === "trial" ? "Teste grátis" : currentPlan === "essential" ? "Essencial" : currentPlan === "pro" ? "Pro" : "Escala"}</strong>. O checkout é hospedado pelo Asaas; a Umi não recebe dados do seu cartão.</p>
                  <div className="billing-period" aria-label="Período de cobrança"><button className={billingPeriod === "monthly" ? "active" : ""} type="button" onClick={() => setBillingPeriod("monthly")}>Mensal</button><button className={billingPeriod === "annual" ? "active" : ""} type="button" onClick={() => setBillingPeriod("annual")}>Anual · 2 meses grátis</button></div>
                  <div className="billing-options">
                    {([['essential', 'Essencial', 'R$ 196,68', 'R$ 1.966,80', '600 respostas'], ['pro', 'Pro', 'R$ 394,68', 'R$ 3.946,80', '1.500 respostas'], ['scale', 'Escala', 'R$ 790,68', 'R$ 7.906,80', '3.000 respostas']] as const).map(([code, name, monthly, annual, quota]) => <button type="button" key={code} disabled={Boolean(checkoutLoading)} onClick={() => void startCheckout(code)}><span><strong>{name}</strong><small>{quota}/mês</small></span><em>{checkoutLoading === code ? "Abrindo…" : billingPeriod === "annual" ? `${annual}/ano` : `${monthly}/mês`}</em></button>)}
                  </div>
                  {checkoutError ? <p className="inline-error" role="alert">{checkoutError}</p> : null}
                  {billingMessage ? <p className="success-message" role="status">{billingMessage}</p> : null}
                  <small className="settings-disclaimer">{billingPeriod === "annual" ? "Plano anual antecipado por Pix ou cartão. " : "Plano mensal por cartão. "}A confirmação ocorre somente após o webhook do Asaas.</small>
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
           ) : !accountLoaded ? (
             <section className="dashboard-skeleton" aria-label="Carregando painel" role="status">
              <Skeleton style={{ height: 32, width: 220 }} />
              <Skeleton style={{ height: 18, width: 280 }} />
              <div className="dashboard-grid">
                <Skeleton style={{ height: 240 }} />
                <Skeleton style={{ height: 240 }} />
                <Skeleton style={{ height: 240 }} />
              </div>
             </section>
           ) : (
             <>
          <header className="dashboard-header operator-page-header">
            <div>
              <div className="header-kicker"><span className="eyebrow">Sala de controle</span><span className={`live-state live-state-${liveStateTone}`}><i />{liveStateLabel}</span></div>
              <h1>{whatsappReady ? "O que precisa de atenção?" : "Seu painel começa aqui."}</h1>
              <p>{whatsappReady
                ? conversationCounts.human
                  ? `${conversationCounts.human} conversa${conversationCounts.human === 1 ? " espera" : "s esperam"} uma pessoa agora.`
                  : `A ${draft.name || "Umi"} está cuidando do próximo cliente.`
                : identityReady ? `${draft.name || "Seu agente"} está pronto para os próximos passos.` : "Seu primeiro agente está quase pronto."}</p>
            </div>
            <div className="header-actions">
              <span className="header-clock"><strong>{clockNow ? new Date(clockNow).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "--:--"}</strong><small>horário local</small></span>
              <button className="button button-primary" type="button" onClick={() => { setStep(nextStep); setView("wizard"); }}>
                {whatsappReady ? "Ajustar agente" : nextAction} <span aria-hidden="true">→</span>
              </button>
            </div>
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

          {whatsappReady ? (
            <>
              <section className="operator-hero" aria-labelledby="operator-hero-title">
                <div className="operator-hero-copy">
                  <span className="operator-label">agora</span>
                  <h2 id="operator-hero-title">{conversationCounts.human ? "Tem conversa esperando por você." : "Nenhuma conversa parada."}</h2>
                  <p>{conversationCounts.human ? "Assuma o fio certo e a Umi pausa o atendimento automático até você devolver a conversa." : "O canal está respirando normalmente. A Umi responde, qualifica e chama você quando precisa."}</p>
                  <button className="button button-signal" type="button" onClick={() => setView("inbox")}>{conversationCounts.human ? "Abrir fila humana" : "Ver conversas"} <span aria-hidden="true">↗</span></button>
                </div>
                <div className="operator-wave" aria-label={`Canal ${liveStateLabel.toLowerCase()}`}>
                  <div className="operator-wave-top"><span>canal whatsapp</span><strong>{liveStateLabel}</strong></div>
                  <div className="operator-wave-track" aria-hidden="true">{Array.from({ length: 18 }).map((_, index) => <i key={index} style={{ height: `${22 + ((index * 17) % 54)}%` }} />)}</div>
                  <div className="operator-wave-bottom"><span>entrada</span><span className="operator-wave-dot" /><span>resposta automática</span><span className="operator-wave-time">{relativeTime(clockNow)}</span></div>
                </div>
              </section>

              <section className="operator-stats" aria-label="Resumo operacional">
                <article className="operator-stat operator-stat-alert"><span className="operator-stat-mark">!</span><span><small>precisam de você</small><strong>{conversationCounts.human}</strong></span><em>{conversationCounts.human ? "fila humana" : "tudo em dia"}</em></article>
                <article className="operator-stat"><span className="operator-stat-mark">↗</span><span><small>com a Umi</small><strong>{conversationCounts.bot}</strong></span><em>atendimento ativo</em></article>
                <article className="operator-stat"><span className="operator-stat-mark">○</span><span><small>encerradas</small><strong>{conversationCounts.closed}</strong></span><em>histórico recente</em></article>
              </section>

              <section className="operator-grid">
                <article className="operator-queue-card">
                  <div className="operator-card-heading"><div><span className="operator-label">fila humana</span><h2>Conversas que pedem contexto</h2></div><button className="text-button" type="button" onClick={() => setView("inbox")}>Abrir todas →</button></div>
                  {conversations.filter((conversation) => conversation.mode === "human").length ? <div className="operator-queue-list">
                    {conversations.filter((conversation) => conversation.mode === "human").slice(0, 4).map((conversation) => <button type="button" className="operator-queue-row" key={conversation.id} onClick={() => { setView("inbox"); void openConversation(conversation); }}>
                      <span className="conversation-avatar">{(conversation.contactName || "Contato").slice(0, 2).toUpperCase()}</span><span><strong>{conversation.contactName || "Contato do WhatsApp"}</strong><small>{conversation.lastMessage || "Mensagem sem texto"}</small></span><time>{relativeTime(conversation.lastMessageAt ?? conversation.updatedAt)}</time><span aria-hidden="true">→</span>
                    </button>)}
                  </div> : <div className="operator-empty"><span>✓</span><strong>Você está em dia.</strong><p>Quando alguém pedir uma pessoa, a conversa aparece aqui.</p></div>}
                </article>
                <article className="operator-signal-card">
                  <div className="operator-card-heading"><div><span className="operator-label">sinal do canal</span><h2>Umi está {liveState === "live" ? "online" : "voltando"}</h2></div><span className={`signal-orb signal-orb-${liveStateTone}`}><i /></span></div>
                  <p className="operator-signal-copy">Atualizações de conversas, recibos e conexão chegam sem você precisar recarregar a tela.</p>
                  <div className="signal-meter"><span style={{ width: liveState === "live" ? "100%" : liveState === "syncing" ? "62%" : "28%" }} /></div>
                  <dl className="signal-readout"><div><dt>agente</dt><dd>{agentStatus === "active" ? "Ativo" : agentStatus === "paused" ? "Pausado" : "Rascunho"}</dd></div><div><dt>plano</dt><dd>{planNames[currentPlan] ?? currentPlan}</dd></div><div><dt>última leitura</dt><dd>{liveState === "live" ? "agora" : "tentando"}</dd></div></dl>
                </article>
              </section>

              <section className="operator-lower-grid">
                <article className="operator-agent-card">
                  <div className="operator-card-heading"><div><span className="operator-label">configuração</span><h2>{draft.name || "Seu agente"}</h2></div><button className="text-button" type="button" onClick={() => { setStep(0); setView("wizard"); }}>Editar agente →</button></div>
                  <p>{draft.objective || "Defina o objetivo do seu agente para começar."}</p>
                  <div className="operator-readiness"><span><strong>{readiness}%</strong> pronto</span><div className="readiness-track"><span style={{ width: `${readiness}%` }} /></div></div>
                  <div className="operator-agent-facts"><span><small>conhecimento</small><strong>{sources.length} fontes · {products.length} produtos</strong></span><span><small>tom</small><strong>{draft.tone}</strong></span></div>
                </article>
                <article className={`operator-usage-card usage-card-${aiUsageState}`} aria-live="polite">
                  <div className="operator-card-heading"><div><span className="operator-label">franquia mensal</span><h2>{aiUsage ? isSuper ? `${aiUsage.used.toLocaleString("pt-BR")} respostas` : `${aiUsage.used.toLocaleString("pt-BR")} de ${(aiUsage.limit ?? 0).toLocaleString("pt-BR")}` : "…"}</h2></div><span className="usage-stamp">{isSuper ? "sem franquia" : currentPlan}</span></div>
                  {aiUsage ? <><div className="usage-track" role="progressbar" aria-label="Respostas de IA usadas no mês" aria-valuemin={0} aria-valuemax={aiUsage.limit ?? 0} aria-valuenow={Math.min(aiUsage.used, aiUsage.limit ?? 0)}><span style={{ width: `${Math.min(aiUsageRatio * 100, 100)}%` }} /></div><p>{aiUsageState === "paused" ? "A franquia foi atingida; novas conversas seguem para uma pessoa." : aiUsageState === "warning" ? "Você está perto do limite deste ciclo." : "Respostas automáticas contabilizadas neste ciclo."}</p></> : <p>Consultando a franquia vigente do seu plano.</p>}
                </article>
              </section>
            </>
          ) : (
            <>
              <section className="dashboard-grid">
                <article className="agent-overview">
                  <div className="card-heading"><div><span className="eyebrow">Seu agente</span><h2>{draft.name || "Seu agente"}</h2></div><span className="status-pill"><StatusDot tone={agentStatus === "active" ? "green" : "coral"} /> {agentStatus === "active" ? "Ativo" : identityReady ? "Configuração salva" : "Em configuração"}</span></div>
                  <p className="agent-purpose">{draft.objective}</p>
                  <div className="agent-facts"><div><span>Tom de voz</span><strong>{draft.tone}</strong></div><div><span>Conhecimento</span><strong>{sources.length} fontes · {products.length} produtos</strong></div><div><span>Qualificação</span><strong>{qualificationQuestions.filter(Boolean).length} perguntas</strong></div></div>
                  <div className="agent-actions"><button className="button button-primary" type="button" onClick={() => { setStep(3); setView("wizard"); }}>Conversar com {draft.name || "seu agente"}</button><button className="button button-secondary" type="button" onClick={() => { setStep(0); setView("wizard"); }}>Editar agente</button><button className="button button-secondary" type="button" onClick={() => { setStep(1); setView("wizard"); }}>Gerenciar catálogo</button></div>
                </article>
                <article className="readiness-card"><span className="eyebrow">Prontidão</span><div className="readiness-score"><strong>{readiness}</strong><span>%</span></div><div className="readiness-track"><span style={{ width: `${readiness}%` }} /></div><ul><li className={identityReady ? "" : "muted-item"}><span className="check">{identityReady ? "✓" : "○"}</span> Negócio definido</li><li className={knowledgeReady ? "" : "muted-item"}><span className="check">{knowledgeReady ? "✓" : "○"}</span> Base ou catálogo conectado</li><li className={behaviorReady ? "" : "muted-item"}><span className="check">{behaviorReady ? "✓" : "○"}</span> Qualificação configurada</li><li className={testReady ? "" : "muted-item"}><span className="check">{testReady ? "✓" : "○"}</span> Teste concluído</li><li className={whatsappReady ? "" : "muted-item"}><span className="check">{whatsappReady ? "✓" : "○"}</span> WhatsApp conectado</li></ul></article>
                <article className={`usage-card usage-card-${aiUsageState}`} aria-live="polite"><div className="usage-card-heading"><div><span className="eyebrow">{isSuper ? "Uso mensal" : "Franquia mensal"}</span><h2>{aiUsage ? isSuper ? `${aiUsage.used.toLocaleString("pt-BR")} respostas este mês` : `${aiUsage.used.toLocaleString("pt-BR")} de ${(aiUsage.limit ?? 0).toLocaleString("pt-BR")} respostas` : "Carregando uso…"}</h2></div>{isSuper ? <strong>Sem franquia</strong> : aiUsageState === "warning" ? <strong>{Math.floor(aiUsageRatio * 100)}% da franquia</strong> : aiUsageState === "paused" ? <strong>Agente pausado</strong> : null}</div>{aiUsage ? isSuper ? <p>O acesso comercial é ilimitado; tokens e custos continuam contabilizados.</p> : <><div className="usage-track" role="progressbar" aria-label="Respostas de IA usadas no mês" aria-valuemin={0} aria-valuemax={aiUsage.limit ?? 0} aria-valuenow={Math.min(aiUsage.used, aiUsage.limit ?? 0)}><span style={{ width: `${Math.min(aiUsageRatio * 100, 100)}%` }} /></div><p>{aiUsageState === "paused" ? "A franquia foi atingida. As conversas seguem para atendimento humano." : aiUsageState === "warning" ? "Você chegou a 80% da franquia." : "A contagem reinicia no próximo ciclo."}</p></> : <p>Consultando a franquia vigente do seu plano.</p>}</article>
              </section>
              <section className="activity-section"><div className="section-heading-row"><div><span className="eyebrow">Próximo passo</span><h2>Deixe a sala pronta para receber</h2></div><button className="text-button" type="button" onClick={() => { setStep(nextStep); setView("wizard"); }}>Continuar →</button></div><div className="activity-list"><div><span className="activity-icon">⌕</span><span><strong>Busca na base</strong><small>Responde usando somente fontes aprovadas</small></span><em>{sources.length ? "Configurado" : "Pendente"}</em></div><div><span className="activity-icon">▧</span><span><strong>Catálogo com foto</strong><small>{products.length ? `${products.length} produtos com preço e disponibilidade` : "Mostre produtos reais pelo WhatsApp"}</small></span><em>{products.length ? "Configurado" : "Pendente"}</em></div><div><span className="activity-icon">?</span><span><strong>Qualificação natural</strong><small>Coleta até três informações antes do handoff</small></span><em>{behaviorReady ? "Configurado" : "Pendente"}</em></div><div><span className="activity-icon">↗</span><span><strong>Transferência humana</strong><small>Reconhece limites e chama sua equipe</small></span><em>{enabledTools.includes("transferir_humano") ? "Configurado" : "Pendente"}</em></div></div></section>
            </>
          )}
            </>
          )}
        </section>
        {bottomNav}
      </main>
    );
  }

  if (view === "wizard") {
    const inAppShell = mode === "edit";
    const wizardFooter = (
      <footer className="wizard-footer" aria-label="Navegação das etapas">
        {step === 0 && inAppShell ? (
          <span aria-hidden="true" />
        ) : (
          <button className="button button-secondary" type="button" disabled={savingAgent || savingProduct} onClick={() => step === 0 ? void saveAndExit() : setStep((current) => current - 1)}>{step === 0 ? "Salvar e sair" : "Voltar"}</button>
        )}
        {step < steps.length - 1 ? (
          <button className="button button-primary" type="button" disabled={!canContinue || savingAgent || savingProduct || uploading} onClick={() => void continueWizard()}>{savingAgent || savingProduct ? "Salvando…" : "Continuar"} <span aria-hidden="true">→</span></button>
        ) : (
          <button className="button button-primary" type="button" disabled={savingAgent} onClick={() => void finishAgent()}>{savingAgent ? "Salvando…" : "Salvar e ir ao painel"} <span aria-hidden="true">✓</span></button>
        )}
      </footer>
    );
    return (
      <main className={inAppShell ? "app-shell" : "wizard-shell"}>
        <Toaster />
        {inAppShell ? appSidebar : (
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
                    <div><strong>{label}</strong><small>{index === 0 ? "Quem é o agente" : index === 1 ? "O que ele sabe e vende" : index === 2 ? "Como qualifica e transfere" : index === 3 ? "Converse antes de publicar" : "Conecte o número de atendimento"}</small></div>
                  </button>
                </li>
              ))}
            </ol>
            <div className="wizard-aside-note">
              <span aria-hidden="true">✦</span>
              <p><strong>Você está no controle.</strong> O agente só usa as fontes, produtos e ações que você aprovar.</p>
            </div>
          </aside>
        )}

        <section className={inAppShell ? "dashboard-main agent-editor" : "wizard-main"}>
          {inAppShell ? (
            <>
              <header className="editor-header">
                <div>
                  <span className="eyebrow">Meu agente</span>
                  <h1>{draft.name || "Seu agente"}</h1>
                </div>
                <button className="back-link" type="button" onClick={exitWizard}>← Voltar ao painel</button>
              </header>
              <nav className="step-tabs" aria-label="Etapas do agente">
                {steps.map((label, index) => (
                  <button key={label} type="button" className={`step-tab ${index === step ? "active" : index < step ? "done" : ""}`} onClick={() => setStep(index)} aria-current={index === step ? "step" : undefined}>
                    <span>{index < step ? "✓" : index + 1}</span> {label}
                  </button>
                ))}
              </nav>
            </>
          ) : (
            <>
              <header className="wizard-topbar">
                <button className="back-link" type="button" onClick={exitWizard}>← Voltar ao painel</button>
                <span>Etapa {step + 1} de {steps.length}</span>
              </header>
              <div className="mobile-progress" aria-label={`Etapa ${step + 1} de ${steps.length}`}>
                <span style={{ width: progress }} />
              </div>
            </>
          )}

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
                <h2 id="knowledge-title">Mostre o que seu agente sabe e vende.</h2>
                <p className="section-lead">Adicione documentos, uma nota ou produtos. Fontes explicam seu negócio; o catálogo confirma foto, preço e disponibilidade.</p>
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
                <div className="or-divider"><span>ou monte seu catálogo</span></div>
                <section className="settings-card" aria-labelledby="catalog-title">
                  <div className="section-heading-row">
                    <div><span className="eyebrow">Catálogo multimodal</span><h2 id="catalog-title">Produtos com foto e preço</h2></div>
                    <span className="status-pill">{products.length} de 100</span>
                  </div>
                  <p>O agente usa os dados confirmados daqui para mostrar até três produtos pelo WhatsApp.</p>
                  <form ref={catalogFormRef} onSubmit={saveProduct}>
                    <div className="form-grid">
                      <label className="field"><span>Nome do produto</span><input required maxLength={120} value={productForm.name} onChange={(event) => setProductForm((current) => ({ ...current, name: event.target.value }))} placeholder="Ex.: Vestido midi azul" /></label>
                      <label className="field"><span>Preço</span><input required type="number" inputMode="decimal" min="0" step="0.01" value={productForm.price} onChange={(event) => setProductForm((current) => ({ ...current, price: event.target.value }))} placeholder="199,90" /></label>
                      <label className="field"><span>SKU <small>opcional</small></span><input maxLength={80} value={productForm.sku} onChange={(event) => setProductForm((current) => ({ ...current, sku: event.target.value }))} placeholder="VES-AZ-M" /></label>
                      <label className="field field-full"><span>Descrição <small>opcional</small></span><textarea rows={3} maxLength={1000} value={productForm.description} onChange={(event) => setProductForm((current) => ({ ...current, description: event.target.value }))} placeholder="Tecido, caimento e outros detalhes confirmados." /></label>
                      <label className="field field-full"><span>Opções <small>opcional · uma por linha</small></span><textarea rows={3} value={productForm.options} onChange={(event) => setProductForm((current) => ({ ...current, options: event.target.value }))} placeholder={"Azul · P\nAzul · M\nPreto · G"} /></label>
                    </div>
                    <label className="upload-zone" style={{ marginTop: 17 }}>
                      <input ref={productPhotoRef} type="file" accept="image/jpeg,image/png" required={!editingProductId} onChange={selectProductPhoto} disabled={savingProduct} />
                      <span className="upload-icon" aria-hidden="true">▧</span>
                      <strong>{productPhoto ? productPhoto.name : editingProductId ? "Clique para substituir a foto" : "Adicione a foto do produto"}</strong>
                      <small>JPG ou PNG · até 5 MB · uma foto por produto</small>
                    </label>
                    <label className="tool-option" style={{ marginTop: 17 }}>
                      <span className="tool-icon" aria-hidden="true">✓</span>
                      <span><strong>Disponível para venda</strong><small>Desmarque para parar de recomendar; o agente ainda pode informar preço e indisponibilidade quando perguntarem pelo item.</small></span>
                      <input type="checkbox" checked={productForm.available} onChange={(event) => setProductForm((current) => ({ ...current, available: event.target.checked }))} />
                    </label>
                    <div className="agent-actions">
                      <button className="button button-primary" type="submit" disabled={savingProduct || catalogLoading || (!editingProductId && products.length >= 100)}>{savingProduct ? "Salvando…" : editingProductId ? "Salvar alterações" : "Adicionar produto"}</button>
                      {editingProductId ? <button className="button button-secondary" type="button" disabled={savingProduct} onClick={resetProductForm}>Cancelar edição</button> : null}
                      {editingProductId ? <button className="text-button" type="button" disabled={savingProduct || Boolean(deletingProductId)} onClick={() => { const product = products.find((item) => item.id === editingProductId); if (product) void deleteProduct(product); }}>{deletingProductId === editingProductId ? "Excluindo…" : "Excluir produto"}</button> : null}
                    </div>
                  </form>
                  {catalogError ? <p className="inline-error" role="alert">{catalogError}</p> : null}
                  <div className="source-list" aria-live="polite">
                    {catalogLoading ? <p>Carregando catálogo…</p> : null}
                    {!catalogLoading && !products.length ? <p>Nenhum produto cadastrado. A foto, o nome e o preço são suficientes para começar.</p> : null}
                    {products.map((product) => (
                      <div key={product.id}>
                        {product.imageUrl ? <Image className="file-mark" unoptimized src={product.imageUrl} width={36} height={36} alt="" /> : <span className="file-mark">IMG</span>}
                        <span><strong>{product.name} · {brl.format(product.priceCents / 100)}</strong><small>{product.available ? "Disponível" : "Indisponível"}{product.sku ? ` · SKU ${product.sku}` : ""}</small></span>
                        <button type="button" aria-label={`Editar ${product.name}`} disabled={savingProduct || Boolean(deletingProductId)} onClick={() => editProduct(product)}>✎</button>
                      </div>
                    ))}
                  </div>
                </section>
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
                  <p className="section-lead">Teste por texto dúvidas reais, a qualificação e o pedido de atendimento humano antes de conectar.</p>
                  <div className="safety-note"><span aria-hidden="true">◉</span><p><strong>Imagem e áudio usam o WhatsApp real.</strong> Depois da conexão, o agente entende textos, fotos, mensagens de voz e áudios compatíveis, e também pode responder com foto ou áudio. Este simulador não envia arquivos.</p></div>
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
                <h2 id="whatsapp-title">Conecte seu WhatsApp.</h2>
                <p className="section-lead">Vincule o número de atendimento. A Umi não pede sua senha do WhatsApp.</p>
                <div className="whatsapp-connect-card">
                  <span className="whatsapp-mark" aria-hidden="true">W</span>
                  <div>
                    <strong>WhatsApp</strong>
                    <p aria-live="polite">{whatsappState === "connected" ? "Número conectado com sucesso." : whatsappState === "reconnecting" ? "Restabelecendo a conexão…" : whatsappQr || pairingCode ? "Aguardando a confirmação no WhatsApp…" : whatsappState === "connecting" ? "Preparando a conexão…" : "O teste de 14 dias começa após a conexão."}</p>
                  </div>
                  <button className="button button-primary" type="button" disabled={whatsappState === "connecting" || whatsappState === "connected"} onClick={() => void connectWhatsapp()}>{whatsappState === "connecting" ? "Preparando…" : whatsappState === "connected" ? "Conectado" : whatsappMethod === "qr" && (whatsappQr || pairingCode) ? "Reiniciar" : "Conectar WhatsApp"}</button>
                </div>

                {whatsappState !== "connected" && (
                  <div className="pair-method-toggle" role="tablist" aria-label="Método de conexão">
                    <button role="tab" aria-selected={pairingMode === "qr"} className={pairingMode === "qr" ? "active" : ""} type="button" onClick={() => setPairingMode("qr")}>Ler QR Code</button>
                    <button role="tab" aria-selected={pairingMode === "code"} className={pairingMode === "code" ? "active" : ""} type="button" onClick={() => setPairingMode("code")}>Digitar código</button>
                  </div>
                )}

                {pairingMode === "qr" && whatsappMethod === "qr" && whatsappQr ? (
                  <div className="whatsapp-qr" aria-labelledby="whatsapp-qr-title">
                    <h3 id="whatsapp-qr-title">Leia o código no WhatsApp</h3>
                    {/* A data URL efêmera não pode passar pelo otimizador de imagens. */}
                    <img src={whatsappQr} alt="Código QR para conectar o WhatsApp" width="320" height="320" /* eslint-disable-line @next/next/no-img-element */ />
                    <ol><li>Abra o WhatsApp no celular.</li><li>Acesse Aparelhos conectados.</li><li>Toque em Conectar um aparelho e leia o código.</li></ol>
                    {(whatsappState === "qr" || whatsappState === "connecting") && <p className="connect-waiting" aria-live="polite">Aguardando a confirmação da conexão.</p>}
                  </div>
                ) : null}

                {pairingMode === "code" && whatsappState !== "connected" ? (
                  <div className="whatsapp-pair-code" aria-labelledby="whatsapp-pair-title">
                    <h3 id="whatsapp-pair-title">Conectar com código</h3>
                    <p className="muted">Ideal para quem está no celular: informe o número e mostraremos um código de 8 dígitos para digitar no WhatsApp.</p>
                    <label className="field">
                      <span>Número do WhatsApp</span>
                      <input type="tel" inputMode="numeric" autoComplete="tel" placeholder="(11) 91234-5678" value={pairPhone} onChange={(event) => setPairPhone(maskBrPhone(event.target.value))} />
                    </label>
                    {pairingCode ? (
                      <div className="pairing-code-display" role="status">
                        <span className="pairing-code-value">{pairingCode}</span>
                        <button className="button button-ghost" type="button" onClick={() => void navigator.clipboard?.writeText(pairingCode)}>Copiar código</button>
                      </div>
                    ) : null}
                    <ol className="pair-steps"><li>Abra o WhatsApp → Ajustes (ou Configuração) → Aparelhos conectados.</li><li>Toque em <strong>Conectar um aparelho</strong>.</li><li>Toque em <strong>Conectar com número de telefone</strong> e digite o código acima.</li></ol>
                    <button className="button button-primary" type="button" disabled={requestingCode} onClick={() => void startAndPair()}>{requestingCode ? "Gerando…" : pairingCode ? "Gerar novo código" : "Gerar código"}</button>
                    {pairingCode && (whatsappState === "qr" || whatsappState === "connecting") ? <p className="connect-waiting" aria-live="polite">Aguardando você digitar o código no WhatsApp.</p> : null}
                  </div>
                ) : null}

                {whatsappError && <p className="inline-error" role="alert">{whatsappError}</p>}
                <div className="connection-notes">
                  <h3>Antes de conectar</h3>
                  <ul><li>Use um número brasileiro (+55) dedicado ao atendimento.</li><li>Mantenha o celular conectado à internet durante a configuração.</li><li>Fora da janela de atendimento de 24 horas, mensagens livres são bloqueadas.</li><li>Você pode assumir qualquer conversa pela inbox.</li></ul>
                </div>
              </section>
            )}
          </div>

          {agentError ? <p className="wizard-save-error" role="alert">{agentError}</p> : null}
          {wizardFooter}
        </section>
        {inAppShell ? bottomNav : null}
      </main>
    );
  }

  return (
    <main className="landing">
      <nav className="topnav" aria-label="Navegação principal">
        <Link className="brand-button" href="/" aria-label="Umi, página inicial"><Brand /></Link>
        <div className="nav-links"><a href="#como-funciona">Como funciona</a><Link href="/catalogo-whatsapp">Catálogo</Link><Link href="/para/servicos">Para serviços</Link><Link href="/precos">Preços</Link></div>
        <div className="nav-actions"><Link className="button button-ghost" href="/login">Entrar</Link><Link className="button button-primary" href="/login">Criar meu agente</Link></div>
      </nav>

      <section className="hero">
        <div className="hero-copy">
          <span className="announcement"><StatusDot tone="coral" /> Agente de IA para WhatsApp</span>
          <h1>Seu WhatsApp responde clientes, qualifica oportunidades e <em>chama você na hora certa.</em></h1>
          <p>Ensine a Umi com as informações da sua empresa, conecte o WhatsApp e acompanhe tudo pelo celular. Sem código e sem fluxos complicados.</p>
          <div className="hero-actions"><Link className="button button-primary button-large" href="/login">Criar meu agente grátis <span aria-hidden="true">→</span></Link><a className="button button-play" href="#como-funciona"><span aria-hidden="true">▶</span> Ver como funciona</a></div>
          <div className="trust-line" aria-label="Tecnologias e controle"><span>Conexão guiada</span><span>IA da OpenAI</span><span>Você assume quando quiser</span></div>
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

      <section className="audience-strip" id="para-quem"><span>Feito para pequenas empresas de serviços e comércio</span><div><strong>Moda e varejo</strong><strong>Estética não médica</strong><strong>Educação</strong><strong>Imobiliárias</strong><strong>Manutenção</strong></div></section>

      <section className="how-section" id="como-funciona">
        <div className="section-kicker">Do zero ao primeiro atendimento</div>
        <div className="section-title-row"><h2>Coloque seu conhecimento<br /><em>para conversar.</em></h2><p>Você ensina a Umi, testa as respostas e conecta o número usado no atendimento.</p></div>
        <div className="steps-grid">
          <article><span>01</span><div className="step-visual identity-visual"><i>L</i><b>Lia</b><small>Acolhedora e objetiva</small></div><h3>Conte sobre seu negócio</h3><p>Defina objetivo, tom e limites em perguntas simples.</p></article>
          <article><span>02</span><div className="step-visual files-visual"><i>PDF</i><i>DOCX</i><i>TXT</i></div><h3>Envie seus materiais</h3><p>Documentos e notas viram respostas apoiadas em fontes.</p></article>
          <article><span>03</span><div className="step-visual action-visual"><i>?</i><b>qualificar lead</b><em>✓</em></div><h3>Defina a qualificação</h3><p>Escolha até três perguntas e quando chamar sua equipe.</p></article>
          <article><span>04</span><div className="step-visual chat-visual"><i>Preciso de ajuda</i><b>Em qual bairro?</b></div><h3>Teste e conecte</h3><p>Ajuste a conversa e conecte o WhatsApp.</p></article>
        </div>
      </section>

      <section className="feature-section" id="recursos">
        <div className="feature-copy"><span className="section-kicker">Não é só mais um chatbot</span><h2>Atendimento útil.<br />Controle humano.</h2><p>A Umi responde com o conhecimento da empresa, entende o que o cliente procura e sai do caminho quando sua equipe precisa assumir.</p><Link className="button button-dark" href="/login">Experimentar agora →</Link></div>
        <div className="feature-list">
          <article><span>01</span><div><h3>Responde com o que sua empresa sabe</h3><p>A Umi consulta seus materiais antes de responder.</p></div><em>FONTES</em></article>
          <article><span>02</span><div><h3>Qualifica sem virar formulário</h3><p>Faz até três perguntas importantes de forma natural.</p></div><em>LEADS</em></article>
          <article><span>03</span><div><h3>Chama uma pessoa na hora certa</h3><p>O cliente digita HUMANO ou o agente reconhece dúvidas e limites.</p></div><em>HANDOFF</em></article>
          <article><span>04</span><div><h3>Entende imagens e voz</h3><p>Busca no catálogo e responde com fotos reais, preços confirmados ou áudio.</p></div><em>MULTIMODAL</em></article>
        </div>
      </section>

      <section className="whatsapp-later">
        <span className="soon-tag">Conexão guiada</span><h2>Seu atendimento no WhatsApp,<br /><em>integrado à Umi.</em></h2><p>Conecte um número brasileiro, receba mensagens na inbox e deixe o agente responder dentro das regras do atendimento.</p><Link className="text-link" href="/whatsapp">Entenda a conexão →</Link>
      </section>

      <section className="pricing-section" id="precos">
        <div className="section-kicker">Planos simples e previsíveis</div><h2>Comece pequeno. Cresça quando precisar.</h2><p>Todos os planos incluem um agente, um número, inbox, qualificação e handoff humano.</p>
        <div className="pricing-grid">
          <article><span className="plan-name">Essencial</span><h3><small>R$</small>196,68<em>/mês</em></h3><p>600 respostas de IA por mês</p><ul><li>10 arquivos · 25 MB</li><li>Suporte em até 2 dias úteis</li><li>R$ 1.966,80 no anual</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
          <article className="plan-featured"><span className="plan-badge">Mais escolhido</span><span className="plan-name">Pro</span><h3><small>R$</small>394,68<em>/mês</em></h3><p>1.500 respostas de IA por mês</p><ul><li>50 arquivos · 100 MB</li><li>Revisão de lançamento</li><li>R$ 3.946,80 no anual</li></ul><Link className="button button-primary" href="/login">Começar grátis</Link></article>
          <article><span className="plan-name">Escala</span><h3><small>R$</small>790,68<em>/mês</em></h3><p>3.000 respostas de IA por mês</p><ul><li>100 arquivos · 250 MB</li><li>Suporte prioritário</li><li>R$ 7.906,80 no anual</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
        </div>
        <p className="pricing-note">Teste por 14 dias ou 100 respostas, sem cartão e sem cobrança automática por excedente.</p><Link className="text-link" href="/precos">Ver todos os detalhes dos planos →</Link>
      </section>

      <section className="faq-section" id="duvidas">
        <div><span className="section-kicker">Dúvidas frequentes</span><h2>Antes de conectar</h2></div>
        <div className="faq-list">
          <details><summary>Como conecto o WhatsApp?</summary><p>O painel mostra o método disponível e guia a conexão do número sem exigir código.</p></details>
          <details><summary>Posso usar meu número atual?</summary><p>Sim, desde que seja um número brasileiro sob controle da empresa e compatível com o método de conexão apresentado.</p></details>
          <details><summary>Uma pessoa pode assumir a conversa?</summary><p>Sim. O cliente pode digitar HUMANO e sua equipe também pode pausar ou retomar o agente pela inbox.</p></details>
          <details><summary>Quando começa o teste grátis?</summary><p>O teste começa após a conexão bem-sucedida do WhatsApp e termina em 14 dias ou 100 respostas, o que ocorrer primeiro.</p></details>
        </div>
      </section>

      <section className="final-cta"><div className="cta-orb" aria-hidden="true">u</div><span className="section-kicker">Comece agora</span><h2>Coloque seu primeiro atendimento com IA no ar sem escrever uma linha de código.</h2><Link className="button button-coral button-large" href="/login">Criar meu agente grátis →</Link></section>
      <footer className="site-footer"><Link className="brand-button" href="/"><Brand /></Link><div className="footer-links"><Link href="/catalogo-whatsapp">Catálogo</Link><Link href="/precos">Preços</Link><Link href="/privacidade">Privacidade</Link><Link href="/termos">Termos</Link><Link href="/suporte">Suporte</Link></div><span>© 2026 Umi</span></footer>
      <script type="application/ld+json">{JSON.stringify({ "@context": "https://schema.org", "@graph": [{ "@type": "Organization", name: "Umi", url: "/" }, { "@type": "SoftwareApplication", name: "Umi", applicationCategory: "BusinessApplication", operatingSystem: "Web", description: "Agente de IA multimodal para WhatsApp que entende textos, imagens, mensagens de voz e áudios compatíveis, apresenta produtos do catálogo e transfere conversas para uma pessoa.", offers: [{ "@type": "Offer", name: "Essencial", price: "196.68", priceCurrency: "BRL" }, { "@type": "Offer", name: "Pro", price: "394.68", priceCurrency: "BRL" }, { "@type": "Offer", name: "Escala", price: "790.68", priceCurrency: "BRL" }] }, { "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Como conecto o WhatsApp?", acceptedAnswer: { "@type": "Answer", text: "O painel mostra o método disponível e guia a conexão do número." } }, { "@type": "Question", name: "Uma pessoa pode assumir a conversa?", acceptedAnswer: { "@type": "Answer", text: "Sim. O cliente pode pedir uma pessoa e a equipe pode pausar ou retomar o agente pela inbox." } }] }] })}</script>
    </main>
  );
}

export default function Home() {
  return <UmiExperience />;
}
