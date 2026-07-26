"use client";

import { useState } from "react";
import Link from "next/link";

export default function LoginPage() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function signIn() {
    setLoading(true);
    setError("");
    try {
      const requestedCallback = new URLSearchParams(window.location.search).get("callbackURL");
      let callbackURL = "/app";
      try {
        const destination = new URL(requestedCallback ?? callbackURL, window.location.origin);
        const path = destination.pathname.endsWith(".rsc") ? destination.pathname.slice(0, -4) : destination.pathname;
        if (destination.origin === window.location.origin && (path === "/app" || path.startsWith("/app/"))) {
          callbackURL = `${path}${destination.search}${destination.hash}`;
        }
      } catch {
        callbackURL = "/app";
      }
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ provider: "google", callbackURL }),
      });
      if (!response.ok) {
        if (response.status === 503) throw new Error("O login com Google ainda não está configurado neste ambiente.");
        const payload = (await response.json().catch(() => null)) as { message?: string; error?: string } | null;
        throw new Error(payload?.message ?? payload?.error ?? "Não foi possível entrar. Tente novamente.");
      }
      const data = (await response.json()) as { url?: string };
      if (!data.url) throw new Error("O Google não retornou um endereço de autenticação.");
      window.location.assign(data.url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível entrar. Tente novamente.");
      setLoading(false);
    }
  }

  return (
    <main className="login-page">
      <Link className="brand login-brand" href="/" aria-label="Umi, página inicial"><span className="brand-mark" aria-hidden="true" /><span>umi</span></Link>
      <section className="login-card" aria-labelledby="login-title">
        <span className="section-kicker">Seu chatbot começa aqui</span>
        <h1 id="login-title">Entre e crie seu chatbot.</h1>
        <p>Conte sobre o negócio, teste uma conversa e conecte seu WhatsApp. Sem código e sem cartão para começar.</p>
        <button className="google-button" type="button" onClick={() => void signIn()} disabled={loading}><span aria-hidden="true">G</span>{loading ? "Abrindo Google…" : "Continuar com Google"}</button>
        {error ? <p className="inline-error" role="alert">{error}</p> : null}
        <small>Ao continuar, você concorda com os <Link href="/termos">Termos</Link> e o <Link href="/privacidade">Aviso de Privacidade</Link>.</small>
      </section>
    </main>
  );
}
