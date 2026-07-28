# Umi — base de conhecimento para atendimento no WhatsApp

Atualizado em 22 de julho de 2026. Esta base descreve a oferta da Umi. Condições fora do que está escrito aqui devem ser confirmadas por uma pessoa da equipe.

## O que é a Umi

A Umi é um agente de IA para o WhatsApp de pequenas empresas brasileiras. Ela aprende com as informações, os documentos e o catálogo da empresa, entende textos, imagens, mensagens de voz e áudios compatíveis, qualifica oportunidades e chama uma pessoa quando necessário.

A configuração é guiada pelo celular, com código QR e sem construtor de fluxos. O proprietário acompanha as conversas em uma inbox e pode assumir ou devolver o atendimento ao agente quando quiser.

## Para quem é

A Umi foi criada inicialmente para empresas brasileiras de serviços e comércio que:

- têm de 2 a 20 colaboradores;
- usam um número principal de WhatsApp;
- recebem de 100 a 3.000 contatos por mês;
- recebem leads de Instagram, Google, indicação ou anúncios Click-to-WhatsApp;
- querem responder dúvidas repetidas e qualificar clientes antes do atendimento humano.


## O que está incluído

- Um proprietário, um agente de IA e um número de WhatsApp por conta.
- Conexão guiada do número de WhatsApp pelo painel.
- Atendimento de mensagens de texto, imagens, voz OGG/Opus e áudios MP3/MP4. AAC/AMR ficam disponíveis na inbox e seguem para uma pessoa no MVP.
- Catálogo de produtos com fotos reais, preço, opções e disponibilidade.
- Respostas em texto e fotos cadastradas. O agente entende mensagens de voz e áudios compatíveis recebidos, mas não envia resposta de voz no piloto.
- Base de conhecimento com arquivos PDF, DOCX, TXT e Markdown.
- Até três perguntas de qualificação, feitas de forma natural.
- Respostas apoiadas nos materiais enviados pela empresa.
- Resumo do lead e transferência para uma pessoa.
- Inbox mobile para acompanhar, assumir e retomar conversas.
- Assinatura da Umi processada pelo Checkout Asaas.

## O que não está incluído no piloto

A Umi ainda não oferece CRM completo, agenda, campanhas, disparos, múltiplos usuários, múltiplos números, múltiplos agentes, carrinho, pedido, pagamento dos clientes finais, integração com ERP, sincronização automática de estoque ou geração de imagens.

## Como funciona

1. O proprietário cria a conta com Google.
2. Conta sobre o negócio e define o comportamento do agente.
3. Envia documentos, FAQs, políticas e outras informações confirmadas.
4. Se vende produtos, cadastra fotos, nomes, preços, opções e disponibilidade no catálogo.
5. Testa a conversa antes de publicar.
6. Conecta o número de WhatsApp seguindo as instruções do painel.
7. Acompanha as conversas e assume o atendimento quando precisar.

### Quando o cliente quer avançar

Depois de apresentar uma opção e perguntar explicitamente qual é o próximo passo, a Umi só marca o lead como pronto quando a mensagem mais recente confirmar esse interesse de forma inequívoca. Nesse caso, responde **“Perfeito! Vou chamar uma pessoa da equipe para continuar com você.”**, encaminha a conversa e destaca o lead positivamente na inbox para a equipe continuar o atendimento.

Esse estado (`purchase_ready`) significa **interesse confirmado**, não venda concluída. A Umi não mantém carrinho, não cria pedido e não recebe o pagamento do cliente final no piloto; a equipe humana confirma condições e conclui a venda.

O teste gratuito começa somente depois que o WhatsApp é conectado com sucesso.

## Planos e preços

Todos os planos incluem um agente, um número, inbox, qualificação, handoff humano e suporte de segunda a sexta, das 9h às 18h no horário de Brasília, exceto feriados nacionais.

| Plano | Mensal | Anual antecipado | Respostas de IA por mês | Conhecimento | Suporte |
|---|---:|---:|---:|---:|---|
| Essencial | R$ 196,68 | R$ 1.966,80 | 600 | 10 arquivos, até 25 MB | resposta em até 2 dias úteis |
| Pro | R$ 394,68 | R$ 3.946,80 | 1.500 | 50 arquivos, até 100 MB | resposta em 1 dia útil e revisão de lançamento |
| Escala | R$ 790,68 | R$ 7.906,80 | 3.000 | 100 arquivos, até 250 MB | prioridade, com alvo de 4 horas úteis |

O teste gratuito dura 14 dias ou 100 respostas de IA, o que acontecer primeiro, e não exige cartão.

Ao atingir a franquia mensal, o agente pausa novas respostas automáticas e encaminha o atendimento para uma pessoa. Não há cobrança automática por excedente no piloto.

