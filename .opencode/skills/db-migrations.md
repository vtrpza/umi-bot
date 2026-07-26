---
name: db-migrations
description: Fluxo para criar e aplicar migrations Drizzle no D1 do Umi
---

# Database Migrations (Drizzle + D1)

Step-by-step workflow para alterar o schema D1.

## 1. Editar o schema

Modifique `db/schema.ts`. Use os padrões existentes:
- `sqliteTable()` do Drizzle
- `nowMs` para timestamps automáticos
- `integer({ mode: "timestamp_ms" })` para datas
- `integer({ mode: "boolean" })` para campos booleanos
- Foreign keys com `onDelete: "cascade"` ou `onDelete: "set null"`
- Índices dentro da função de callback da tabela

Verifique se a nova coluna/tabela está referenciada em `db/index.ts` se for exposta publicamente.

## 2. Gerar a migration

```bash
npm run db:generate
```

Isso cria um arquivo SQL em `drizzle/` (ex: `drizzle/0010_nome_da_migration.sql`). Revise o SQL gerado — verifique drops acidentais, valores default, etc.

## 3. Testar localmente

```bash
npm run db:migrate:local
```

Isso aplica a migration no banco D1 local. Rode `npm test` para garantir que nada quebrou.

## 4. Aplicar em staging (com confirmação)

```bash
npm run db:migrate:staging
```

Sempre peça confirmação explícita antes de rodar.

## 5. Aplicar em produção (com confirmação)

```bash
npm run db:migrate:remote
```

**Nunca rode sem confirmação explícita do usuário.**

## Rollback em emergência

D1 suporta Time Travel. Em caso de problema:
1. Pare o Worker (se possível)
2. Use o dashboard Cloudflare para restaurar a um snapshot anterior
3. Reimplante a versão anterior do Worker

Migrations nunca são aplicadas automaticamente pelo Worker — são sempre manuais via CLI.
