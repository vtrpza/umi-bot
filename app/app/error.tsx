"use client";

import Link from "next/link";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="app-shell">
      <section className="dashboard-main">
        <div className="route-error">
          <span className="eyebrow">Algo deu errado</span>
          <h1>Não foi possível carregar esta tela.</h1>
          <p>O erro foi registrado. Você pode tentar novamente ou voltar ao painel.</p>
          <div className="route-error-actions">
            <button className="button button-primary" type="button" onClick={() => reset()}>Tentar novamente</button>
            <Link className="button button-secondary" href="/app">Ir ao painel</Link>
          </div>
        </div>
      </section>
    </main>
  );
}
