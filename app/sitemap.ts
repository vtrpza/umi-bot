import type { MetadataRoute } from "next";

const routes = ["", "/precos", "/agente-ia-whatsapp", "/chatbot-whatsapp", "/whatsapp-api-oficial", "/para/servicos", "/termos", "/privacidade", "/dpa", "/suporte"];

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return routes.map((route) => ({ url: `${baseUrl}${route}`, changeFrequency: route === "" ? "weekly" : "monthly", priority: route === "" ? 1 : route === "/precos" ? 0.9 : 0.7 }));
}
