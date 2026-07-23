import type { MetadataRoute } from "next";

const routes = ["", "/precos", "/catalogo-whatsapp", "/agente-ia-whatsapp", "/chatbot-whatsapp", "/whatsapp", "/para/servicos", "/termos", "/privacidade", "/dpa", "/suporte"];

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const lastModified = new Date("2026-07-21");
  return routes.map((route) => ({ url: `${baseUrl}${route}`, lastModified, changeFrequency: route === "" ? "weekly" : "monthly", priority: route === "" ? 1 : route === "/precos" ? 0.9 : 0.7 }));
}
