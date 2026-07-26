import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { pageMetadata, PublicPage, type PublicPageData } from "../_components/public-page";

const pages: Record<string, PublicPageData> = {
  precos: {
    path: "/precos",
    eyebrow: "Preços transparentes",
    title: "Preços do agente de IA para WhatsApp",
    description: "Um agente, um número e uma franquia clara de respostas. Sem uso ilimitado escondido e sem cobrança automática por excedente.",
    sections: [
      { title: "O que todos os planos incluem", body: "Central de conversas, materiais da empresa, catálogo, até três perguntas antes de chamar sua equipe e atendimento humano.", points: ["Um proprietário, agente e número", "Texto, fotos cadastradas e mensagens de áudio compatíveis", "Suporte de segunda a sexta, 9h–18h BRT"] },
      { title: "Como funciona o período gratuito", body: "O período gratuito começa somente após a conexão bem-sucedida do WhatsApp e termina em 14 dias ou 100 respostas de IA, o que ocorrer primeiro." },
      { title: "Limites sem surpresa", body: "A Umi avisa em 80% e 100% da franquia. No limite, novas respostas automáticas pausam e a conversa pode seguir com uma pessoa." },
      { title: "Setup assistido opcional", body: "A implantação acompanhada custa R$ 490. Para os dez primeiros pilotos, o setup é gratuito em troca de feedback; depoimentos só são publicados com consentimento." },
    ],
    faqs: [
      { question: "Existem tarifas adicionais por mensagem?", answer: "A Umi informa no fluxo comercial quando o método de conexão escolhido tiver tarifas variáveis além do plano." },
      { question: "Existe cobrança automática por excedente?", answer: "Não no MVP. Ao atingir a franquia, o agente pausa até o próximo ciclo ou upgrade." },
      { question: "Posso cancelar?", answer: "Sim. O cancelamento impede novas cobranças e mantém o acesso até o fim do período já pago." },
    ],
    cta: "Comece sem cartão e escolha um plano depois de testar.",
  },
  "catalogo-whatsapp": {
    path: "/catalogo-whatsapp",
    eyebrow: "Produtos com foto no WhatsApp",
    title: "Mostre produtos com foto e preço pelo WhatsApp",
    description: "A Umi entende textos, imagens, mensagens de voz e áudios compatíveis, consulta os dados do catálogo e responde com fotos reais e informações cadastradas pela empresa.",
    sections: [
      { title: "O cliente mostra ou explica o que procura", body: "A pessoa pode escrever, mandar um áudio ou enviar uma imagem. A Umi usa esse contexto junto dos nomes e descrições cadastrados para orientar a conversa." },
      { title: "Fotos e preços vêm do seu cadastro", body: "A Umi envia as fotos reais cadastradas e relê nome, preço, opções e disponibilidade informados por você antes de apresentar um item." },
      { title: "A pessoa continua no controle", body: "A Umi responde em texto, pode apresentar fotos do catálogo e coloca a conversa na fila humana quando o cliente pede ou o contexto não é suficiente." },
      { title: "Escopo claro do MVP", body: "A Umi ajuda a descobrir e apresentar produtos, mas não cria imagens, não mantém carrinho, não recebe pagamentos do consumidor e não sincroniza estoque com ERP." },
    ],
    faqs: [
      { question: "A Umi identifica exatamente um produto pela foto?", answer: "Não promete identificação exata. A imagem ajuda a entender o pedido, mas a apresentação usa nomes, descrições e dados cadastrados pela empresa. Preço e disponibilidade não são verificados em estoque externo." },
      { question: "As imagens enviadas são geradas por IA?", answer: "Não. A Umi envia as fotos reais cadastradas pela empresa para cada produto." },
      { question: "Quais formatos de áudio são entendidos?", answer: "Mensagens de voz OGG/Opus e áudios MP3/MP4 são processados. AAC/AMR permanecem disponíveis na inbox e são encaminhados para uma pessoa no MVP." },
      { question: "O cliente consegue comprar e pagar pela conversa?", answer: "Não no MVP. A Umi apresenta opções e chama uma pessoa quando necessário; carrinho, pedido, pagamento do consumidor e integração com ERP ficam fora desta versão." },
    ],
    cta: "Cadastre seu catálogo e transforme perguntas em opções concretas.",
  },
  "agente-ia-whatsapp": {
    path: "/agente-ia-whatsapp",
    eyebrow: "Agente de IA para WhatsApp",
    title: "Agente de IA para WhatsApp: como funciona",
    description: "A Umi aprende com os materiais da sua empresa, responde dúvidas, qualifica oportunidades e chama uma pessoa quando necessário.",
    sections: [
      { title: "Respostas apoiadas em conhecimento", body: "PDFs, DOCX, TXT, Markdown e notas da empresa viram uma base consultável. O agente é configurado para pedir contexto ou transferir quando falta informação confiável." },
      { title: "Perguntas dentro da conversa", body: "Defina até três perguntas importantes. A Umi pergunta uma por vez e registra um resumo para a equipe." },
      { title: "Transferência humana clara", body: "O cliente pode digitar HUMANO. O proprietário da conta pode assumir, responder e devolver a conversa ao agente pela central de conversas." },
    ],
    faqs: [
      { question: "Preciso programar?", answer: "Não. Você conta como atende, adiciona uma informação ou produto e faz uma pergunta de teste. A conexão do WhatsApp vem depois." },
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
      { title: "Agente de IA da Umi", body: "Interpreta a pergunta, consulta os materiais cadastrados e faz poucas perguntas importantes antes de responder ou chamar uma pessoa." },
      { title: "O que continua sob controle", body: "Limites de envio, pedidos para parar mensagens, atendimento humano e permissões seguem regras fixas da Umi." },
    ],
    faqs: [
      { question: "A Umi substitui uma pessoa?", answer: "Não. Ela cuida da primeira resposta e de algumas perguntas importantes; exceções, urgências e oportunidades seguem para você assumir." },
      { question: "Posso testar antes de publicar?", answer: "Sim. O onboarding inclui uma conversa de teste antes da conexão do WhatsApp." },
    ],
  },
  whatsapp: {
    path: "/whatsapp",
    eyebrow: "Conexão do WhatsApp",
    title: "Conecte o WhatsApp da sua empresa à Umi",
    description: "O painel apresenta o método de conexão disponível e guia a configuração do número usado no atendimento.",
    sections: [
      { title: "Conexão guiada", body: "A Umi mostra as instruções no painel e não solicita sua senha do WhatsApp." },
      { title: "Janela de 24 horas", body: "Após uma mensagem do cliente, respostas de atendimento são enviadas dentro da janela de 24 horas." },
      { title: "Controle humano", body: "O proprietário acompanha a central de conversas, assume uma conversa quando necessário e pode desconectar o número a qualquer momento." },
    ],
    faqs: [
      { question: "Posso conectar meu número atual?", answer: "Sim, desde que seja um número brasileiro sob controle da empresa e compatível com o método mostrado no painel." },
      { question: "O que acontece ao desconectar?", answer: "As respostas automáticas são pausadas e as demais empresas conectadas à Umi não são afetadas." },
    ],
  },
  "para/servicos": {
    path: "/para/servicos",
    eyebrow: "Para pequenas empresas de serviços",
    title: "IA no WhatsApp para empresas de serviços",
    description: "Responda mais rápido, descubra o que o cliente precisa e entregue à equipe uma conversa já contextualizada.",
    sections: [
      { title: "Quem aproveita melhor", body: "Empresas com 2–20 pessoas, um número principal e leads chegando de Google, Instagram ou anúncios Click-to-WhatsApp.", points: ["Beleza e estética não médica", "Educação e autoescolas", "Imobiliárias e manutenção residencial", "Serviços profissionais não regulados"] },
      { title: "O trabalho da Umi", body: "Responder dúvidas frequentes, coletar até três informações relevantes e colocar a conversa na fila humana quando houver oportunidade ou exceção." },
      { title: "Limites do primeiro MVP", body: "Um número e um agente, com texto, fotos cadastradas, entendimento de mídia compatível e catálogo. Agenda, CRM, campanhas, carrinho, pagamento do cliente final, ERP e geração de imagens não fazem parte desta versão." },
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
      { title: "Serviço contratado", body: "A Umi fornece software para configurar um agente de IA e operar atendimento pelo WhatsApp usando o método de conexão apresentado no painel. Recursos, limites e suporte seguem o plano contratado." },
      { title: "Responsabilidades do cliente", body: "O cliente responde pela legalidade de seus conteúdos, opt-ins, instruções, atendimento humano e uso do WhatsApp conforme as regras aplicáveis." },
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
      { title: "Dados e fornecedores", body: "Tratamos conta, configuração, catálogo e fotos cadastradas, mensagens de texto, imagens, áudios e transcrições, uso e cobrança. Cloudflare hospeda a aplicação, OpenAI processa recursos de IA, o WhatsApp transporta mensagens e o Asaas processa a assinatura." },
      { title: "Retenção", body: "Texto, imagens, áudios e transcrições de conversa são programados para expirar em 24 horas. Fotos do catálogo permanecem até o produto ou a conta ser excluído; leads estruturados ficam por 12 meses, logs técnicos por sete dias e backups por até 30 dias." },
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
      { title: "Suboperadores", body: "Cloudflare, OpenAI, WhatsApp, Asaas e provedores estritamente necessários podem atuar no tratamento. Mudanças materiais serão informadas aos clientes." },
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
  const slug = (await params).slug;
  if (slug.join("/") === "whatsapp-api-oficial") redirect("/whatsapp");
  const page = getPage(slug);
  if (!page) notFound();

  return (
    <PublicPage page={page}>
       {page.path === "/precos" ? <section className="pricing-grid pricing-grid-page" aria-label="Planos Umi">
         <article><span className="plan-name">Essencial</span><h3><small>R$</small>196,68<em>/mês</em></h3><p>600 respostas de IA</p><ul><li>10 arquivos · 25 MB</li><li>Suporte em até 2 dias úteis</li><li>Anual: R$ 1.966,80</li></ul><Link className="button button-secondary" href="/login">Criar meu chatbot</Link></article>
         <article className="plan-featured"><span className="plan-name">Pro</span><h3><small>R$</small>394,68<em>/mês</em></h3><p>1.500 respostas de IA</p><ul><li>50 arquivos · 100 MB</li><li>Revisão de lançamento</li><li>Anual: R$ 3.946,80</li></ul><Link className="button button-primary" href="/login">Criar meu chatbot</Link></article>
         <article><span className="plan-name">Escala</span><h3><small>R$</small>790,68<em>/mês</em></h3><p>3.000 respostas de IA</p><ul><li>100 arquivos · 250 MB</li><li>Suporte prioritário</li><li>Anual: R$ 7.906,80</li></ul><Link className="button button-secondary" href="/login">Criar meu chatbot</Link></article>
      </section> : null}
    </PublicPage>
  );
}
