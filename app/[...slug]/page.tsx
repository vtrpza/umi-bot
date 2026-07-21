import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageMetadata, PublicPage, type PublicPageData } from "../_components/public-page";

const pages: Record<string, PublicPageData> = {
  precos: {
    path: "/precos",
    eyebrow: "Preços transparentes",
    title: "Preços do agente de IA para WhatsApp",
    description: "Um agente, um número e uma franquia clara de respostas. Sem uso ilimitado escondido e sem cobrança automática por excedente.",
    sections: [
      { title: "O que todos os planos incluem", body: "Inbox mobile, base de conhecimento, até três perguntas de qualificação e handoff humano.", points: ["Um proprietário, workspace, agente e número", "Mensagens de texto pela API oficial", "Suporte de segunda a sexta, 9h–18h BRT"] },
      { title: "Como funciona o teste", body: "O teste começa somente após a conexão bem-sucedida do WhatsApp e termina em 14 dias ou 100 respostas, o que ocorrer primeiro." },
      { title: "Limites sem surpresa", body: "A Umi avisa em 80% e 100% da franquia. No limite, novas respostas automáticas pausam e a conversa pode seguir com uma pessoa." },
      { title: "Setup assistido opcional", body: "A implantação acompanhada custa R$ 490. Para os dez primeiros pilotos, o setup é gratuito em troca de feedback; depoimentos só são publicados com consentimento." },
    ],
    faqs: [
      { question: "As tarifas da Meta estão incluídas?", answer: "Não. Tarifas da Meta, quando aplicáveis, são cobradas separadamente e podem variar por categoria e destino." },
      { question: "Existe cobrança automática por excedente?", answer: "Não no MVP. Ao atingir a franquia, o agente pausa até o próximo ciclo ou upgrade." },
      { question: "Posso cancelar?", answer: "Sim. O cancelamento impede novas cobranças e mantém o acesso até o fim do período já pago." },
    ],
    cta: "Comece sem cartão e escolha um plano depois de testar.",
  },
  "agente-ia-whatsapp": {
    path: "/agente-ia-whatsapp",
    eyebrow: "Agente de IA para WhatsApp",
    title: "Agente de IA para WhatsApp: como funciona",
    description: "A Umi aprende com os materiais da sua empresa, responde dúvidas, qualifica oportunidades e chama uma pessoa quando necessário.",
    sections: [
      { title: "Respostas apoiadas em conhecimento", body: "PDFs, DOCX, TXT, Markdown e notas da empresa viram uma base consultável. Se faltar informação confiável, o agente não deve inventar." },
      { title: "Qualificação dentro da conversa", body: "Defina até três perguntas importantes. A Umi pergunta uma por vez e registra um resumo para a equipe." },
      { title: "Handoff humano claro", body: "O cliente pode digitar HUMANO. A equipe também pode assumir, responder e devolver a conversa ao agente pela inbox." },
    ],
    faqs: [
      { question: "Preciso programar?", answer: "Não. Identidade, documentos, perguntas, teste e conexão são configurados em uma jornada guiada." },
      { question: "A IA pode responder qualquer coisa?", answer: "Não. A empresa define fontes e limites, e situações sem segurança devem ser transferidas para uma pessoa." },
    ],
  },
  "chatbot-whatsapp": {
    path: "/chatbot-whatsapp",
    eyebrow: "Chatbot sem fluxos complicados",
    title: "Chatbot para WhatsApp sem código",
    description: "Troque árvores de decisão extensas por um agente guiado pelo conhecimento e pelas regras do seu negócio, mantendo o controle humano.",
    sections: [
      { title: "Chatbot tradicional", body: "Funciona bem para menus e caminhos previsíveis, mas exige manutenção quando perguntas reais não seguem o fluxo desenhado." },
      { title: "Agente de IA da Umi", body: "Interpreta a pergunta, consulta fontes aprovadas e conduz uma qualificação curta antes de responder ou transferir." },
      { title: "O que continua determinístico", body: "Franquia, janela de atendimento, opt-out, handoff e permissões são regras da aplicação, não decisões livres do modelo." },
    ],
    faqs: [
      { question: "A Umi substitui minha equipe?", answer: "Não. Ela cuida da primeira resposta e da qualificação; exceções e oportunidades importantes seguem para uma pessoa." },
      { question: "Posso testar antes de publicar?", answer: "Sim. O onboarding inclui uma conversa de teste antes da conexão do WhatsApp." },
    ],
  },
  "whatsapp-api-oficial": {
    path: "/whatsapp-api-oficial",
    eyebrow: "Integração Meta",
    title: "API oficial do WhatsApp para empresas",
    description: "A Umi usa a WhatsApp Cloud API e a conexão segura da Meta. Não usamos QR code, espelhamento do WhatsApp Web ou integrações não oficiais.",
    sections: [
      { title: "Conexão segura", body: "A Meta abre o fluxo de autorização para uma conta e um número elegíveis. A senha do WhatsApp não é entregue à Umi." },
      { title: "Janela de 24 horas", body: "Após uma mensagem do cliente, respostas livres são permitidas durante a janela de atendimento. Fora dela, a plataforma exige modelos aprovados quando aplicável." },
      { title: "Coexistence depende da Meta", body: "Algumas contas podem manter o WhatsApp Business App junto da API oficial. A elegibilidade é decidida pela Meta e não é prometida universalmente." },
    ],
    faqs: [
      { question: "Posso conectar meu número atual?", answer: "Talvez. A possibilidade depende da elegibilidade, migração e recursos disponibilizados pela Meta para sua conta." },
      { question: "As tarifas da Meta fazem parte da Umi?", answer: "Não. Quando aplicáveis, elas são cobradas separadamente conforme a precificação vigente da Meta." },
    ],
  },
  "para/servicos": {
    path: "/para/servicos",
    eyebrow: "Para pequenas empresas de serviços",
    title: "IA no WhatsApp para empresas de serviços",
    description: "Responda mais rápido, descubra o que o cliente precisa e entregue à equipe uma conversa já contextualizada.",
    sections: [
      { title: "Quem aproveita melhor", body: "Empresas com 2–20 pessoas, um número principal e leads chegando de Google, Instagram ou anúncios Click-to-WhatsApp.", points: ["Beleza e estética não médica", "Educação e autoescolas", "Imobiliárias e manutenção residencial", "Serviços profissionais não regulados"] },
      { title: "O trabalho da Umi", body: "Responder dúvidas frequentes, coletar até três informações relevantes e chamar a equipe somente quando houver oportunidade ou exceção." },
      { title: "Limites do primeiro MVP", body: "Texto, um número e um agente. Agenda, CRM, campanhas, voz, mídia e cobrança do cliente final não fazem parte desta versão." },
    ],
    faqs: [
      { question: "A Umi é indicada para aconselhamento clínico, jurídico ou financeiro?", answer: "Não no MVP. O piloto exclui atividades reguladas ou de alto risco que dependem de aconselhamento especializado." },
      { question: "Quantas pessoas podem usar?", answer: "O MVP tem um proprietário por workspace. Multiusuário entra apenas depois da validação do piloto." },
    ],
  },
  termos: {
    path: "/termos",
    eyebrow: "Documento legal",
    title: "Termos de Uso",
    description: "Minuta para piloto, sujeita à validação jurídica. Condições essenciais para o uso da Umi durante o piloto assistido. Versão de 21 de julho de 2026.",
    legal: true,
    draft: true,
    sections: [
      { title: "Serviço contratado", body: "A Umi fornece software para configurar um agente de IA e operar atendimento textual por uma integração oficial do WhatsApp. Recursos, limites e suporte seguem o plano contratado." },
      { title: "Responsabilidades do cliente", body: "O cliente responde pela legalidade de seus conteúdos, opt-ins, instruções, atendimento humano e uso do WhatsApp conforme regras da Meta e legislação aplicável." },
      { title: "IA e disponibilidade", body: "Respostas podem conter erros e devem ser supervisionadas. Não há garantia de resultado comercial. O piloto possui meta interna de disponibilidade, sem SLA financeiro." },
      { title: "Pagamento e cancelamento", body: "O teste não exige cartão. Planos pagos, renovação, cancelamento e reembolso seguem a oferta aceita no checkout e os direitos obrigatórios do consumidor." },
      { title: "Suspensão e encerramento", body: "Uso abusivo, ilegal ou que ameace segurança pode ser suspenso. Após cancelamento, o workspace fica disponível para exportação por 30 dias antes da exclusão programada." },
    ],
  },
  privacidade: {
    path: "/privacidade",
    eyebrow: "Privacidade e cookies",
    title: "Aviso de Privacidade",
    description: "Minuta para piloto, sujeita à validação jurídica. Como a Umi trata cadastro, cobrança, suporte e conversas. Versão de 21 de julho de 2026.",
    legal: true,
    draft: true,
    sections: [
      { title: "Papéis e finalidades", body: "A empresa cliente controla os dados de suas conversas; a Umi os opera para prestar o serviço. A Umi controla dados de cadastro, cobrança, suporte, segurança e obrigações legais." },
      { title: "Dados e fornecedores", body: "Tratamos conta, configuração, mensagens, uso e cobrança. Cloudflare hospeda a aplicação, OpenAI processa respostas, Meta transporta mensagens e Asaas processa a assinatura." },
      { title: "Retenção", body: "Conteúdo bruto de conversa é programado para expirar em 24 horas, leads estruturados em 12 meses e logs técnicos redigidos em sete dias. Backups seguem janela operacional de até 30 dias." },
      { title: "Direitos e solicitações", body: "Titulares podem solicitar confirmação, acesso, correção, portabilidade e exclusão quando aplicável. O cliente responde primeiro por solicitações relativas às suas conversas; a Umi o auxilia como operadora." },
      { title: "Cookies e segurança", body: "Usamos cookies essenciais de sessão e analytics sem cookies publicitários. Empregamos controles de acesso, redaction de logs, segregação por workspace e rotação de segredos." },
    ],
  },
  dpa: {
    path: "/dpa",
    eyebrow: "Tratamento de dados",
    title: "Acordo de Processamento de Dados (DPA)",
    description: "Minuta para piloto, sujeita à validação jurídica. Termos básicos de operador e controlador aplicáveis ao tratamento de conversas.",
    legal: true,
    draft: true,
    sections: [
      { title: "Instruções do controlador", body: "A Umi trata dados de conversas apenas para prestar, proteger e dar suporte ao serviço conforme instruções documentadas do cliente e a legislação aplicável." },
      { title: "Confidencialidade e segurança", body: "Acesso é limitado a pessoas autorizadas. O serviço aplica isolamento por workspace, autenticação, gestão de segredos, registro técnico sem conteúdo e procedimentos de incidente." },
      { title: "Suboperadores", body: "Cloudflare, OpenAI, Meta e provedores estritamente necessários podem atuar no tratamento. Mudanças materiais serão informadas aos clientes do piloto." },
      { title: "Transferências e cooperação", body: "Transferências internacionais seguem os mecanismos aplicáveis. A Umi coopera com solicitações de titulares, auditorias razoáveis e comunicação de incidentes." },
      { title: "Término", body: "Com o encerramento, dados são devolvidos ou excluídos conforme o prazo de exportação, salvo retenção obrigatória por lei." },
    ],
  },
  suporte: {
    path: "/suporte",
    eyebrow: "Ajuda durante o piloto",
    title: "Suporte e status da Umi",
    description: "Canais, horários e prioridades de atendimento para clientes do piloto assistido.",
    legal: true,
    sections: [
      { title: "Como pedir ajuda", body: "Use o canal de suporte informado na contratação ou o acesso de ajuda dentro do painel. Nunca envie senhas, tokens, dados de cartão ou conteúdo sensível de clientes." },
      { title: "Horário", body: "Atendimento de segunda a sexta, das 9h às 18h no horário de Brasília, exceto feriados nacionais." },
      { title: "Prioridades", body: "Falha geral, risco de segurança ou envio incorreto recebem prioridade máxima. Dúvidas de configuração e melhorias seguem o prazo do plano." },
      { title: "Incidentes", body: "Em caso de comportamento inesperado, assuma a conversa pela inbox e pause o agente. A equipe Umi pode desativar a automação para preservar clientes e evidências." },
    ],
  },
};

