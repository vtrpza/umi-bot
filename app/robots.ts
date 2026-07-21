import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const baseUrl = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  return { rules: { userAgent: "*", allow: "/", disallow: ["/app", "/api/", "/login"] }, sitemap: `${baseUrl}/sitemap.xml` };
}
