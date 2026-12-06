import { DurableObject } from "cloudflare:workers";
import type { BillDetailPayload } from "./db";
import type { Env, UserPublic } from "./types";

interface SocketAttachment {
  user: UserPublic;
  billId: string;
}

/**
 * Cloudflare Durable Object managing one real-time multiplayer bill room.
 * Uses WebSocket Hibernation API so idle rooms cost $0 and stay globally consistent.
 */
export class BillRoom extends DurableObject<Env> {
  private getActiveUsers(): UserPublic[] {
    const unique = new Map<number, UserPublic>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.user) {
        unique.set(att.user.telegram_id, att.user);
      }
    }
    return Array.from(unique.values());
  }

  private broadcastPayload(payload: unknown): void {
    const text = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
      } catch {
        try {
          ws.close(1011, "Send failed");
        } catch {
          // ignore
        }
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/presence") {
      return Response.json({ active_users: this.getActiveUsers() });
    }

    if (url.pathname === "/broadcast" && request.method === "POST") {
      const body = (await request.json()) as {
        event?: string;
        bill: BillDetailPayload;
      };
      const activeUsers = this.getActiveUsers();
      const enriched: BillDetailPayload = {
        ...body.bill,
        active_users: activeUsers,
        active_count: activeUsers.length,
      };
      this.broadcastPayload({
        event: body.event || "bill_update",
        bill: enriched,
      });
      return Response.json({ ok: true, active_count: activeUsers.length });
    }

    if (url.pathname === "/connect" && request.headers.get("Upgrade") === "websocket") {
      const userHeader = request.headers.get("X-User-Json");
      const billHeader = request.headers.get("X-Bill-Json");
      if (!userHeader || !billHeader) {
        return new Response("Missing room headers", { status: 400 });
      }

      const user = JSON.parse(userHeader) as UserPublic;
      const bill = JSON.parse(billHeader) as BillDetailPayload;

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ user, billId: bill.id } satisfies SocketAttachment);

      const activeUsers = this.getActiveUsers();
      const enriched: BillDetailPayload = {
        ...bill,
        active_users: activeUsers,
        active_count: activeUsers.length,
      };
      this.broadcastPayload({ event: "presence", bill: enriched });

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response("Not Found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message === "string" && message.trim().toLowerCase() === "ping") {
      ws.send(JSON.stringify({ event: "pong" }));
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
}

export async function getRoomActiveUsers(env: Env, billId: string): Promise<UserPublic[]> {
  try {
    const stub = env.BILL_ROOM.get(env.BILL_ROOM.idFromName(billId));
    const resp = await stub.fetch("https://room/presence");
    if (!resp.ok) return [];
    const json = (await resp.json()) as { active_users?: UserPublic[] };
    return json.active_users ?? [];
  } catch {
    return [];
  }
}

export async function broadcastBillUpdate(
  env: Env,
  billId: string,
  bill: BillDetailPayload,
  event: "bill_update" | "presence" = "bill_update",
): Promise<void> {
  try {
    const stub = env.BILL_ROOM.get(env.BILL_ROOM.idFromName(billId));
    await stub.fetch("https://room/broadcast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, bill }),
    });
  } catch {
    // Non-fatal if no clients connected
  }
}
