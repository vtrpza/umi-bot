interface Env {
  ASSETS?: {
    fetch(request: Request): Promise<Response> | Response;
  };
  DB?: D1Database;
  MEDIA?: R2Bucket;
  EVENT_QUEUE?: Queue<unknown>;
  BAILEYS_BRIDGE?: DurableObjectNamespace;
  WORKSPACE_REALTIME?: DurableObjectNamespace;
  APP_BASE_URL?: string;
  ENVIRONMENT?: "development" | "staging" | "production";
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  UMI_SIGNING_SECRET?: string;
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SUPER_USER_EMAIL?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_CONFIG_ID?: string;
  META_SYSTEM_USER_TOKEN?: string;
  META_VERIFY_TOKEN?: string;
  META_GRAPH_VERSION?: string;
  WHATSAPP_PROVIDER?: "meta" | "baileys";
  BAILEYS_AUTH_ENCRYPTION_KEY?: string;
  BAILEYS_BRIDGE_TOKEN?: string;
  ASAAS_API_KEY?: string;
  ASAAS_WEBHOOK_TOKEN?: string;
  ASAAS_API_URL?: string;
}

declare namespace Cloudflare {
  interface Env {
    ASSETS?: {
      fetch(request: Request): Promise<Response> | Response;
    };
    DB?: D1Database;
    MEDIA?: R2Bucket;
    EVENT_QUEUE?: Queue<unknown>;
    BAILEYS_BRIDGE?: DurableObjectNamespace;
    WORKSPACE_REALTIME?: DurableObjectNamespace;
    APP_BASE_URL?: string;
    ENVIRONMENT?: "development" | "staging" | "production";
    OPENAI_API_KEY?: string;
    OPENAI_MODEL?: string;
    UMI_SIGNING_SECRET?: string;
    BETTER_AUTH_SECRET?: string;
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    SUPER_USER_EMAIL?: string;
    META_APP_ID?: string;
    META_APP_SECRET?: string;
    META_CONFIG_ID?: string;
    META_SYSTEM_USER_TOKEN?: string;
    META_VERIFY_TOKEN?: string;
    META_GRAPH_VERSION?: string;
    WHATSAPP_PROVIDER?: "meta" | "baileys";
    BAILEYS_AUTH_ENCRYPTION_KEY?: string;
    BAILEYS_BRIDGE_TOKEN?: string;
    ASAAS_API_KEY?: string;
    ASAAS_WEBHOOK_TOKEN?: string;
    ASAAS_API_URL?: string;
  }
}
