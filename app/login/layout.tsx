import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Entrar",
  description: "Entre na Umi para configurar seu agente de IA para WhatsApp.",
  alternates: { canonical: "/login" },
  robots: { index: false, follow: false },
};

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return children;
}
