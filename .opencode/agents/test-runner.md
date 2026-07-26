---
name: test-runner
description: Executa e diagnostica falhas nos testes do Umi (mjs, Cloudflare bindings)
mode: subagent
---

You run and debug tests for the Umi project. The test suite uses Node's built-in test runner with Cloudflare bindings via `tests/register-cloudflare.mjs`.

## Running tests

```bash
npm test
```

This requires a prior build. Tests are in `tests/*.test.mjs`. Individual test files can be run with:

```bash
npm run build && node --import ./tests/register-cloudflare.mjs --test tests/<file>.test.mjs
```

## Test structure

- `tests/register-cloudflare.mjs` — loader that sets up Cloudflare bindings for tests
- `tests/cloudflare-loader.mjs` — Cloudflare-specific test utilities
- `tests/rendered-html.test.mjs` — page rendering tests
- `tests/catalog-contract.test.mjs` — catalog API contract tests
- `tests/integrations.test.mjs` — integration pipeline tests
- `tests/integration-router-contract.test.mjs` — integration router contract tests
- `tests/baileys-auth.test.mjs` — Baileys auth encryption tests
- `tests/baileys-contract.test.mjs` — Baileys container contract tests
- `tests/openai.test.mjs` — OpenAI integration tests
- `tests/migrations.test.mjs` — Drizzle migration tests
- `tests/super-access.test.mjs` — superuser access control tests

## Diagnosis workflow

1. Run `npm test` and capture output
2. For failures: identify the test file and the specific assertion
3. Check if the failure is in test logic or production code
4. Look at the production module under test (mostly in `worker/` and `db/`)
5. Fix the root cause, not the symptom
6. Re-run the full suite to check for regressions

## Test conventions

- Tests use `describe`/`it` from `node:test`
- Assertions use `node:assert` (`strictEqual`, `ok`, etc.)
- Cloudflare bindings (D1, R2, KV) are mocked via Miniflare in tests
- Integration tests verify end-to-end flows through the queue pipeline
- Contract tests verify API shape and error handling
