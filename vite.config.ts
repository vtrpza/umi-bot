import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";
const productionDatabaseId =
  process.env.CLOUDFLARE_D1_DATABASE_ID ?? SITE_CREATOR_PLACEHOLDER_DATABASE_ID;
const stagingDatabaseId =
  process.env.CLOUDFLARE_D1_STAGING_DATABASE_ID ?? SITE_CREATOR_PLACEHOLDER_DATABASE_ID;

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

const localBindingConfig = {
  name: "umi",
  account_id: process.env.CLOUDFLARE_ACCOUNT_ID,
  main: "./worker/index.ts",
  compatibility_date: "2026-07-14",
  compatibility_flags: ["nodejs_compat"],
  vars: {
    ENVIRONMENT: "production",
    OPENAI_MODEL: "gpt-5.6-luna",
    ASAAS_API_URL: "https://api.asaas.com/v3",
  },
  ratelimits: [
    {
      name: "AGENT_RATE_LIMITER",
      namespace_id: "1001",
      simple: { limit: 6, period: 60 as const },
    },
  ],
  assets: {
    run_worker_first: ["/api/*", "/webhooks/*", "/app", "/app/*", "!/app/*.*"],
  },
  observability: {
    enabled: true,
    logs: { enabled: true, head_sampling_rate: 1 },
    traces: { enabled: true, head_sampling_rate: 0.05 },
  },
  queues: {
    producers: [{ binding: "EVENT_QUEUE", queue: "umi-events" }],
    consumers: [{
      queue: "umi-events",
      max_batch_size: 5,
      max_batch_timeout: 2,
      max_concurrency: 1,
      max_retries: 3,
      dead_letter_queue: "umi-events-dlq",
    }],
  },
  triggers: { crons: ["0 * * * *"] },
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "umi-bot",
          database_id: productionDatabaseId,
          migrations_dir: "drizzle",
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
  env: {
    staging: {
      name: "umi-staging",
      vars: {
        ENVIRONMENT: "staging",
        OPENAI_MODEL: "gpt-5.6-luna",
        ASAAS_API_URL: "https://api-sandbox.asaas.com/v3",
      },
      ratelimits: [{
        name: "AGENT_RATE_LIMITER",
        namespace_id: "1002",
        simple: { limit: 6, period: 60 as const },
      }],
      queues: {
        producers: [{ binding: "EVENT_QUEUE", queue: "umi-events-staging" }],
        consumers: [{
          queue: "umi-events-staging",
          max_batch_size: 5,
          max_batch_timeout: 2,
          max_concurrency: 1,
          max_retries: 3,
          dead_letter_queue: "umi-events-staging-dlq",
        }],
      },
      d1_databases: d1 ? [{
        binding: d1,
        database_name: "umi-staging",
        database_id: stagingDatabaseId,
        // Nested env paths are not rewritten by the vinext build step; this is
        // relative to dist/server/wrangler.json used by deployment commands.
        migrations_dir: "../../drizzle",
      }] : [],
    },
  },
};

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
