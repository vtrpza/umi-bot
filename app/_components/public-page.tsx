import type { Metadata } from "next";
import Link from "next/link";

export type PublicSection = {
  title: string;
  body: string;
  points?: string[];
};

export type PublicFaq = {
  question: string;
  answer: string;
};

export type PublicPageData = {
  path: string;
  eyebrow: string;
  title: string;
  description: string;
  sections: PublicSection[];
  faqs?: PublicFaq[];
  cta?: string;
  legal?: boolean;
  draft?: boolean;
};

export function pageMetadata(page: PublicPageData): Metadata {
  return {
    title: page.title,
    description: page.description,
    alternates: { canonical: page.path },
    ...(page.legal ? { robots: { index: false, follow: false } } : {}),
    openGraph: {
      title: `${page.title} | Umi`,
      description: page.description,
      type: "website",
      locale: "pt_BR",
      url: page.path,
      images: [{ url: "/umi-social-card.png", width: 1200, height: 630, alt: "Umi, chatbot para WhatsApp em poucos cliques" }],
    },
    twitter: {
      card: "summary_large_image",
      title: `${page.title} | Umi`,
      description: page.description,
      images: ["/umi-social-card.png"],
    },
  };
}

function Brand() {
  return <span className="brand" aria-label="Umi"><span className="brand-mark" aria-hidden="true" /><span>umi</span></span>;
}

export function PublicPage({ page, children }: { page: PublicPageData; children?: React.ReactNode }) {
  const faqSchema = page.faqs?.length ? {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: page.faqs.map((faq) => ({
      "@type": "Question",
      name: faq.question,
      acceptedAnswer: { "@type": "Answer", text: faq.answer },
    })),
  } : null;

  return (
    <main className={`public-site ${page.legal ? "public-site-legal" : ""}`}>
      <nav className="topnav public-nav" aria-label="Navegação principal">
        <Link className="brand-button" href="/" aria-label="Umi, página inicial"><Brand /></Link>
        <div className="nav-links"><Link href="/agente-ia-whatsapp">Produto</Link><Link href="/catalogo-whatsapp">Catálogo</Link><Link href="/para/servicos">Para serviços</Link><Link href="/precos">Preços</Link></div>
        <div className="nav-actions"><Link className="button button-ghost" href="/login">Entrar</Link><Link className="button button-primary" href="/login">Criar meu chatbot</Link></div>
      </nav>

      <article className="public-article">
        <header className="public-hero">
          <Link className="back-home" href="/">← Página inicial</Link>
          <span className="section-kicker">{page.eyebrow}</span>
          {page.draft ? <strong className="legal-draft">Minuta para piloto — sujeita à validação jurídica</strong> : null}
          <h1>{page.title}</h1>
          <p>{page.description}</p>
        </header>

        {children}

        <div className="public-sections">
          {page.sections.map((section, index) => (
            <section key={section.title}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              <div><h2>{section.title}</h2><p>{section.body}</p>{section.points?.length ? <ul>{section.points.map((point) => <li key={point}>{point}</li>)}</ul> : null}</div>
            </section>
          ))}
        </div>

        {page.faqs?.length ? <section className="faq-section public-faq"><div><span className="section-kicker">Dúvidas frequentes</span><h2>Respostas diretas</h2></div><div className="faq-list">{page.faqs.map((faq) => <details key={faq.question}><summary>{faq.question}</summary><p>{faq.answer}</p></details>)}</div></section> : null}

        {!page.legal ? <section className="public-cta"><span className="section-kicker">Comece grátis</span><h2>{page.cta ?? "Crie seu chatbot e teste com uma pergunta real."}</h2><Link className="button button-coral button-large" href="/login">Criar meu chatbot →</Link><p>Depois de conectar o WhatsApp: até 14 dias ou 100 respostas automáticas, o que acontecer primeiro. Sem cartão.</p></section> : null}
      </article>

      <footer className="site-footer public-footer"><Link className="brand-button" href="/"><Brand /></Link><div className="footer-links"><Link href="/catalogo-whatsapp">Catálogo</Link><Link href="/precos">Preços</Link><Link href="/privacidade">Privacidade</Link><Link href="/termos">Termos</Link><Link href="/dpa">DPA</Link><Link href="/suporte">Suporte</Link></div><span>© 2026 Umi</span></footer>
      {faqSchema ? <script type="application/ld+json">{JSON.stringify(faqSchema)}</script> : null}
    </main>
  );
}
