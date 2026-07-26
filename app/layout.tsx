import type { Metadata } from "next";
import { Anybody, Fira_Sans, Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const anybody = Anybody({
  variable: "--font-anybody",
  subsets: ["latin"],
  weight: "variable",
  axes: ["wdth"],
});

const firaSans = Fira_Sans({
  variable: "--font-fira",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

const googleVerification = process.env.GOOGLE_SITE_VERIFICATION;
const bingVerification = process.env.BING_SITE_VERIFICATION;
const analyticsToken = process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN;

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_BASE_URL ?? "http://localhost:3000"),
  applicationName: "Umi",
  title: {
    default: "IA no WhatsApp com controle humano | Umi",
    template: "%s | Umi",
  },
  description:
    "Configure um agente para responder dúvidas, qualificar conversas e colocar os casos certos na fila humana. Piloto assistido para pequenas empresas brasileiras.",
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.ico" },
  openGraph: {
    title: "A Umi responde primeiro. Você assume quando precisar.",
    description: "IA no WhatsApp para pequenas empresas brasileiras, com conhecimento do negócio, qualificação e fila humana.",
    type: "website",
    locale: "pt_BR",
    siteName: "Umi",
    url: "/",
  },
  twitter: {
    card: "summary_large_image",
    title: "A Umi responde primeiro. Você assume quando precisar.",
    description: "IA no WhatsApp para pequenas empresas brasileiras, com conhecimento do negócio, qualificação e fila humana.",
  },
  robots: { index: true, follow: true },
  verification: {
    ...(googleVerification ? { google: googleVerification } : {}),
    ...(bingVerification ? { other: { "msvalidate.01": bingVerification } } : {}),
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body className={`${geistSans.variable} ${geistMono.variable} ${anybody.variable} ${firaSans.variable}`}>
        {children}
        {analyticsToken ? <script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon={JSON.stringify({ token: analyticsToken })} /> : null}
      </body>
    </html>
  );
}
