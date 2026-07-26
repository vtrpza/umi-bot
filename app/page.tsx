import type { Metadata } from "next";
import Link from "next/link";
import styles from "./landing.module.css";

const baseUrl = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

export const metadata: Metadata = {
  title: "Chatbot para WhatsApp em poucos cliques",
  description:
    "Crie um chatbot para o WhatsApp sem código. A Umi aprende sobre o seu negócio, responde clientes e ajuda a transformar perguntas em oportunidades.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "Seu chatbot no WhatsApp. Pronto em poucos cliques.",
    description:
      "Mostre o que sua empresa faz, conecte seu número e deixe a Umi responder seus clientes.",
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
};

const steps = [
  {
    title: "Conte sobre o negócio",
    body: "Adicione seus serviços, produtos, horários e as respostas que seus clientes mais pedem.",
  },
  {
    title: "Teste uma conversa",
    body: "Pergunte como cliente, veja a resposta e ajuste tudo antes de colocar no ar.",
  },
  {
    title: "Conecte o WhatsApp",
    body: "Siga as instruções na tela para vincular seu número. A Umi começa a responder.",
  },
];

const outcomes = [
  {
    prompt: "“Quanto custa?”",
    title: "Responde dúvidas",
    body: "Preços, horários, serviços e informações do dia a dia saem na hora.",
  },
  {
    prompt: "“Tem essa opção?”",
    title: "Mostra produtos",
    body: "A Umi apresenta até três opções com as fotos e os dados que você cadastrou.",
  },
  {
    prompt: "“Vocês atendem aqui?”",
    title: "Entende o pedido",
    body: "Faz perguntas curtas e deixa a conversa pronta para você continuar quando quiser.",
  },
];

const plans = [
  { name: "Essencial", price: "196,68", replies: "600 respostas de IA/mês" },
  { name: "Pro", price: "394,68", replies: "1.500 respostas de IA/mês" },
  { name: "Escala", price: "790,68", replies: "3.000 respostas de IA/mês" },
];

const faqs = [
  {
    question: "Preciso saber programar?",
    answer: "Não. Você configura a Umi respondendo perguntas simples, adicionando o que vende e testando uma conversa.",
  },
  {
    question: "Posso usar meu número atual?",
    answer:
      "Sim, desde que seja um número brasileiro sob controle da empresa e compatível com o método de conexão mostrado no painel.",
  },
  {
    question: "Quando começa o teste grátis?",
    answer:
      "Depois que o WhatsApp for conectado. O teste dura 14 dias ou 100 respostas de IA, o que acontecer primeiro. Não precisa de cartão.",
  },
  {
    question: "Posso responder no lugar da Umi?",
    answer: "Sim. Você acompanha as conversas e pode assumir qualquer uma delas quando quiser.",
  },
];

function Brand() {
  return (
    <span className={styles.brand}>
      <span className={styles.brandMark} aria-hidden="true" />
      <span>umi</span>
    </span>
  );
}

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

function Conversation() {
  return (
    <div className={styles.conversation} aria-label="Exemplo de conversa respondida pela Umi">
      <div className={`${styles.message} ${styles.customerMessage}`}>
        <span>Cliente · 11:42</span>
        <p>Oi! Vocês fazem entrega no Centro?</p>
      </div>

      <div className={styles.contextNote}>
        <span aria-hidden="true">✓</span>
        consultou entrega + catálogo
      </div>

      <div className={`${styles.message} ${styles.umiMessage}`}>
        <div className={styles.messageAuthor}>
          <span className={styles.miniMark} aria-hidden="true" />
          <strong>Umi</strong>
        </div>
        <p>Fazemos sim. O frete para o Centro custa R$ 12. Quer receber ainda hoje?</p>
        <small>11:42 · enviado</small>
      </div>

      <div className={styles.readyNote}>
        <span><i /> chatbot ativo</span>
        <strong>pronto para a próxima mensagem</strong>
      </div>
    </div>
  );
}

