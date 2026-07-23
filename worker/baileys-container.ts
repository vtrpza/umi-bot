import { Container, type OutboundHandler } from "@cloudflare/containers";
import { handleBaileysAuthRequest } from "./baileys-auth";
import { handleBaileysInternalRequest } from "./integration-router";

const outbound: OutboundHandler<Env> = async (request, env) => {
  const auth = await handleBaileysAuthRequest(request, env);
  return auth ?? handleBaileysInternalRequest(request, env);
};

export class BaileysBridgeContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = "10m";
  enableInternet = true;
  pingEndpoint = "/health";

  static outboundByHost = { "umi.internal": outbound };

  override async onActivityExpired(): Promise<void> {
    const active = await this.env.DB?.prepare(
      `SELECT 1 AS active FROM whatsapp_connections
       WHERE provider = 'baileys' AND status IN ('pending', 'connected') LIMIT 1`,
    ).first<number>("active");
    if (!active) await this.stop();
  }
}
