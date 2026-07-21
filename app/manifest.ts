import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Umi — agente de IA para WhatsApp",
    short_name: "Umi",
    description: "Configure um agente de IA para responder, qualificar e transferir conversas no WhatsApp oficial.",
    start_url: "/app",
    display: "standalone",
    background_color: "#f6f0e6",
    theme_color: "#123f3b",
    lang: "pt-BR",
    icons: [{ src: "/umi-mark.png", sizes: "512x512", type: "image/png", purpose: "maskable" }],
  };
}
