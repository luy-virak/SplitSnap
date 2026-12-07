import { DurableObject } from "cloudflare:workers";
import { buildBillDetail, type BillDetailPayload } from "./db";
import { decodeUtf8Base64 } from "./formatters";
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
  private getActiveUsers(exclude?: WebSocket): UserPublic[] {
    const unique = new Map<number, UserPublic>();
    for (const ws of this.ctx.getWebSockets()) {
      if (exclude && ws === exclude) continue;
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (att?.user) {
        unique.set(att.user.telegram_id, att.user);
      }
    }
    return Array.from(unique.values());
  }

  private broadcastPayload(payload: unknown, exclude?: WebSocket): void {
    const text = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets()) {
      if (exclude && ws === exclude) continue;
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

  private async broadcastDeparture(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (!att?.billId) return;
    const remaining = this.ctx.getWebSockets().filter((s) => s !== ws);
    if (remaining.length === 0) return;

    const activeUsers = this.getActiveUsers(ws);
    try {
      const bill = await buildBillDetail(this.env, att.billId, { activeUsers });
      if (bill) {
        this.broadcastPayload({ event: "presence", bill }, ws);
      }
    } catch {
      // Non-fatal on departure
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

    if (url.pathname === "/close-all" && request.method === "POST") {
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(4404, "Bill deleted");
        } catch {
          // ignore
        }
      }
      return Response.json({ ok: true });
    }

    if (url.pathname === "/connect" && request.headers.get("Upgrade") === "websocket") {
      const userB64 = request.headers.get("X-User-B64");
      const billId = request.headers.get("X-Bill-Id");
      if (!userB64 || !billId) {
        return new Response("Missing room headers", { status: 400 });
      }

      let user: UserPublic;
      try {
        user = JSON.parse(decodeUtf8Base64(userB64)) as UserPublic;
      } catch {
        return new Response("Invalid user header", { status: 400 });
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ user, billId } satisfies SocketAttachment);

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
    await this.broadcastDeparture(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "WebSocket error");
    } catch {
      // ignore
    }
    await this.broadcastDeparture(ws);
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

export async function closeBillRoom(env: Env, billId: string): Promise<void> {
  try {
    const stub = env.BILL_ROOM.get(env.BILL_ROOM.idFromName(billId));
    await stub.fetch("https://room/close-all", { method: "POST" });
  } catch {
    // Non-fatal
  }
}
