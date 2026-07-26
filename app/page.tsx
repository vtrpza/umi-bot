import type { Metadata } from "next";
import Link from "next/link";
import styles from "./landing.module.css";

const baseUrl = (process.env.APP_BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");

export const metadata: Metadata = {
  title: "IA no WhatsApp com controle humano",
  description:
    "Configure um agente para responder dúvidas, qualificar conversas e colocar os casos certos na fila humana. Piloto assistido para pequenas empresas brasileiras.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "A Umi responde primeiro. Você assume quando precisar.",
    description:
      "Um agente de IA para o WhatsApp que aprende com o seu negócio, faz perguntas curtas e entrega a conversa para uma pessoa na hora certa.",
    type: "website",
    locale: "pt_BR",
    siteName: "Umi",
    url: "/",
    images: [{ url: "/umi-social-card.svg", width: 1200, height: 630, alt: "Umi: uma conversa que termina na pessoa certa" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "A Umi responde primeiro. Você assume quando precisar.",
    description:
      "IA no WhatsApp para pequenas empresas brasileiras, com conhecimento do negócio, qualificação e fila humana.",
    images: ["/umi-social-card.svg"],
  },
};

const setupSteps = [
  {
    label: "Negócio",
    title: "Conte sobre o negócio",
    body: "Nome, objetivo, tom e orientações importantes para o atendimento.",
    mark: "01",
  },
  {
    label: "Conhecimento",
    title: "Adicione materiais ou produtos",
    body: "PDF, DOCX, TXT, Markdown, notas e produtos com foto real.",
    mark: "02",
  },
  {
    label: "Qualificação",
    title: "Defina até três perguntas",
    body: "O agente pergunta uma coisa por vez e respeita o contexto da conversa.",
    mark: "03",
  },
  {
    label: "Teste",
    title: "Teste por texto",
    body: "Faça perguntas reais antes de conectar o número do WhatsApp.",
    mark: "04",
  },
  {
    label: "WhatsApp",
    title: "Vincule um número brasileiro",
    body: "O painel guia o QR Code ou o código de pareamento disponível para sua conta.",
    mark: "05",
  },
];

const plans = [
  {
    name: "Essencial",
    price: "196,68",
    replies: "600 respostas de IA",
    knowledge: "10 arquivos · 25 MB",
    support: "Suporte em até 2 dias úteis",
    annual: "R$ 1.966,80 no anual",
  },
  {
    name: "Pro",
    price: "394,68",
    replies: "1.500 respostas de IA",
    knowledge: "50 arquivos · 100 MB",
    support: "Revisão de lançamento",
    annual: "R$ 3.946,80 no anual",
    featured: true,
  },
  {
    name: "Escala",
    price: "790,68",
    replies: "3.000 respostas de IA",
    knowledge: "100 arquivos · 250 MB",
    support: "Suporte prioritário",
    annual: "R$ 7.906,80 no anual",
  },
];

const faqs = [
  {
    question: "Como conecto o WhatsApp?",
    answer:
      "O painel mostra o método disponível para sua conta e guia cada etapa. A conexão atual usa QR Code ou código de pareamento, sem exigir programação. O número precisa ser brasileiro, estar sob controle da empresa e ser compatível com o método apresentado.",
  },
  {
    question: "Posso usar meu número atual?",
    answer:
      "Sim, desde que seja um número brasileiro sob controle da empresa e compatível com o método mostrado no painel. Para o piloto, recomendamos um número dedicado ao atendimento.",
  },
  {
    question: "O que a Umi entende?",
    answer:
      "O agente atende mensagens de texto, entende fotos e mensagens de voz OGG/Opus ou áudios MP3/MP4. Formatos não suportados ficam disponíveis para atendimento humano. As respostas automáticas são enviadas em texto e podem incluir fotos cadastradas do catálogo.",
  },
  {
    question: "Uma pessoa pode assumir a conversa?",
    answer:
      "Sim. O cliente pode escrever HUMANO ou o agente pode transferir a conversa quando faltar informação, houver urgência ou o assunto sair do escopo. A conversa entra na fila humana para o proprietário assumir.",
  },
  {
    question: "Quando começa o teste?",
    answer:
      "O período gratuito começa depois da conexão bem-sucedida do WhatsApp e termina em 14 dias ou 100 respostas de IA, o que acontecer primeiro. Não há cartão nem cobrança automática por excedente no piloto.",
  },
  {
    question: "A Umi faz pedidos, pagamentos ou agenda?",
    answer:
      "Ainda não. A Umi apresenta informações e produtos, qualifica o contato e transfere a conversa quando necessário. Carrinho, pedido, pagamento do cliente final, agenda, CRM e estoque integrado estão fora do piloto.",
  },
];

function Brand() {
  return (
    <span className={styles.brand} aria-label="Umi">
      <span className={styles.brandMark} aria-hidden="true" />
      <span>umi</span>
    </span>
  );
}

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

function ConversationRail() {
  return (
    <div className={styles.railShell} aria-label="Exemplo de uma conversa que passa da IA para uma pessoa">
      <div className={styles.railHeader}>
        <span className={styles.railStatus}><i /> conversa em teste</span>
        <span className={styles.railMeta}>uma pergunta por vez</span>
      </div>
      <div className={styles.railCanvas}>
        <svg className={styles.railSvg} viewBox="0 0 680 580" aria-hidden="true" focusable="false">
          <path className={styles.railShadow} d="M125 104C125 77 147 55 174 55h327c30 0 54 24 54 54v190c0 33-27 60-60 60H246c-68 0-123 55-123 123v32" />
          <path className={styles.railPath} d="M125 104C125 77 147 55 174 55h327c30 0 54 24 54 54v190c0 33-27 60-60 60H246c-68 0-123 55-123 123v32" />
          <path className={styles.railPathAccent} d="M123 424v40" />
          <circle className={styles.railDot} cx="125" cy="104" r="7" />
          <circle className={styles.railDot} cx="555" cy="159" r="7" />
          <circle className={styles.railDot} cx="123" cy="514" r="9" />
        </svg>

        <article className={`${styles.railCard} ${styles.railCustomer}`}>
          <span className={styles.railLabel}>cliente · 10:42</span>
          <p>Preciso consertar um vazamento na cozinha.</p>
        </article>

        <article className={`${styles.railCard} ${styles.railSource}`}>
          <span className={styles.railLabel}>fonte consultada</span>
          <strong>FAQ de atendimento</strong>
          <small>resposta apoiada no material do negócio</small>
        </article>

        <article className={`${styles.railCard} ${styles.railAgent}`}>
          <span className={styles.railLabel}>agente · resposta</span>
          <p>Posso encaminhar seu pedido. Em qual bairro será o atendimento?</p>
          <small><b /> qualificação · pergunta 1 de 3</small>
        </article>

        <article className={`${styles.railCard} ${styles.railHuman}`}>
          <span className={styles.railLabel}>fila humana</span>
          <strong>Cliente pediu uma pessoa</strong>
        <span className={styles.railTakeover}>Assumir conversa <Arrow /></span>
        </article>
      </div>
      <div className={styles.railFooter}>
        <span><i className={styles.greenDot} /> materiais do negócio</span>
        <span><i className={styles.yellowDot} /> informação coletada</span>
        <span><i className={styles.coralDot} /> controle humano</span>
      </div>
    </div>
  );
}

function CatalogPreview() {
  return (
    <div className={styles.catalogPreview} aria-label="Prévia do catálogo de produtos">
      <div className={styles.catalogTopline}>
        <span>catálogo da conta</span>
        <strong>3 opções na conversa</strong>
      </div>
      <div className={styles.catalogProducts}>
        <div className={styles.productCard}>
          <span className={`${styles.productPhoto} ${styles.productPhotoBlue}`} aria-hidden="true" />
          <span><strong>Serviço residencial</strong><small>A partir de R$ 180</small></span>
        </div>
        <div className={styles.productCard}>
          <span className={`${styles.productPhoto} ${styles.productPhotoCoral}`} aria-hidden="true" />
          <span><strong>Visita técnica</strong><small>Disponível · R$ 90</small></span>
        </div>
        <div className={styles.productCard}>
          <span className={`${styles.productPhoto} ${styles.productPhotoYellow}`} aria-hidden="true" />
          <span><strong>Plano completo</strong><small>Consultar detalhes</small></span>
        </div>
      </div>
      <p>Fotos reais e dados cadastrados por você. Sem estoque ou pagamento integrado.</p>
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
        description:
          "Agente de IA para WhatsApp que consulta materiais do negócio, qualifica conversas, apresenta produtos com fotos cadastradas e transfere casos para uma pessoa.",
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
            <a href="#na-conversa">Na conversa</a>
            <a href="#catalogo">Catálogo</a>
            <a href="#planos">Planos</a>
          </div>
          <div className={styles.navActions}>
            <Link href="/login" className={styles.loginLink}>Entrar</Link>
            <Link href="/login" className={styles.navCta}>Participar do piloto <Arrow /></Link>
          </div>
          <details className={styles.mobileMenu}>
            <summary aria-label="Abrir menu"><span /><span /><span /></summary>
            <div className={styles.mobileMenuPanel}>
              <a href="#como-funciona">Como funciona</a>
              <a href="#na-conversa">Na conversa</a>
              <a href="#catalogo">Catálogo</a>
              <a href="#planos">Planos</a>
              <Link href="/login">Entrar</Link>
            </div>
          </details>
        </nav>
      </header>

      <section className={styles.hero} aria-labelledby="hero-title">
        <div className={styles.heroGrid}>
          <div className={styles.heroCopy}>
            <span className={styles.eyebrow}><i className={styles.signalDot} /> Piloto assistido · pequenas empresas brasileiras</span>
            <h1 id="hero-title">A Umi responde primeiro. <em>Você assume</em> quando a conversa pede uma pessoa.</h1>
            <p className={styles.heroLead}>Configure um agente com as informações, os documentos e os produtos do seu negócio. Ele responde em texto, entende fotos e áudios compatíveis, faz perguntas curtas e coloca os casos certos na fila humana.</p>
            <div className={styles.heroActions}>
              <Link href="/login" className={styles.primaryCta}>Participar do piloto <Arrow /></Link>
              <a href="#na-conversa" className={styles.secondaryCta}>Ver a conversa por dentro <span aria-hidden="true">↓</span></a>
            </div>
            <div className={styles.heroFacts}>
              <span><b>01</b> proprietário por conta</span>
              <span><b>01</b> agente e número brasileiro</span>
              <span><b>24h</b> conteúdo recente retido</span>
            </div>
          </div>
          <div className={styles.heroVisual}>
            <ConversationRail />
          </div>
        </div>
        <div className={styles.heroNote}><span>uma operação menor, não uma promessa maior</span><span>sem programação · com controle humano</span></div>
      </section>

      <section className={styles.audience} aria-label="Empresas que podem participar do piloto">
        <span>Para quem recebe perguntas repetidas no WhatsApp</span>
        <div><b>moda e varejo</b><b>estética não médica</b><b>educação</b><b>imobiliárias</b><b>manutenção</b></div>
      </section>

      <section className={styles.section} id="como-funciona" aria-labelledby="setup-title">
        <div className={styles.sectionIntro}>
          <span className={styles.eyebrow}>Do primeiro contexto à primeira conversa</span>
          <h2 id="setup-title">Configure em <em>cinco passos.</em></h2>
          <p>O caminho é guiado para você testar o atendimento antes de colocar um número real em operação.</p>
        </div>
        <div className={styles.stepsGrid}>
          {setupSteps.map((step) => (
            <article className={styles.stepCard} key={step.mark}>
              <div className={styles.stepTopline}><span>{step.mark}</span><small>{step.label}</small></div>
              <div className={styles.stepMark} aria-hidden="true">{step.mark}</div>
              <h3>{step.title}</h3>
              <p>{step.body}</p>
            </article>
          ))}
        </div>
        <p className={styles.sectionFootnote}><span>i</span> O teste gratuito começa somente depois da conexão bem-sucedida do WhatsApp.</p>
      </section>

      <section className={styles.conversationSection} id="na-conversa" aria-labelledby="conversation-title">
        <div className={styles.conversationCopy}>
          <span className={styles.eyebrow}>Na conversa</span>
          <h2 id="conversation-title">A IA cuida da primeira resposta. <em>O limite fica visível.</em></h2>
          <p>O agente consulta o que você cadastrou, faz até três perguntas de qualificação e não precisa fingir que sabe tudo. Quando falta contexto, o controle passa para você.</p>
          <div className={styles.featureRows}>
            <div><span className={styles.rowIcon}>↳</span><p><strong>Consulta o negócio</strong><small>Materiais e produtos cadastrados orientam os fatos da resposta.</small></p></div>
            <div><span className={styles.rowIcon}>?</span><p><strong>Qualifica sem formulário</strong><small>Uma pergunta por vez, dentro do assunto que o cliente trouxe.</small></p></div>
            <div><span className={`${styles.rowIcon} ${styles.rowIconCoral}`}>↗</span><p><strong>Entrega para uma pessoa</strong><small>Pedido de HUMANO, urgência ou falta de informação levam à fila humana.</small></p></div>
          </div>
        </div>
        <div className={styles.decisionCard} aria-label="Estados de uma conversa">
          <span className={styles.decisionStamp}>CONTROLE VISÍVEL</span>
          <div className={styles.decisionLine}><span className={styles.decisionNode}>01</span><div><small>entrada</small><strong>Pergunta real do cliente</strong></div></div>
          <div className={styles.decisionConnector} />
          <div className={styles.decisionLine}><span className={`${styles.decisionNode} ${styles.decisionNodeYellow}`}>02</span><div><small>contexto</small><strong>Fonte + informação coletada</strong></div></div>
          <div className={styles.decisionConnector} />
          <div className={styles.decisionLine}><span className={`${styles.decisionNode} ${styles.decisionNodeCoral}`}>03</span><div><small>quando precisa</small><strong>Conversa na fila humana</strong></div></div>
          <div className={styles.decisionFooter}><span>sem substituir decisão humana</span><span>HUMANO funciona como atalho</span></div>
        </div>
      </section>

      <section className={styles.catalogSection} id="catalogo" aria-labelledby="catalog-title">
        <div className={styles.catalogCopy}>
          <span className={styles.eyebrow}>Produtos com foto e preço</span>
          <h2 id="catalog-title">A foto vem do seu catálogo. <em>O contexto vem do cliente.</em></h2>
          <p>Cadastre produtos com foto real, nome, preço, opções e disponibilidade. A Umi pode apresentar até três itens usando os dados mantidos por você.</p>
          <Link className={styles.textCta} href="/catalogo-whatsapp">Conhecer o catálogo da Umi <Arrow /></Link>
          <small className={styles.boundaryNote}>Não é catálogo nativo do WhatsApp. O piloto não inclui carrinho, pedido, pagamento ou estoque integrado.</small>
        </div>
        <CatalogPreview />
      </section>

      <section className={styles.scopeSection} aria-labelledby="scope-title">
        <div className={styles.scopeHeading}><span className={styles.eyebrow}>Escopo do piloto</span><h2 id="scope-title">Comece pequeno. <em>Veja o que acontece.</em></h2></div>
        <div className={styles.scopeGrid}>
          <article><span className={styles.scopeNumber}>inclui</span><h3>O essencial para a primeira resposta</h3><ul><li>Um proprietário, agente e número</li><li>Conhecimento e catálogo da empresa</li><li>Até três perguntas de qualificação</li><li>Fila humana e respostas manuais</li></ul></article>
          <article className={styles.scopeExcludes}><span className={styles.scopeNumber}>ainda não</span><h3>O que não prometemos no piloto</h3><ul><li>Múltiplos usuários ou números</li><li>CRM, agenda ou campanhas</li><li>Pedidos e pagamentos do cliente</li><li>Áudio de resposta ou estoque integrado</li></ul></article>
        </div>
      </section>

      <section className={styles.pricingSection} id="planos" aria-labelledby="pricing-title">
        <div className={styles.pricingIntro}><span className={styles.eyebrow}>Planos do piloto</span><h2 id="pricing-title">Uma franquia clara para <em>começar sem surpresa.</em></h2><p>Todos os planos incluem um agente, um número, central de conversas, qualificação e transferência para atendimento humano.</p></div>
        <div className={styles.planList}>
          {plans.map((plan) => (
            <article className={`${styles.planRow} ${plan.featured ? styles.planFeatured : ""}`} key={plan.name}>
              <div className={styles.planTitle}><span>{plan.name}</span>{plan.featured ? <small>mais espaço para aprender</small> : null}</div>
              <div className={styles.planPrice}><small>R$</small><strong>{plan.price}</strong><span>/mês</span></div>
              <div className={styles.planDetails}><span>{plan.replies}</span><span>{plan.knowledge}</span><span>{plan.support}</span><span>{plan.annual}</span></div>
              <Link href="/login" className={plan.featured ? styles.planCtaPrimary : styles.planCta}>Participar <Arrow /></Link>
            </article>
          ))}
        </div>
        <p className={styles.pricingNote}>Teste por 14 dias ou 100 respostas depois da conexão. Sem cartão e sem cobrança automática por excedente. Custos variáveis do método de conexão, quando existirem, são informados na contratação.</p>
        <Link className={styles.textCta} href="/precos">Ver detalhes de planos e suporte <Arrow /></Link>
      </section>

      <section className={styles.faqSection} id="duvidas" aria-labelledby="faq-title">
        <div className={styles.faqIntro}><span className={styles.eyebrow}>Antes de conectar</span><h2 id="faq-title">Perguntas que merecem uma resposta <em>direta.</em></h2><p>Se a sua dúvida não estiver aqui, ela entra na conversa do piloto.</p></div>
        <div className={styles.faqList}>
          {faqs.map((faq) => <details key={faq.question}><summary>{faq.question}<span aria-hidden="true">+</span></summary><p>{faq.answer}</p></details>)}
        </div>
      </section>

      <section className={styles.finalCta} aria-labelledby="final-title">
        <div className={styles.finalOrb} aria-hidden="true"><span>u</span></div>
        <span className={styles.eyebrow}>Próxima conversa</span>
        <h2 id="final-title">Traga uma dúvida real do seu negócio.</h2>
        <p>O piloto começa configurando uma resposta que você já conhece e quer deixar mais fácil de atender.</p>
        <Link href="/login" className={styles.primaryCta}>Participar do piloto <Arrow /></Link>
      </section>

      <footer className={styles.footer}>
        <Link href="/" className={styles.brandLink} aria-label="Umi, página inicial"><Brand /></Link>
        <div className={styles.footerLinks}><Link href="/agente-ia-whatsapp">Produto</Link><Link href="/catalogo-whatsapp">Catálogo</Link><Link href="/precos">Preços</Link><Link href="/privacidade">Privacidade</Link><Link href="/termos">Termos</Link><Link href="/dpa">DPA</Link><Link href="/suporte">Suporte</Link></div>
        <span>© 2026 Umi</span>
      </footer>

      <script type="application/ld+json">{JSON.stringify(schema)}</script>
    </main>
  );
}
