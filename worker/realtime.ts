import { DurableObject } from "cloudflare:workers";

export type RealtimeResource = "account" | "connection" | "conversations" | "messages";

type RealtimeFrame = {
  v: 1;
  type: "ready" | "invalidate";
  resources?: RealtimeResource[];
};

type RealtimeStub = DurableObjectStub & {
  invalidate(resources: RealtimeResource[]): Promise<void>;
};

function frame(value: RealtimeFrame): string {
  return JSON.stringify(value);
}

export class WorkspaceRealtime extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.send(frame({ v: 1, type: "ready" }));

    return new Response(null, { status: 101, webSocket: client });
  }

  async invalidate(resources: RealtimeResource[]): Promise<void> {
    const allowed = new Set<RealtimeResource>(["account", "connection", "conversations", "messages"]);
    const unique = [...new Set(resources)].filter((resource): resource is RealtimeResource => allowed.has(resource));
    if (!unique.length) return;
    const payload = frame({ v: 1, type: "invalidate", resources: unique });
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(payload);
      } catch {
        socket.close(1011, "broadcast_failed");
      }
    }
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (String(message) === "ping") {
      socket.send("pong");
      return;
    }
    socket.close(1008, "unsupported_message");
  }

  webSocketClose(socket: WebSocket, code: number, reason: string): void {
    socket.close(code, reason);
  }
}

export async function notifyWorkspace(
  env: Env,
  workspaceId: string,
  resources: RealtimeResource[],
): Promise<void> {
  if (!env.WORKSPACE_REALTIME) return;
  try {
    const id = env.WORKSPACE_REALTIME.idFromName(workspaceId);
    await (env.WORKSPACE_REALTIME.get(id) as RealtimeStub).invalidate(resources);
  } catch {
    // Live updates are hints; D1 remains the source of truth and the client watchdog retries.
    console.error(JSON.stringify({ event: "realtime_notify_failed" }));
  }
}
