type ConversationMode = "bot" | "human" | "closed";

export type ConversationStatusTone = "teal" | "amber" | "gray" | "red";

type ConversationMetaLineProps = {
  readonly mode: ConversationMode;
  readonly optedOutAt?: number | null;
  readonly purchaseReady: boolean;
  readonly handoffReasonLabel?: string;
};

type PurchaseReadyBannerProps = {
  readonly purchaseReady: boolean;
  readonly optedOutAt?: number | null;
};

export function conversationStatus(mode: ConversationMode, optedOutAt?: number | null): { readonly label: string; readonly tone: ConversationStatusTone } {
  if (optedOutAt) return { label: "Parou mensagens", tone: "red" };
  if (mode === "human") return { label: "Com você", tone: "amber" };
  if (mode === "closed") return { label: "Encerrada", tone: "gray" };
  return { label: "Com a Umi", tone: "teal" };
}

export function ConversationMetaLine({ mode, optedOutAt, purchaseReady, handoffReasonLabel }: ConversationMetaLineProps) {
  const status = conversationStatus(mode, optedOutAt);
  return <span className="conversation-meta-line">
    <span className={`conversation-owner conversation-owner-${status.tone}`}><i />{status.label}</span>
    {optedOutAt ? null : purchaseReady
      ? <span className="conversation-ready-badge">Quer avançar</span>
      : mode === "human" && handoffReasonLabel
        ? <span className="conversation-reason">{handoffReasonLabel}</span>
        : null}
  </span>;
}

export function PurchaseReadyBanner({ purchaseReady, optedOutAt }: PurchaseReadyBannerProps) {
  return purchaseReady && !optedOutAt
    ? <div className="thread-ready-banner" role="status"><strong>Cliente quer avançar</strong><span>Este cliente confirmou interesse. Revise o resumo e continue o atendimento.</span></div>
    : null;
}
