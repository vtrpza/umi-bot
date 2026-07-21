# Umi

SaaS mobile-first para pequenas empresas brasileiras configurarem um agente de IA no WhatsApp oficial. A Umi consulta os materiais do negócio, responde e qualifica em texto e transfere a conversa para uma pessoa quando necessário.

O repositório implementa o núcleo do MVP para piloto assistido. Uso com dados pessoais reais permanece condicionado às aprovações da Meta, testes de produção do Asaas e validação jurídica/contábil descritos em **Gate de produção**.

## Escopo do MVP

- Um proprietário, workspace, agente e número brasileiro por conta.
- Google OAuth e sessão stateful de sete dias no D1.
- Onboarding persistente, base de conhecimento PDF/DOCX/TXT/Markdown e até três perguntas de qualificação.
- OpenAI Responses API com saída estruturada, file search, moderação de entrada/saída e `store:false`.
- WhatsApp Cloud API, Embedded Signup, webhooks assinados, inbox, handoff e resposta humana.
- Checkout hospedado e assinatura Umi via Asaas.
- Planos Essencial, Pro e Escala com franquias explícitas; sem excedente automático.
- Exportação e exclusão de conta, retenção curta de mensagens e trilha de auditoria.

Agenda, CRM, campanhas, disparos, voz, imagens, áudio, multiusuário e cobrança do cliente final não fazem parte deste MVP.

## Arquitetura

Um único Cloudflare Worker atende vinext, APIs, webhooks, consumidor da Queue e manutenção horária.

```text
Browser mobile ── Google OAuth ── Worker/vinext ── D1
                                      │
                     ┌────────────────┼────────────────┐
                     │                │                │
              OpenAI Responses   Meta Cloud API   Asaas Checkout
                     │                │                │
                     └──── webhooks → D1 → Queue ─────┘
                                         │
                                         └─ DLQ após 3 tentativas
```

- D1 é a fonte de verdade e todas as consultas de negócio usam o `workspace_id` obtido da sessão.
- Webhooks validam assinatura/token, normalizam e deduplicam antes de enfileirar eventos mínimos.
- A Queue entrega pelo menos uma vez; `webhook_events`, `wamid` e IDs do provedor garantem idempotência.
- Tokens da Meta, OpenAI, Asaas e autenticação ficam somente em Worker Secrets.
- R2, Durable Objects, Workflows, AI Gateway e múltiplos Workers foram deliberadamente deixados de fora.

## Desenvolvimento

Requisitos: Node.js `>=22.13`, conta Cloudflare e credenciais de sandbox dos provedores que serão exercitados.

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
```

Exporte os IDs retornados antes do build; o ID zero do repositório é proposital e impede publicação acidental no banco errado.

```bash
export CLOUDFLARE_ACCOUNT_ID="..."
export CLOUDFLARE_D1_STAGING_DATABASE_ID="..."
export CLOUDFLARE_D1_DATABASE_ID="..."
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
POST     /api/meta/connect/start|complete|disconnect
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

Rotas privadas ignoram qualquer tenant enviado pelo browser. Mutations exigem origem da própria aplicação; cookies são host-only, `HttpOnly`, `Secure` e `SameSite=Lax`.

## Operação e privacidade

- Conteúdo de mensagens recebe expiração de 24 horas; leituras mascaram o corpo vencido e a manutenção horária o redige.
- Leads estruturados expiram em 12 meses; modo exportação termina após 30 dias.
- Arquivos e vector store OpenAI são removidos na exclusão da conta.
- Logs registram somente códigos e estados, nunca telefone completo, mensagem, documento, token ou dado financeiro.
- Em incidente P1: pausar automação, preservar evidência, rotacionar chaves e iniciar comunicação aos afetados em até 24 horas.
- Configure MFA nas quatro plataformas, D1 Time Travel e um ensaio trimestral de restauração.

## Gate de produção

Não liberar clientes reais até que todos os itens abaixo tenham evidência:

1. App Review/Advanced Access e enquadramento operacional confirmados pela Meta.
2. WABA real recebe, responde, atualiza status e faz handoff sem duplicar mensagem.
3. Asaas passa confirmação, duplicidade, atraso, cancelamento e estorno em sandbox e produção.
4. Jurídico aprova Termos, Privacidade, DPA, CDC/LGPD e transferências internacionais.
5. Contador define CNPJ/CNAE, ISS/NFS-e e retenções.
6. Exportação, exclusão, restauração D1 e resposta a incidente são ensaiadas.
7. Avaliação de 50 casos alcança 90% de respostas corretas/fundamentadas, no máximo 2% de afirmações sem suporte e 100% de handoff obrigatório.

O beta público fica bloqueado enquanto qualquer gate estiver pendente. O caminho recomendado é piloto assistido com 5–10 empresas do ICP.