type RouteProps = { params: Promise<{ slug: string[] }> };

function getPage(slug: string[]) {
  return pages[slug.join("/")];
}

export function generateStaticParams() {
  return Object.keys(pages).map((slug) => ({ slug: slug.split("/") }));
}

export async function generateMetadata({ params }: RouteProps): Promise<Metadata> {
  const page = getPage((await params).slug);
  return page ? pageMetadata(page) : {};
}

export default async function MarketingRoute({ params }: RouteProps) {
  const page = getPage((await params).slug);
  if (!page) notFound();

  return (
    <PublicPage page={page}>
      {page.path === "/precos" ? <section className="pricing-grid pricing-grid-page" aria-label="Planos Umi">
        <article><span className="plan-name">Essencial</span><h3><small>R$</small>149<em>/mês</em></h3><p>600 respostas de IA</p><ul><li>10 arquivos · 25 MB</li><li>Suporte em até 2 dias úteis</li><li>Anual: R$ 1.490</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
        <article className="plan-featured"><span className="plan-badge">Mais escolhido</span><span className="plan-name">Pro</span><h3><small>R$</small>299<em>/mês</em></h3><p>1.500 respostas de IA</p><ul><li>50 arquivos · 100 MB</li><li>Revisão de lançamento</li><li>Anual: R$ 2.990</li></ul><Link className="button button-primary" href="/login">Começar grátis</Link></article>
        <article><span className="plan-name">Escala</span><h3><small>R$</small>599<em>/mês</em></h3><p>3.000 respostas de IA</p><ul><li>100 arquivos · 250 MB</li><li>Suporte prioritário</li><li>Anual: R$ 5.990</li></ul><Link className="button button-secondary" href="/login">Começar grátis</Link></article>
      </section> : null}
    </PublicPage>
  );
}