Custos variáveis adicionais, quando existirem para o método de conexão utilizado, são informados durante a contratação.

O setup assistido custa R$ 490 e é gratuito para os dez primeiros pilotos. Condições especiais, descontos ou exceções precisam ser confirmados por uma pessoa da equipe.

## Conexão do WhatsApp

A conexão é guiada pelo painel. A senha do WhatsApp não é entregue à Umi.

O número precisa ser brasileiro, estar sob controle da empresa e ser compatível com o método apresentado no painel.

## Controle humano

O cliente final pode escrever **HUMANO** para pedir atendimento de uma pessoa. O agente também deve transferir a conversa quando faltar informação confiável, houver urgência, reclamação sensível, arquivo corrompido ou formato não suportado, ou assunto fora do escopo.

A Umi ajuda a equipe, mas não substitui decisões humanas, compromissos comerciais ou atendimento de situações sensíveis.

## Privacidade e segurança

A primeira interação informa que o atendimento é operado com IA, que a IA pode errar e que senhas ou dados de cartão não devem ser enviados.

A empresa cliente controla as conversas de seus próprios clientes. A Umi processa texto, imagens, áudios e transcrições de conversa por até 24 horas para prestar, proteger e dar suporte ao serviço. Fotos do catálogo permanecem até o produto ou a conta ser excluído. Cloudflare hospeda a aplicação, OpenAI processa recursos de IA, o WhatsApp transporta mensagens e o Asaas processa a assinatura.

Pedidos específicos sobre contrato, LGPD, exclusão, incidente de segurança ou tratamento de dados devem ser encaminhados para uma pessoa da equipe.

## Dúvidas frequentes

### Preciso saber programar?

Não. A configuração é guiada pelo celular e não exige código.

### A Umi responde usando informações da minha empresa?

Sim. O agente consulta os materiais enviados pela empresa antes de responder fatos do negócio. Quando não encontra informação confiável, deve chamar uma pessoa em vez de inventar.

### Posso testar antes de conectar o WhatsApp?

Sim. O onboarding termina depois da primeira conversa de teste. A conexão do WhatsApp acontece separadamente, e o período gratuito de 14 dias ou 100 respostas começa apenas quando ela for concluída.

### Como conecto o WhatsApp?

O painel mostra o método disponível e orienta cada etapa, sem exigir conhecimento técnico.

### Posso usar meu número atual?

Sim, desde que seja um número brasileiro sob controle da empresa e compatível com o método apresentado no painel.

### A Umi agenda horários ou faz cobranças dos meus clientes?

Não no piloto. Agenda, CRM completo e cobrança do consumidor final estão fora do escopo atual.

### A Umi entende fotos e áudios?

Sim. O cliente pode enviar uma imagem, mensagem de voz OGG/Opus ou áudio MP3/MP4. A Umi usa esse conteúdo para entender o pedido e, quando houver catálogo, procurar produtos semelhantes entre os itens cadastrados. AAC/AMR ficam disponíveis na inbox e são encaminhados para uma pessoa no MVP.

### A Umi envia fotos e responde em áudio?

Ela pode enviar fotos reais cadastradas com os dados informados pela empresa. No piloto, as respostas automáticas são em texto; mensagens de voz e áudios compatíveis recebidos são entendidos, mas a Umi não envia resposta de voz. A Umi não gera imagens.

### O cliente pode comprar e pagar pelo bot?

Não no MVP. A Umi apresenta produtos e pode chamar uma pessoa quando o cliente confirma que quer avançar, mas não mantém carrinho, não cria ou fecha pedidos, não recebe pagamentos do consumidor e não sincroniza estoque com ERP.

### Posso assumir uma conversa?

Sim. O proprietário acompanha a inbox, assume a conversa e pode devolvê-la ao agente depois.

### O que acontece quando acabam as respostas do plano?

As novas respostas automáticas são pausadas e o atendimento é encaminhado para uma pessoa. Não há excedente cobrado automaticamente no piloto.

### Existem custos adicionais por mensagem?

Quando o método de conexão tiver custo variável, isso será informado durante a contratação.

### Como começar?

Crie a conta, configure o agente, envie ao menos uma fonte de conhecimento, faça um teste e conecte o WhatsApp. Se houver dúvida sobre a conexão ou contratação, solicite atendimento humano.

## Quando encaminhar para uma pessoa da Umi

Encaminhar pedidos sobre:

- descontos, propostas personalizadas ou exceções comerciais;
- dúvidas sobre conexão ou troca do número;
- integrações ou recursos que não estejam descritos nesta base;
- contrato, DPA, LGPD, exclusão ou incidente de segurança;
- falha de conexão, cobrança, assinatura ou comportamento inesperado do agente;
- qualquer informação necessária que não esteja confirmada nesta base.
