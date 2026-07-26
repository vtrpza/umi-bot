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
    default: "Chatbot para WhatsApp em poucos cliques | Umi",
    template: "%s | Umi",
  },
  description:
    "Crie um chatbot para o WhatsApp sem código. A Umi aprende sobre o seu negócio e responde seus clientes.",
  alternates: { canonical: "/" },
  manifest: "/manifest.webmanifest",
  icons: { icon: "/favicon.ico" },
  openGraph: {
    title: "Seu chatbot no WhatsApp. Pronto em poucos cliques.",
    description: "Mostre o que sua empresa faz, conecte seu número e deixe a Umi responder seus clientes.",
    type: "website",
    locale: "pt_BR",
    siteName: "Umi",
    url: "/",
    images: [{ url: "/umi-social-card.png", width: 1200, height: 630, alt: "Umi, chatbot para WhatsApp em poucos cliques" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Seu chatbot no WhatsApp. Pronto em poucos cliques.",
    description: "Crie, teste e conecte. Sem código e sem cartão para começar.",
    images: ["/umi-social-card.png"],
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
