import { Container, type OutboundHandler } from "@cloudflare/containers";
import { handleBaileysAuthRequest } from "./baileys-auth";
import { handleBaileysInternalRequest } from "./integration-router";

const outbound: OutboundHandler<Env> = async (request, env) => {
  const auth = await handleBaileysAuthRequest(request, env);
  return auth ?? handleBaileysInternalRequest(request, env);
};

type SessionHealth = { id: string; status: string; silentSeconds: number; socketOpen: boolean };

export class BaileysBridgeContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "10m";
  enableInternet = true;
  pingEndpoint = "/health";

  constructor(ctx: DurableObjectState<object>, env: Env) {
    super(ctx, env);
    this.envVars = { BAILEYS_BRIDGE_TOKEN: env.BAILEYS_BRIDGE_TOKEN?.trim() ?? "" };
  }

  static outboundByHost = { "umi.internal": outbound };

  override async onStart(): Promise<void> {
    this.deleteSchedules("heartbeat");
    await this.schedule(300, "heartbeat");
  }

  /** Reconciles D1's desired sessions with the in-memory bridge process. */
  async heartbeat(): Promise<void> {
    try {
      const active = await this.env.DB?.prepare(
        `SELECT 1 AS active FROM whatsapp_connections
         WHERE provider = 'baileys' AND status IN ('pending', 'connected') LIMIT 1`,
      ).first<number>("active");
      if (active) {
        const expected = (await this.env.DB?.prepare(
          `SELECT id FROM whatsapp_connections
           WHERE provider = 'baileys' AND status IN ('pending', 'connected')
           ORDER BY created_at LIMIT 10`,
        ).all<{ id: string }>())?.results ?? [];
        const response = await this.containerFetch("http://container/health");
        if (response.ok) {
          const { sessions = [] } = await response.json<{ sessions?: SessionHealth[] }>();
          const current = new Map(sessions.map((session) => [session.id, session]));
          for (const row of expected) {
            const session = current.get(row.id);
            const path = `/sessions/${encodeURIComponent(row.id)}`;
            if (!session) {
              await this.containerFetch(`http://container${path}/start`, { method: "POST" })
                .catch((error) => console.error(JSON.stringify({
                  event: "baileys_session_restore_failed",
                  name: error instanceof Error ? error.name : "unknown",
                })));
            } else if (
              (session.status === "connected" && (!session.socketOpen || session.silentSeconds > 600))
              || (session.status === "reconnecting" && !session.socketOpen && session.silentSeconds > 300)
            ) {
              await this.containerFetch(`http://container${path}/restart`, { method: "POST" })
                .catch((error) => console.error(JSON.stringify({
                  event: "baileys_session_restart_failed",
                  name: error instanceof Error ? error.name : "unknown",
                })));
            }
          }
        }
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "baileys_heartbeat_failed", name: error instanceof Error ? error.name : "unknown" }));
    } finally {
      this.deleteSchedules("heartbeat");
      await this.schedule(300, "heartbeat");
    }
  }

  override async onActivityExpired(): Promise<void> {
    const active = await this.env.DB?.prepare(
      `SELECT 1 AS active FROM whatsapp_connections
       WHERE provider = 'baileys' AND status IN ('pending', 'connected') LIMIT 1`,
    ).first<number>("active");
    if (!active) await this.stop();
  }
}
