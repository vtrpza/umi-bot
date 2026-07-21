import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const googleVerification = process.env.GOOGLE_SITE_VERIFICATION;
const bingVerification = process.env.BING_SITE_VERIFICATION;
const analyticsToken = process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN;

export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_BASE_URL ?? "http://localhost:3000"),
  applicationName: "Umi",
  title: {
    default: "Agente de IA para WhatsApp que atende e qualifica | Umi",
    template: "%s | Umi",
  },
  description:
    "Ensine a Umi com as informações da sua empresa, conecte o WhatsApp oficial e acompanhe respostas, qualificação e handoff pelo celular.",
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.ico" },
  openGraph: {
    title: "Agente de IA para WhatsApp que atende e qualifica | Umi",
    description: "Responda, qualifique e chame uma pessoa na hora certa. WhatsApp oficial, sem código.",
    type: "website",
    locale: "pt_BR",
    siteName: "Umi",
    url: "/",
  },
  twitter: {
    card: "summary",
    title: "Agente de IA para WhatsApp que atende e qualifica | Umi",
    description: "Responda, qualifique e chame uma pessoa na hora certa. WhatsApp oficial, sem código.",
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
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        {children}
        {analyticsToken ? <script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon={JSON.stringify({ token: analyticsToken })} /> : null}
      </body>
    </html>
  );
}