export default function Home() {
  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        name: "Umi",
        url: `${baseUrl}/`,
        logo: `${baseUrl}/umi-mark.png`,
      },
      {
        "@type": "SoftwareApplication",
        name: "Umi",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        description: "Chatbot sem código para responder clientes pelo WhatsApp usando as informações do negócio.",
        offers: plans.map((plan) => ({
          "@type": "Offer",
          name: plan.name,
          price: plan.price.replace(",", "."),
          priceCurrency: "BRL",
        })),
      },
      {
        "@type": "FAQPage",
        mainEntity: faqs.map((faq) => ({
          "@type": "Question",
          name: faq.question,
          acceptedAnswer: { "@type": "Answer", text: faq.answer },
        })),
      },
    ],
  };

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <nav className={styles.nav} aria-label="Navegação principal">
          <Link href="/" className={styles.brandLink} aria-label="Umi, página inicial"><Brand /></Link>
          <div className={styles.navLinks}>
            <a href="#como-funciona">Como funciona</a>
            <a href="#o-que-faz">O que faz</a>
            <a href="#precos">Preços</a>
          </div>
          <div className={styles.navActions}>
            <Link href="/login" className={styles.loginLink}>Entrar</Link>
            <Link href="/login" className={styles.navCta}>Criar meu chatbot <Arrow /></Link>
          </div>
          <details className={styles.mobileMenu}>
            <summary aria-label="Abrir menu"><span /><span /></summary>
            <div>
              <a href="#como-funciona">Como funciona</a>
              <a href="#o-que-faz">O que faz</a>
              <a href="#precos">Preços</a>
              <Link href="/login">Entrar</Link>
              <Link href="/login">Criar meu chatbot</Link>
            </div>
          </details>
        </nav>
      </header>

      <section className={styles.hero} aria-labelledby="hero-title">
        <div className={styles.heroGrid}>
          <div className={styles.heroCopy}>
            <span className={styles.kicker}>Chatbot para WhatsApp</span>
            <h1 id="hero-title">Seu chatbot no WhatsApp. <em>Pronto em poucos cliques.</em></h1>
            <p>Mostre o que sua empresa faz, conecte seu número e deixe a Umi responder seus clientes. Sem código.</p>
            <div className={styles.heroActions}>
              <Link href="/login" className={styles.primaryCta}>Criar meu chatbot <Arrow /></Link>
              <a href="#como-funciona" className={styles.heroLink}>Ver como funciona <span aria-hidden="true">↓</span></a>
            </div>
            <p className={styles.trialLine}><strong>Depois de conectar: até 14 dias ou 100 respostas automáticas.</strong> Sem cartão.</p>
          </div>
          <Conversation />
        </div>
      </section>

      <div className={styles.promiseBar} aria-label="Benefícios principais">
        <span>Você ensina uma vez.</span>
        <span>A Umi responde todo dia.</span>
        <span>Você entra quando quiser.</span>
      </div>

      <section className={styles.stepsSection} id="como-funciona" aria-labelledby="steps-title">
        <div className={styles.sectionHeading}>
          <span className={styles.kicker}>Como funciona</span>
          <h2 id="steps-title">Do zero à primeira resposta.</h2>
          <p>Você não monta fluxos nem aprende uma ferramenta complicada. Só mostra à Umi como seu negócio funciona.</p>
        </div>
        <ol className={styles.steps}>
          {steps.map((step, index) => (
            <li key={step.title}>
              <span>{String(index + 1).padStart(2, "0")}</span>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.outcomesSection} id="o-que-faz" aria-labelledby="outcomes-title">
        <div className={styles.outcomesInner}>
          <div className={styles.outcomesHeading}>
            <span className={styles.kicker}>No dia a dia</span>
            <h2 id="outcomes-title">Pergunta repetida não precisa virar trabalho repetido.</h2>
            <p>A Umi usa as informações que você cadastrou para responder e levar cada conversa adiante.</p>
          </div>
          <div className={styles.outcomeGrid}>
            {outcomes.map((outcome) => (
              <article key={outcome.title}>
                <span>{outcome.prompt}</span>
                <h3>{outcome.title}</h3>
                <p>{outcome.body}</p>
              </article>
            ))}
          </div>
          <p className={styles.takeoverLine}><span aria-hidden="true">↳</span> Quando a conversa precisar de você, é só assumir.</p>
        </div>
      </section>

      <section className={styles.pricingSection} id="precos" aria-labelledby="pricing-title">
        <div className={styles.pricingPanel}>
          <div className={styles.pricingCopy}>
            <span className={styles.kicker}>Comece grátis</span>
            <h2 id="pricing-title">Teste primeiro. Escolha o plano depois.</h2>
            <p>Seu teste começa quando o WhatsApp for conectado e dura até 14 dias ou 100 respostas de IA, o que acontecer primeiro. Sem cartão.</p>
            <Link href="/login" className={styles.darkCta}>Criar meu chatbot <Arrow /></Link>
          </div>
          <div className={styles.planList} aria-label="Planos mensais">
            {plans.map((plan) => (
              <div key={plan.name}>
                <span><strong>{plan.name}</strong><small>{plan.replies}</small></span>
                <p><small>R$</small><strong>{plan.price}</strong><span>/mês</span></p>
              </div>
            ))}
            <Link href="/precos">Comparar todos os planos <Arrow /></Link>
          </div>
        </div>
      </section>

      <section className={styles.faqSection} aria-labelledby="faq-title">
        <div className={styles.faqHeading}>
          <span className={styles.kicker}>Dúvidas rápidas</span>
          <h2 id="faq-title">Antes de começar.</h2>
          <p>O essencial para criar seu chatbot sem surpresa.</p>
        </div>
        <div className={styles.faqList}>
          {faqs.map((faq) => (
            <details key={faq.question}>
              <summary>{faq.question}<span aria-hidden="true">+</span></summary>
              <p>{faq.answer}</p>
            </details>
          ))}
        </div>
      </section>

      <section className={styles.finalCta} aria-labelledby="final-title">
        <span className={styles.kicker}>Sua próxima resposta</span>
        <h2 id="final-title">Deixe a Umi pronta antes da próxima mensagem.</h2>
        <Link href="/login" className={styles.coralCta}>Criar meu chatbot <Arrow /></Link>
        <p>Grátis para testar. Sem cartão. Sem código.</p>
      </section>

      <footer className={styles.footer}>
        <Link href="/" className={styles.brandLink} aria-label="Umi, página inicial"><Brand /></Link>
        <div className={styles.footerLinks}>
          <Link href="/agente-ia-whatsapp">Produto</Link>
          <Link href="/catalogo-whatsapp">Catálogo</Link>
          <Link href="/precos">Preços</Link>
          <Link href="/privacidade">Privacidade</Link>
          <Link href="/termos">Termos</Link>
          <Link href="/suporte">Suporte</Link>
        </div>
        <span>© 2026 Umi</span>
      </footer>

      <script type="application/ld+json">{JSON.stringify(schema)}</script>
    </main>
  );
}
