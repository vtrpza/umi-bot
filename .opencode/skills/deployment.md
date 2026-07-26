---
name: deployment
description: Fluxo de deploy do Umi — staging e produção, ordem de publicação, verificação
---

# Deployment

Ordem de publicação do Umi para staging e produção.

## Pré-requisitos

- Cloudflare account com Workers Paid
- Recursos criados via `npx wrangler` conforme README
- `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID` e `CLOUDFLARE_D1_STAGING_DATABASE_ID` exportados
- Secrets configurados para o ambiente alvo

## Fluxo de staging

```bash
# 1. Aplicar migrations primeiro
npm run db:migrate:staging

# 2. Deploy do Worker + Container
npm run deploy:staging

# 3. Smoke test e restauração D1
npm run lint
npm run typecheck
npm test
```

## Fluxo de produção

```bash
# 1. Aplicar migrations
npm run db:migrate:remote

# 2. Deploy
npm run deploy
```

## Verificação pós-deploy

1. Acesse o domínio e verifique a landing page (`/`)
2. Faça login via Google OAuth (`/login`)
3. Verifique `/api/me` retorna a sessão correta
4. Teste webhook Meta: POST em `/webhooks/meta`
5. Teste webhook Asaas: POST em `/webhooks/asaas`
6. Verifique logs no dashboard Cloudflare para erros

## Segredos faltando?

Se o deploy falhar com `AUTH_NOT_CONFIGURED` ou erro de API key, verifique:
```bash
npx wrangler secret list --config dist/server/wrangler.json
npx wrangler secret list --env staging --config dist/server/wrangler.json
```

## Rollback

O Worker anterior fica disponível por alguns minutos no dashboard Cloudflare. Para rollback:
1. Dashboard → Workers & Pages → umi → Deployments
2. Selecione o deployment anterior → "Rollback to this deployment"

**Nunca rode `npm run deploy` ou `npm run db:migrate:remote` sem confirmação explícita.**
