# Umi — plano de negócio e lançamento do MVP

Estado deste documento: plano operacional do piloto. Preços de terceiros, regras fiscais e aprovações regulatórias devem ser revalidados antes da abertura pública.

## Tese do produto

Umi é o agente de IA para WhatsApp que aprende com o negócio, entende textos, imagens, mensagens de voz e áudios compatíveis, apresenta produtos com fotos e dados cadastrados, qualifica clientes e coloca a conversa na fila humana quando necessário. A configuração é guiada pelo celular, sem programação e sem editor de fluxos.

O cliente inicial é uma empresa brasileira de serviços ou comércio com 2–20 colaboradores, um número principal, 100–3.000 contatos mensais e ticket médio acima de aproximadamente R$ 150. As primeiras verticais são moda e varejo com catálogo, beleza e estética não médica, educação e autoescolas, imobiliárias, manutenção residencial e serviços profissionais não regulados.

Saúde clínica, aconselhamento jurídico ou financeiro, crédito, emprego, menores, emergência, política e apostas ficam fora do piloto. O produto também não inclui CRM completo, agenda, campanhas, disparos, carrinho, pedido, pagamento do consumidor final, ERP, sincronização automática de estoque ou geração de imagens.

## Posição competitiva

| Referência pública | Sinal de mercado | Resposta da Umi |
|---|---|---|
| [Manychat](https://manychat.com/pricing) | automação acessível, IA vendida como adicional | incluir IA e reduzir complexidade |
| [Blip Go](https://www.blip.ai/blip-go/) | plano principal na faixa de R$ 299 | concentrar valor no Pro |
| [BotConversa](https://botconversa.com.br/) | concorrência direta de entrada | diferenciar por conhecimento e handoff |
| [Weny](https://weny.com.br/) | espaço para maior volume | manter Escala simples e previsível |
| [Zenvia](https://zenvia.com/precos/) | custo inicial e módulos elevam complexidade | implantação guiada e preço transparente |

Preços acima são referências observadas em 21/07/2026 e não devem ser publicados como comparação sem nova verificação. “IA 24 horas” não é diferencial. A mensagem da Umi se apoia em respostas fundamentadas nos materiais da empresa, qualificação natural, handoff explícito e operação brasileira simples.

## Oferta e receita

| Plano | Mensal | Anual antecipado | Respostas de IA | Conhecimento | Suporte |
|---|---:|---:|---:|---:|---|
| Essencial | R$ 196,68 | R$ 1.966,80 | 600/mês | 10 arquivos, 25 MB | até 2 dias úteis |
| Pro | R$ 394,68 | R$ 3.946,80 | 1.500/mês | 50 arquivos, 100 MB | 1 dia útil e revisão de lançamento |
| Escala | R$ 790,68 | R$ 7.906,80 | 3.000/mês | 100 arquivos, 250 MB | alvo de 4 horas úteis |

Todos incluem um proprietário, agente, número, central de conversas, qualificação, transferência humana, entendimento de imagens, mensagens de voz e áudios compatíveis, catálogo e respostas com foto. O teste dura 14 dias ou 100 respostas, começa apenas após a conexão bem-sucedida do WhatsApp e não exige cartão.

Regras implementadas no produto:

- Aviso de uso no painel e pausa automática ao atingir a franquia; sem excedente automático.
- Quando o transporte Meta for usado, suas tarifas são separadas e de responsabilidade do cliente.
- Checkout hospedado Asaas; redirect nunca concede acesso.
- Cancelamento interrompe novas cobranças e preserva o período pago.
- Conta cancelada permanece 30 dias para exportação antes da limpeza operacional.
- Troca de plano recorrente fica assistida no MVP para impedir assinaturas paralelas.

Setup assistido opcional: R$ 490, gratuito para os dez primeiros pilotos. Mensal por cartão; anual antecipado por Pix ou cartão, conforme disponibilidade validada no Asaas.

## Economia unitária

Orçamento inicial por resposta textual: R$ 0,064, baseado no teto de 1.500 tokens de entrada, 300 de saída, uma busca em arquivo, câmbio interno de R$ 5,50/US$ e buffer de 2 vezes. Visão, transcrição e síntese de voz precisam ser medidos separadamente no piloto; hoje o D1 registra os tokens, ferramentas e custo estimado da resposta principal e audita o uso multimodal sem estimar seu custo.

| Plano | Franquia | Reserva de IA na franquia | Receita mensal | Margem antes de suporte, impostos e demais custos |
|---|---:|---:|---:|---:|
| Essencial | 600 | R$ 38,40 | R$ 196,68 | medir; alvo mínimo de contribuição: 55% |
| Pro | 1.500 | R$ 96,00 | R$ 394,68 | medir; alvo mínimo de contribuição: 55% |
| Escala | 3.000 | R$ 192,00 | R$ 790,68 | medir; alvo mínimo de contribuição: 55% |

Essa reserva não é uma previsão contábil. Recalcular mensalmente com uso real, câmbio, Asaas, Cloudflare, impostos, suporte e eventuais tarifas do transporte. Não reduzir modelo antes de uma avaliação de 50 casos manter pelo menos 95% da qualidade de referência, sem regressão de segurança.

## Aquisição e venda

O lançamento começa assistido; não há self-service público no primeiro ciclo.

1. Recrutar 5–10 empresas por rede do fundador, parceiros locais e pequenas agências.
2. Fazer a demonstração com FAQs e documentos reais do prospect, após aceite para o teste.
3. Oferecer setup gratuito em troca de feedback estruturado; depoimento só com consentimento.
4. Instrumentar ativação antes de comprar mídia.
5. Publicar conteúdo de intenção alta e aprender com Search Console; não gerar páginas em massa.

Não fazer prospecção automatizada por WhatsApp. A conversa comercial deve explicar elegibilidade do número, eventuais custos variáveis do transporte, limites de IA e responsabilidade do cliente por opt-in.

### Roteiro de demonstração

- Dor: “Quantos leads esperam ou repetem as mesmas perguntas no seu WhatsApp?”
- Prova: carregar uma FAQ do prospect e testar uma pergunta conhecida e uma fora da fonte.
- Catálogo: enviar uma foto ou um áudio e mostrar opções com fotos reais e preços confirmados.
- Controle: pedir `HUMANO`, assumir na inbox e devolver ao agente.
- Transparência: mostrar franquia, eventuais custos separados do transporte e limites do MVP.
- Próximo passo: conexão assistida de um número elegível e critério de sucesso de sete dias.

## Métricas do piloto

Metas dos primeiros 30 dias:

- 5 empresas conectadas e 3 pagantes.
- Pelo menos 60% dos cadastros assistidos chegando à conexão.
- Primeira resposta em menos de 30 minutos após a conexão.
- Contribuição medida acima de 55%.
- Menos de 10% das respostas corrigidas pelo proprietário.
- Zero vazamento entre workspaces, cobrança duplicada ou mensagem duplicada.

Eventos internos não podem conter mensagem, telefone ou documento:

| Evento | Momento | Propriedades permitidas |
|---|---|---|
| `account.registered` | workspace criado | origem agregada |
| `agent.test.completed` | teste concluído | sucesso, modelo |
| `whatsapp.connect.completed` | número conectado | ambiente, provider |
| `agent.first_response` | primeiro envio confirmado | nenhuma PII |
| `conversation.handoff` | handoff | código de motivo |
| `billing.checkout.created` | checkout criado | plano, ciclo |
| `billing.subscription.activated` | webhook confirmado | plano |

Relatório semanal mínimo: cadastros, conexão, tempo até valor, respostas, handoffs, correções, conversão paga, receita, custo OpenAI, contribuição, incidentes e cancelamentos.

## SEO e conteúdo

| Rota | Intenção | Próxima ação |
|---|---|---|
| `/` | agente de IA para WhatsApp | criar agente |
| `/precos` | preço de chatbot/IA | escolher plano |
| `/catalogo-whatsapp` | catálogo com IA, imagens e áudio | cadastrar produtos |
| `/agente-ia-whatsapp` | solução e funcionamento | iniciar teste |
| `/chatbot-whatsapp` | comparação genérica | entender diferença |
| `/whatsapp` | conexão e funcionamento | verificar elegibilidade |
| `/para/servicos` | ICP | iniciar teste |

Primeiros conteúdos: conexão do WhatsApp Business, custo de atendimento automatizado, chatbot versus agente e automação com handoff humano. Cada conteúdo deve responder uma intenção real observada; não criar centenas de páginas nem blog genérico antes de dados de busca.

## Plano de execução e responsáveis

| Frente | Entrega técnica | Dependência externa | Gate |
|---|---|---|---|
| Fundação | Worker único, D1, Auth, CI, isolamento tenant | domínio, Google OAuth | staging autenticado |
| Agente | onboarding persistente, conhecimento, moderação, quota | OpenAI production key | avaliação de 50 casos |
| WhatsApp | QR ou Embedded Signup, Container, webhook, Queue/DLQ, inbox | Workers Paid e, para Meta, Verification/App Review | inbound/outbound/handoff real |
| Cobrança | checkout, webhook, reconciliação, cancelamento | KYC e Asaas produção | matriz de estados aprovada |
| Legal | páginas-minuta, exportação, exclusão, retenção | jurídico e contador | documentos aprovados |
| Aquisição | landing, preços, SEO, analytics sem conteúdo | domínio, Search Console/Bing | funil mensurável |

## Go/no-go

Nenhum dado pessoal real entra no produto até existir evidência para todos os itens:

1. O transporte escolhido passou o aceite com dois números e workspaces isolados; Meta também exige App Review/Advanced Access.
2. Dois números brasileiros reais recebem, respondem, atualizam status e fazem handoff sem interferência cruzada.
3. Asaas sandbox e produção passaram confirmação, duplicidade, atraso, cancelamento e estorno.
4. Jurídico aprovou Termos, Privacidade, DPA, CDC/LGPD e transferência internacional.
5. Contador definiu CNPJ/CNAE, ISS/NFS-e, retenções e guarda fiscal.
6. Exportação, exclusão, restauração D1 e resposta a incidente foram ensaiadas.
7. A avaliação alcançou 90% de respostas corretas/fundamentadas, até 2% sem suporte e 100% dos handoffs obrigatórios.

Se qualquer item falhar, o beta público continua fechado e o piloto não avança para dados reais.
