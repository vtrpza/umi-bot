# Umi

SaaS mobile-first para pequenas empresas brasileiras configurarem um agente de IA no WhatsApp. A Umi entende textos, imagens, mensagens de voz e áudios compatíveis, consulta os materiais e o catálogo do negócio, responde com informações confirmadas e transfere a conversa para uma pessoa quando necessário.

O repositório mantém dois transportes de WhatsApp: Meta Cloud API e Baileys. `WHATSAPP_PROVIDER` escolhe somente o fluxo de novas conexões; cada linha persiste seu próprio `provider`.

## Escopo do MVP

- Um proprietário, workspace, agente e número brasileiro por conta.
- Google OAuth e sessão stateful de sete dias no D1.
- Onboarding persistente, base de conhecimento PDF/DOCX/TXT/Markdown e até três perguntas de qualificação.
- OpenAI Responses API com saída estruturada, file search, moderação de entrada/saída e `store:false`.
- Meta Cloud API e Baileys com pipeline compartilhado, inbox, handoff e resposta humana.
- Entrada por texto, imagem, mensagem de voz OGG/Opus ou áudio MP3/MP4; respostas por texto, fotos reais do catálogo ou áudio com voz de IA. AAC/AMR ficam disponíveis na inbox e seguem para atendimento humano no MVP.
- Catálogo de produtos com foto, preço, opções e disponibilidade confirmados antes do envio.
- Checkout hospedado e assinatura Umi via Asaas.
- Planos Essencial (R$ 196,68/mês ou R$ 1.966,80/ano), Pro (R$ 394,68/mês ou R$ 3.946,80/ano) e Escala (R$ 790,68/mês ou R$ 7.906,80/ano), com franquias explícitas e sem excedente automático.
- Exportação e exclusão de conta, retenção curta de mensagens e trilha de auditoria.

Agenda, CRM, campanhas, disparos, multiusuário, carrinho, pedido, pagamento do cliente final, integração com ERP e geração de imagens não fazem parte deste MVP.

## Arquitetura

Um único Cloudflare Worker atende vinext, APIs, webhooks, consumidor da Queue e manutenção horária. Um Container singleton mantém até dez sockets Baileys isolados por conexão.

```text
Browser mobile ── Google OAuth ── Worker/vinext ── D1
                                      │
                     ┌────────────────┼────────────────┐
                     │                │                │
              OpenAI Responses   WhatsApp         Asaas Checkout
                                     │
                              Meta ou Container
                     │               │                 │
                     └──── eventos → D1 → Queue ───────┘
                                         │
                                         └─ DLQ após 3 tentativas
```

- D1 é a fonte de verdade e todas as consultas de negócio usam o `workspace_id` obtido da sessão.
- Webhooks validam assinatura/token, normalizam e deduplicam antes de enfileirar eventos mínimos.
- A Queue entrega pelo menos uma vez; `webhook_events`, `wamid` e IDs do provedor garantem idempotência.
- Tokens da Meta, OpenAI e Asaas ficam somente em Worker Secrets.
- O R2 guarda mídias e `baileys-auth/{connectionId}/...`; objetos de autenticação são cifrados com AES-256-GCM e AAD por conexão/chave.
- O Durable Object `BaileysBridgeContainer` expõe o R2/D1 ao processo apenas pelo outbound handler `umi.internal`; a imagem não recebe credenciais R2.

## Desenvolvimento

Requisitos: Node.js `>=22.13`, conta Cloudflare e credenciais de sandbox dos provedores que serão exercitados.

Containers exige Workers Paid. O Dockerfile usa Node 22 e é construído para `linux/amd64` pelo Wrangler.

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Preencha `.dev.vars` com valores locais. O arquivo é ignorado pelo Git. Nunca coloque segredos em `vite.config.ts`, componentes React, logs ou commits.

Para gerar segredos fortes:

```bash
openssl rand -base64 48
openssl rand -base64 32 # BAILEYS_AUTH_ENCRYPTION_KEY
```

No Google Cloud, cadastre a origem local e o callback do Better Auth:

```text
http://localhost:3000/api/auth/callback/google
```

## Verificação

```bash
npm run lint
npm run typecheck
npm test
npm run db:migrate:local
```

O CI executa lint, TypeScript estrito, build e todos os testes. Antes do go-live, execute também os smoke tests com uma WABA brasileira real, Asaas sandbox/produção e uma restauração D1 em staging.

## Recursos Cloudflare

Crie os recursos uma única vez:

```bash
npx wrangler d1 create umi-staging
npx wrangler d1 create umi-bot
npx wrangler queues create umi-events-staging
npx wrangler queues create umi-events-staging-dlq
npx wrangler queues create umi-events
npx wrangler queues create umi-events-dlq
npx wrangler r2 bucket create umi-media-staging
npx wrangler r2 bucket create umi-media
```

Exporte os IDs retornados antes do build; o ID zero do repositório é proposital e impede publicação acidental no banco errado.

```bash
export CLOUDFLARE_ACCOUNT_ID="507fb10f73b7be4e04158e98ef2d35db"
export CLOUDFLARE_D1_STAGING_DATABASE_ID="022e53cc-8154-4887-bfe8-dcffece10d9f"
export CLOUDFLARE_D1_DATABASE_ID="b7165dd0-e1a9-40cc-8b03-696f61ddf653"
```

Cadastre os mesmos nomes de segredo para staging (`--env staging`) e produção:

```text
APP_BASE_URL
OPENAI_API_KEY
UMI_SIGNING_SECRET
BETTER_AUTH_SECRET
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
SUPER_USER_EMAIL
META_APP_ID
META_APP_SECRET
META_CONFIG_ID
META_SYSTEM_USER_TOKEN
META_VERIFY_TOKEN
META_GRAPH_VERSION
BAILEYS_AUTH_ENCRYPTION_KEY
ASAAS_API_KEY
ASAAS_WEBHOOK_TOKEN
```

Exemplo:

```bash
npx wrangler secret put OPENAI_API_KEY --env staging --config dist/server/wrangler.json
npx wrangler secret put OPENAI_API_KEY --config dist/server/wrangler.json
```

Ordem de publicação:

```bash
npm run db:migrate:staging
npm run deploy:staging
# smoke test e restauração em staging
npm run db:migrate:remote
npm run deploy
```

Migrações são versionadas em `drizzle/` e nunca rodam automaticamente no Worker.

## Configuração externa

### Google

- Aplicativo OAuth Web com tela de consentimento publicada para os pilotos.
- Callback: `https://DOMINIO/api/auth/callback/google`.
- Apenas Google OAuth está habilitado no primeiro lançamento.
- `SUPER_USER_EMAIL` define um único superusuário por e-mail Google verificado. A comparação ignora espaços externos e caixa; configuração ausente ou inválida não concede acesso a ninguém.
- Cadastre `SUPER_USER_EMAIL` como Worker Secret em cada ambiente, nunca como variável pública ou valor versionado.

### Meta

- Business Verification, App Review e Advanced Access aprovados.
- Produto WhatsApp, Embedded Signup e webhook `https://DOMINIO/webhooks/meta` configurados.
- Assinar pelo menos `messages` e os eventos necessários de template/status.
- Vincular o System User à WABA dos clientes conforme o modelo aprovado pela Meta.
- Não prometer Coexistence: testar elegibilidade por WABA.

### Asaas

- KYC concluído; sandbox antes de produção.
- Webhook `https://DOMINIO/webhooks/asaas` com token forte.
- Checkout hospedado; a Umi não recebe PAN ou CVV.
- O redirect nunca ativa plano: somente webhook confirmado concede entitlement.

### Busca e analytics

- Defina `GOOGLE_SITE_VERIFICATION`, `BING_SITE_VERIFICATION` e `CLOUDFLARE_WEB_ANALYTICS_TOKEN` no ambiente de build quando aplicável.
- Envie `/sitemap.xml` ao Google Search Console e Bing Webmaster.
- O produto não instala Meta Pixel, heatmap ou cookie publicitário.

## APIs

```text
GET|POST /api/auth/*
GET      /api/me
GET|PATCH /api/agent
GET|POST|DELETE /api/agent/knowledge
POST     /api/agent/test
GET|POST /api/catalog
PATCH|DELETE /api/catalog/:id
GET|HEAD /api/media/product|message/:id
POST     /api/meta/connect/start|complete|disconnect
POST     /api/whatsapp/connect/start|complete|disconnect
GET      /api/whatsapp/connect/status
GET|POST /webhooks/meta
GET      /api/conversations
GET|POST /api/conversations/:id/messages
POST     /api/conversations/:id/handoff|resume|close
POST     /api/billing/checkout|cancel
GET      /api/billing/status
POST     /webhooks/asaas
GET      /api/account/export
DELETE   /api/account
```

Rotas privadas ignoram qualquer tenant enviado pelo browser. Mutations exigem origem da própria aplicação; a criação de produto exige `Idempotency-Key`; cookies são host-only, `HttpOnly`, `Secure` e `SameSite=Lax`.

## Operação e privacidade

- Texto, imagens, áudios e transcrições de conversa recebem expiração de 24 horas; leituras mascaram conteúdo vencido e a manutenção horária remove corpo, identificadores e objetos R2.
- Fotos do catálogo permanecem no R2 até o produto ou a conta ser excluído.
- Leads estruturados expiram em 12 meses; modo exportação termina após 30 dias.
- Arquivos e vector store OpenAI são removidos na exclusão da conta.
- Logs registram somente códigos e estados, nunca telefone completo, mensagem, documento, token ou dado financeiro.
- Em incidente P1: pausar automação, preservar evidência, rotacionar chaves e iniciar comunicação aos afetados em até 24 horas.
- Configure MFA nas quatro plataformas, D1 Time Travel e um ensaio trimestral de restauração.

## Gate de produção

Não liberar clientes reais até que todos os itens abaixo tenham evidência:

1. Workers Paid e o Container estão disponíveis na conta de deploy.
2. Dois números reais recebem texto, imagem e áudio, respondem com texto, foto e áudio, atualizam status e fazem handoff sem duplicar mensagem nem cruzar workspaces.
3. Asaas passa confirmação, duplicidade, atraso, cancelamento e estorno em sandbox e produção.
4. Jurídico aprova Termos, Privacidade, DPA, CDC/LGPD e transferências internacionais.
5. Contador define CNPJ/CNAE, ISS/NFS-e e retenções.
6. Exportação, exclusão, restauração D1 e resposta a incidente são ensaiadas.
7. Avaliação de 50 casos, incluindo entradas multimodais e busca no catálogo, alcança 90% de respostas corretas/fundamentadas, no máximo 2% de afirmações sem suporte e 100% de handoff obrigatório.

O beta público fica bloqueado enquanto qualquer gate estiver pendente. O caminho recomendado é piloto assistido com 5–10 empresas do ICP.
