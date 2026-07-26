import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { UmiExperience } from "../../_components/umi-experience";

export const metadata: Metadata = {
  title: "Painel",
  robots: { index: false, follow: false },
};

const sections = {
  onboarding: { initialView: "wizard" as const, initialStep: 0, mode: "onboarding" as const },
  conversas: { initialView: "inbox" as const, initialStep: 0 },
  agente: { initialView: "wizard" as const, initialStep: 0, mode: "edit" as const },
  admin: { initialView: "admin" as const, initialStep: 0 },
  "configuracoes/whatsapp": { initialView: "wizard" as const, initialStep: 4, mode: "edit" as const },
  "configuracoes/plano": { initialView: "settings" as const, initialStep: 0 },
};

type RouteProps = { params: Promise<{ section: string[] }> };

export function generateStaticParams() {
  return Object.keys(sections).map((section) => ({ section: section.split("/") }));
}

export default async function AppSectionPage({ params }: RouteProps) {
  const section = sections[(await params).section.join("/") as keyof typeof sections];
  if (!section) notFound();
  return <UmiExperience {...section} />;
}
