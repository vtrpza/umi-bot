import { Container, type OutboundHandler } from "@cloudflare/containers";
import { handleBaileysAuthRequest } from "./baileys-auth";
import { handleBaileysInternalRequest } from "./integration-router";

const outbound: OutboundHandler<Env> = async (request, env) => {
  const auth = await handleBaileysAuthRequest(request, env);
  return auth ?? handleBaileysInternalRequest(request, env);
};

type SessionHealth = { id: string; status: string; silentSeconds: number };

export class BaileysBridgeContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "10m";
  enableInternet = true;
  pingEndpoint = "/health";

  private envVarsReady = false;

  static outboundByHost = { "umi.internal": outbound };

  override fetch(request: Request): Promise<Response> {
    // Inject the bridge shared-secret into the container env before it starts.
    if (!this.envVarsReady) {
      this.envVars = { BAILEYS_BRIDGE_TOKEN: this.env.BAILEYS_BRIDGE_TOKEN ?? "" };
      this.envVarsReady = true;
    }
    return super.fetch(request);
  }

  override async onStart(): Promise<void> {
    await this.schedule(300, "heartbeat");
  }

  /** P0-5: periodic liveness check. Detects silently hung sockets (connected but
   *  no traffic) and force-reconnects them. Skips when no sessions exist so it
   *  never wakes a sleeping container. */
  async heartbeat(): Promise<void> {
    try {
      const active = await this.env.DB?.prepare(
        `SELECT 1 AS active FROM whatsapp_connections
         WHERE provider = 'baileys' AND status = 'connected' LIMIT 1`,
      ).first<number>("active");
      if (active) {
        const response = await this.containerFetch("http://container/health");
        if (response.ok) {
          const { sessions = [] } = await response.json<{ sessions?: SessionHealth[] }>();
          for (const session of sessions) {
            if (session.status === "connected" && session.silentSeconds > 600) {
              await this.containerFetch(
                `http://container/sessions/${session.id}/restart`,
                { method: "POST" },
              ).catch(() => undefined);
            }
          }
        }
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "baileys_heartbeat_failed", name: error instanceof Error ? error.name : "unknown" }));
    }
    await this.schedule(300, "heartbeat");
  }

  override async onActivityExpired(): Promise<void> {
    const active = await this.env.DB?.prepare(
      `SELECT 1 AS active FROM whatsapp_connections
       WHERE provider = 'baileys' AND status IN ('pending', 'connected') LIMIT 1`,
    ).first<number>("active");
    if (!active) await this.stop();
  }
}
