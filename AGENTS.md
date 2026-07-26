# Umi

SaaS mobile-first para pequenas empresas brasileiras configurarem um agente de IA no WhatsApp. Monorepo Cloudflare Workers + Next.js (vinext) + Containers Baileys.

## Commands

### Development
- `npm ci` — instalar dependências (Node >=22.13)
- `cp .dev.vars.example .dev.vars` — copiar template de variáveis locais
- `npm run dev` — iniciar servidor local (vinext dev + Cloudflare bindings)
- `npm run build` — build de produção (vinext build)

### Lint & Typecheck
- `npm run lint` — ESLint (next/core-web-vitals + next/typescript)
- `npm run typecheck` — TypeScript strict (tsc --noEmit)

### Test
- `npm test` — build + todos os testes Node (`tests/*.test.mjs`)

### Database
- `npm run db:generate` — gerar migrations Drizzle a partir de `db/schema.ts`
- `npm run db:migrate:local` — aplicar migrations no D1 local
- `npm run db:migrate:staging` — aplicar migrations no D1 remoto (staging)
- `npm run db:migrate:remote` — aplicar migrations no D1 remoto (produção)

### Deploy
- `npm run deploy:staging` — deploy para staging
- `npm run deploy` — deploy para produção
- `npm run cf:types` — regenerar `worker-configuration.d.ts`

Never run `db:migrate:remote` or `deploy` without explicit user confirmation.

## Architecture

Single Cloudflare Worker (`worker/index.ts`) handles everything: Next.js pages via vinext, API routes, webhooks (Meta/Asaas), Queue consumer, and hourly maintenance via cron. A Durable Object `BaileysBridgeContainer` (`worker/baileys-container.ts`) manages up to 10 isolated Baileys sockets inside a Container (`bridge/`).

- **D1** is the source of truth. All business queries use `workspace_id` from session. Schema in `db/schema.ts`, migrations in `drizzle/`.
- **R2** stores media and `baileys-auth/{connectionId}/...`; auth objects are AES-256-GCM encrypted with AAD per connection/key.
- **Queue** (`umi-events`) delivers integration events at least once; `webhook_events`, `wamid`, and provider IDs guarantee idempotence. DLQ after 3 retries.
- **Auth**: Better Auth with Google OAuth only, stateful sessions (7 days) in D1. `SUPER_USER_EMAIL` secret for admin access.
- **Integration pipeline** (`worker/integration-router.ts`): webhooks validate signatures → normalize → deduplicate → enqueue minimal events → Queue consumer processes them.

Key files:
- `worker/index.ts` — entry point (fetch, queue, scheduled handlers)
- `worker/api.ts` — private API routes (2000+ lines)
- `worker/auth.ts` — Better Auth setup + session helpers
- `worker/meta.ts` / `worker/whatsapp.ts` — WhatsApp transport abstraction
- `worker/openai.ts` — OpenAI Responses API integration
- `worker/asaas.ts` — Asaas billing
- `worker/baileys-container.ts` — Durable Object bridge to Container
- `bridge/src/server.mjs` — Baileys WebSocket server inside Container
- `db/schema.ts` — Drizzle ORM schema (SQLite/D1)

## Key Conventions

- TypeScript strict mode. No `any` without explicit justification.
- Portuguese for user-facing messages (errors, API responses), English for code identifiers.
- Mutations require same-origin (`rejectsCrossSiteMutation` in `worker/index.ts`).
- Product creation requires `Idempotency-Key` header.
- Cookies are host-only, `HttpOnly`, `Secure`, `SameSite=Lax`.
- Never put secrets in `vite.config.ts`, React components, logs, or commits. Secrets live exclusively in Cloudflare Worker Secrets.
- Use `workspace_id` from session — never trust tenant identifiers from the client.
- Error responses follow `{ error: string, code: string }` JSON format.
- Logs record only codes/states, never PII (phone numbers, messages, tokens, financial data).

## Setup

```bash
npm ci
cp .dev.vars.example .dev.vars
# Preencha .dev.vars com valores locais
npm run db:migrate:local
npm run dev
```

Generate strong secrets:
```bash
openssl rand -base64 48  # BAILEYS_AUTH_ENCRYPTION_KEY
openssl rand -base64 32
```

Google Cloud Console: register `http://localhost:3000/api/auth/callback/google` as authorized redirect URI.

Containers require Workers Paid plan. The Docker image builds for `linux/amd64` via Wrangler.
