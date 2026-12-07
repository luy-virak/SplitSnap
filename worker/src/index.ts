import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { BillRoom, broadcastBillUpdate, closeBillRoom, getRoomActiveUsers } from "./billRoom";
import {
  buildBillDetail,
  createBillFromOcr,
  createDemoBill,
  deleteBillForUser,
  deleteMediaByUrl,
  getCachedAiStatus,
  getDailyScanLimit,
  getMedia,
  listUserBills,
  pruneExcessBillsForHost,
  purgeExpiredData,
  recordAiStatus,
  recordMerchantMenuCorrection,
  saveMedia,
  toUserPublic,
  upsertUser,
} from "./db";
import { encodeUtf8Base64, isValidBillStatus } from "./formatters";
import {
  DailyScanQuotaError,
  OCRProviderError,
  extractReceiptWithCache,
  probeAiAvailability,
} from "./ocr";
import { isValidShareWeight } from "./settlement";
import {
  handleTelegramUpdate,
  notifyHostGuestLockedShare,
  notifyHostGuestMarkedPaid,
  postBillSummaryToTelegram,
} from "./telegramBot";
import {
  TelegramAuthError,
  timingSafeEqual,
  verifyTelegramInitData,
  type TelegramUserData,
} from "./telegramAuth";
import type { BillItemRow, BillRow, Env, UserRow } from "./types";

export { BillRoom };

const MAX_RECEIPT_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_QR_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED_IMAGE_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);

interface UploadedBlob {
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

function isUploadedBlob(val: unknown): val is UploadedBlob {
  return (
    typeof val === "object" &&
    val !== null &&
    "arrayBuffer" in val &&
    typeof (val as UploadedBlob).arrayBuffer === "function"
  );
}

type AppContext = Context<{ Bindings: Env; Variables: { user: UserRow } }>;

const app = new Hono<{ Bindings: Env; Variables: { user: UserRow } }>();

const PRODUCTION_ORIGINS = new Set(["https://jekluy.pages.dev"]);

function isAllowedCorsOrigin(origin: string, env: Env): boolean {
  if (!origin) return false;
  if (PRODUCTION_ORIGINS.has(origin)) return true;
  const miniappUrl = (env.MINIAPP_URL || "").trim();
  if (miniappUrl) {
    try {
      if (new URL(miniappUrl).origin === origin) return true;
    } catch {
      // ignore invalid MINIAPP_URL
    }
  }
  if (
    env.DEV_BYPASS_AUTH === "true" &&
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return true;
  }
  return false;
}

function parsePositiveIntId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function parseJsonBody<T>(c: Context): Promise<{ ok: true; data: T } | { ok: false }> {
  try {
    const data = (await c.req.json()) as T;
    if (typeof data !== "object" || data === null) return { ok: false };
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
}

app.use(
  "*",
  cors({
    origin: (origin, c) => (isAllowedCorsOrigin(origin, c.env) ? origin : ""),
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "X-Dev-User-Id", "X-Dev-Username", "X-Dev-First-Name"],
  }),
);

app.onError((err, c) => {
  console.error("[Worker] Unhandled error:", err instanceof Error ? err.message : "unknown");
  return c.json({ detail: "Internal server error" }, 500);
});

// Liveness endpoint
app.get("/health", (c) => c.json({ status: "ok", runtime: "cloudflare-worker" }));

app.get("/health/ai", async (c) => {
  const cached = await getCachedAiStatus(c.env.DB);
  return c.json({ status: cached.status, cached: true });
});

// Serve uploaded receipts & payment QRs
app.get("/uploads/*", async (c) => {
  const key = c.req.path.replace(/^\/uploads\//, "");
  if (!key || key.includes("..")) return c.text("Invalid key", 400);
  const media = await getMedia(c.env, key);
  if (!media) return c.text("Not Found", 404);
  return new Response(media.data, {
    headers: {
      "Content-Type": media.contentType,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
});

// Telegram Bot Webhook (24/7)
app.post("/webhook/telegram", async (c) => {
  const secret = c.req.header("X-Telegram-Bot-Api-Secret-Token") || "";
  const expected = c.env.WEBHOOK_SECRET || "";
  if (!expected || !secret || !timingSafeEqual(secret, expected)) {
    return c.json({ detail: "Invalid Telegram webhook secret token" }, 403);
  }
  const parsed = await parseJsonBody<Parameters<typeof handleTelegramUpdate>[1]>(c);
  if (!parsed.ok) {
    return c.json({ detail: "Invalid JSON payload" }, 400);
  }
  c.executionCtx.waitUntil(handleTelegramUpdate(c.env, parsed.data));
  return c.json({ ok: true });
});

// WebSocket Multiplayer Room Upgrade
app.get("/ws/bills/:billId", async (c) => {
  const billId = c.req.param("billId");
  const initData = c.req.query("initData") || "";
  const devUserId = c.req.query("devUserId");

  let tgUser: TelegramUserData;
  if (c.env.DEV_BYPASS_AUTH === "true" && devUserId && /^\d+$/.test(devUserId)) {
    const id = Number.parseInt(devUserId, 10);
    tgUser = { id, first_name: `DevUser${id}` };
  } else {
    try {
      tgUser = await verifyTelegramInitData(initData, c.env.BOT_TOKEN);
    } catch (err) {
      return c.text(err instanceof Error ? err.message : "Unauthorized", 401);
    }
  }

  const user = await upsertUser(c.env.DB, tgUser);
  const bill = await buildBillDetail(c.env, billId);
  if (!bill) return c.text("Bill not found", 404);

  const stub = c.env.BILL_ROOM.get(c.env.BILL_ROOM.idFromName(billId));
  const headers = new Headers(c.req.raw.headers);
  headers.set("X-User-B64", encodeUtf8Base64(JSON.stringify(toUserPublic(user))));
  headers.set("X-Bill-Id", billId);

  const wsResp = await stub.fetch(new Request("https://room/connect", { headers }));
  if (wsResp.status === 101) {
    c.executionCtx.waitUntil(broadcastBillUpdate(c.env, billId, bill, "presence"));
  }
  return wsResp;
});

// Auth Middleware for /api/*
async function requireAuth(c: AppContext, next: () => Promise<void>) {
  const devBypass = c.env.DEV_BYPASS_AUTH === "true";
  const devIdHeader = c.req.header("X-Dev-User-Id");

  if (devBypass && devIdHeader && /^\d+$/.test(devIdHeader)) {
    const id = Number.parseInt(devIdHeader, 10);
    const user = await upsertUser(c.env.DB, {
      id,
      username: c.req.header("X-Dev-Username") ?? null,
      first_name: c.req.header("X-Dev-First-Name") || `DevUser${id}`,
    });
    c.set("user", user);
    return next();
  }

  const auth = c.req.header("Authorization") || "";
  const spaceIdx = auth.indexOf(" ");
  const scheme = spaceIdx > 0 ? auth.slice(0, spaceIdx).toLowerCase() : "";
  const credentials = spaceIdx > 0 ? auth.slice(spaceIdx + 1).trim() : "";

  if (scheme !== "tma" || !credentials) {
    return c.json({ detail: "Authorization header must use format: tma <initData>" }, 401);
  }

  try {
    const tgUser = await verifyTelegramInitData(credentials, c.env.BOT_TOKEN);
    const user = await upsertUser(c.env.DB, tgUser);
    c.set("user", user);
    return next();
  } catch (err) {
    const detail = err instanceof TelegramAuthError ? err.message : "Unauthorized";
    return c.json({ detail }, 401);
  }
}

app.use("/api/*", requireAuth);

// --- User Routes ---
app.get("/api/me", async (c) => {
  const cached = await getCachedAiStatus(c.env.DB);
  let aiStatus = cached.status;
  if (!cached.isFresh) {
    aiStatus = await probeAiAvailability(c.env);
    c.executionCtx.waitUntil(recordAiStatus(c.env.DB, aiStatus));
  }
  return c.json(toUserPublic(c.get("user"), getDailyScanLimit(c.env), aiStatus));
});

app.post("/api/me/payment-qr", async (c) => {
  const user = c.get("user");
  const form = await c.req.formData();
  const file: unknown = form.get("file");
  if (!isUploadedBlob(file)) {
    return c.json({ detail: "Missing uploaded file" }, 400);
  }
  const mime = (file.type || "image/jpeg").toLowerCase();
  if (mime !== "application/octet-stream" && !ALLOWED_IMAGE_MIMES.has(mime)) {
    return c.json({ detail: "Unsupported image type. Upload JPEG, PNG, or WebP." }, 400);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return c.json({ detail: "Uploaded file is empty." }, 400);
  if (bytes.length > MAX_QR_BYTES) {
    return c.json({ detail: "Payment QR image exceeds 5 MB limit." }, 413);
  }

  const qrUrl = await saveMedia(
    c.env,
    bytes,
    "payment_qr",
    mime === "application/octet-stream" ? "image/jpeg" : mime,
  );
  if (!qrUrl) {
    return c.json({ detail: "Payment QR image is too large. Please use a smaller image (<850 KB)." }, 413);
  }
  const oldQrUrl = user.payment_qr_url;
  await c.env.DB.prepare("UPDATE users SET payment_qr_url = ? WHERE telegram_id = ?")
    .bind(qrUrl, user.telegram_id)
    .run();

  if (oldQrUrl && oldQrUrl !== qrUrl) {
    c.executionCtx.waitUntil(deleteMediaByUrl(c.env, oldQrUrl));
  }

  const updated = (await c.env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?")
    .bind(user.telegram_id)
    .first<UserRow>())!;
  return c.json(toUserPublic(updated, getDailyScanLimit(c.env)));
});

// --- Bill Routes ---
app.get("/api/bills", async (c) => {
  const user = c.get("user");
  const summaries = await listUserBills(c.env.DB, user.telegram_id);
  return c.json(summaries);
});

app.post("/api/bills/demo", async (c) => {
  const user = c.get("user");
  const billId = await createDemoBill(c.env.DB, user.telegram_id);
  await pruneExcessBillsForHost(c.env, user.telegram_id);
  const detail = await buildBillDetail(c.env, billId);
  return c.json(detail, 201);
});

app.post("/api/bills/scan", async (c) => {
  const user = c.get("user");
  const form = await c.req.formData();
  const file: unknown = form.get("file");
  if (!isUploadedBlob(file)) {
    return c.json({ detail: "Missing uploaded receipt file" }, 400);
  }

  const mime = (file.type || "image/jpeg").toLowerCase();
  if (mime !== "application/octet-stream" && !ALLOWED_IMAGE_MIMES.has(mime)) {
    return c.json({ detail: "Unsupported image format. Upload JPEG, PNG, or WebP." }, 400);
  }
  const safeMime = mime === "application/octet-stream" ? "image/jpeg" : mime;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) return c.json({ detail: "Uploaded receipt image is empty." }, 400);
  if (bytes.length > MAX_RECEIPT_BYTES) {
    return c.json({ detail: "Receipt image exceeds 8 MB limit." }, 413);
  }

  let ocrResult;
  let fromCache = false;
  try {
    const res = await extractReceiptWithCache(c.env, bytes, safeMime, user);
    ocrResult = res.result;
    fromCache = res.fromCache;
    if (!fromCache) {
      c.executionCtx.waitUntil(recordAiStatus(c.env.DB, "ready"));
    }
  } catch (err) {
    if (err instanceof DailyScanQuotaError) {
      return c.json({ detail: err.message }, 429);
    }
    if (err instanceof OCRProviderError) {
      console.error("[OCR] Provider error:", err.message);
      const lower = err.message.toLowerCase();
      const isBusy =
        lower.includes("503") ||
        lower.includes("429") ||
        lower.includes("overloaded") ||
        lower.includes("high demand") ||
        lower.includes("timeout") ||
        lower.includes("all configured ocr providers failed");
      if (isBusy) {
        c.executionCtx.waitUntil(recordAiStatus(c.env.DB, "high_load"));
      }
      return c.json(
        {
          detail: isBusy
            ? "AI scanners are temporarily busy right now. Please wait a few seconds and try again."
            : "Couldn't read that receipt clearly. Please try again with a brighter photo.",
        },
        502,
      );
    }
    console.error("[OCR] Unexpected error:", err);
    return c.json({ detail: "Receipt scan failed. Please try again." }, 502);
  }

  const receiptUrl = await saveMedia(c.env, bytes, "receipts", safeMime);
  const billId = await createBillFromOcr(c.env.DB, user.telegram_id, ocrResult, receiptUrl);
  await pruneExcessBillsForHost(c.env, user.telegram_id);
  const detail = await buildBillDetail(c.env, billId, {
    ocrFromCache: fromCache,
    ocrConfidenceScore: ocrResult.confidence_score,
  });
  return c.json(detail, 201);
});

app.delete("/api/bills/:billId", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const outcome = await deleteBillForUser(c.env, billId, user.telegram_id);
  if (outcome === "not_found") {
    return c.json({ detail: "Bill not found" }, 404);
  }
  if (outcome === "left") {
    await snapshotAndBroadcast(c, billId);
  } else if (outcome === "deleted") {
    c.executionCtx.waitUntil(closeBillRoom(c.env, billId));
  }
  return c.json({ ok: true, action: outcome });
});

app.get("/api/bills/:billId", async (c) => {
  const billId = c.req.param("billId");
  const activeUsers = await getRoomActiveUsers(c.env, billId);
  const detail = await buildBillDetail(c.env, billId, { activeUsers });
  if (!detail) return c.json({ detail: "Bill not found" }, 404);
  return c.json(detail);
});

async function snapshotAndBroadcast(c: AppContext, billId: string) {
  const activeUsers = await getRoomActiveUsers(c.env, billId);
  const detail = await buildBillDetail(c.env, billId, { activeUsers });
  if (!detail) return null;
  c.executionCtx.waitUntil(broadcastBillUpdate(c.env, billId, detail, "bill_update"));
  return detail;
}

app.patch("/api/bills/:billId", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);
  if (bill.host_telegram_id !== user.telegram_id) {
    return c.json({ detail: "Only the bill host can modify bill details or items" }, 403);
  }

  const parsed = await parseJsonBody<Record<string, unknown>>(c);
  if (!parsed.ok) return c.json({ detail: "Invalid JSON payload" }, 400);
  const body = parsed.data;

  if ("status" in body && body.status !== undefined && !isValidBillStatus(body.status)) {
    return c.json({ detail: "Invalid status. Must be draft, claiming, or settled." }, 400);
  }

  const numericFields = [
    "subtotal_minor",
    "tax_minor",
    "service_charge_minor",
    "discount_minor",
    "grand_total_minor",
  ] as const;
  for (const field of numericFields) {
    if (field in body && body[field] !== undefined) {
      const n = Number(body[field]);
      if (!Number.isFinite(n)) {
        return c.json({ detail: `Invalid numeric value for ${field}` }, 400);
      }
    }
  }

  const sets: string[] = [];
  const vals: unknown[] = [];

  const allowMap: Record<string, (v: unknown) => unknown> = {
    merchant_name: (v) => (v === null ? null : String(v)),
    currency_code: (v) => String(v).toUpperCase().slice(0, 8),
    subtotal_minor: (v) => Math.max(0, Math.round(Number(v))),
    tax_minor: (v) => Math.max(0, Math.round(Number(v))),
    service_charge_minor: (v) => Math.max(0, Math.round(Number(v))),
    discount_minor: (v) => Math.max(0, Math.round(Number(v))),
    grand_total_minor: (v) => Math.max(0, Math.round(Number(v))),
    proportional_tax: (v) => (v ? 1 : 0),
    status: (v) => String(v),
    inline_message_id: (v) => (v === null ? null : String(v)),
  };

  for (const [k, transform] of Object.entries(allowMap)) {
    if (k in body && body[k] !== undefined) {
      sets.push(`${k} = ?`);
      vals.push(transform(body[k]));
    }
  }

  if (sets.length > 0) {
    vals.push(billId);
    await c.env.DB.prepare(`UPDATE bills SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...vals)
      .run();
  }

  const detail = await snapshotAndBroadcast(c, billId);
  return c.json(detail);
});

app.post("/api/bills/:billId/items", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);
  if (bill.host_telegram_id !== user.telegram_id) {
    return c.json({ detail: "Only the bill host can modify bill details or items" }, 403);
  }

  const parsed = await parseJsonBody<{
    name?: string;
    quantity?: number;
    unit_price_minor?: number;
    total_price_minor?: number;
    sort_order?: number;
  }>(c);
  if (!parsed.ok) return c.json({ detail: "Invalid JSON payload" }, 400);
  const body = parsed.data;
  const name = (body.name || "").trim();
  if (!name) return c.json({ detail: "Item name is required" }, 400);
  const rawQty = Number(body.quantity ?? 1);
  const rawUnit = Number(body.unit_price_minor ?? 0);
  const rawTotal = body.total_price_minor !== undefined ? Number(body.total_price_minor) : null;
  if (
    !Number.isFinite(rawQty) ||
    !Number.isFinite(rawUnit) ||
    (rawTotal !== null && !Number.isFinite(rawTotal))
  ) {
    return c.json({ detail: "Invalid numeric item fields" }, 400);
  }
  const quantity = Math.max(1, Math.round(rawQty));
  const unitPrice = Math.max(0, Math.round(rawUnit));
  const totalPrice = rawTotal !== null ? Math.max(0, Math.round(rawTotal)) : unitPrice * quantity;

  const cnt = await c.env.DB.prepare("SELECT COUNT(*) as c FROM bill_items WHERE bill_id = ?")
    .bind(billId)
    .first<{ c: number }>();
  const sortOrder = body.sort_order ?? cnt?.c ?? 0;

  await c.env.DB.prepare(
    `INSERT INTO bill_items (bill_id, name, quantity, unit_price_minor, total_price_minor, sort_order)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(billId, name, quantity, unitPrice, totalPrice, sortOrder)
    .run();

  const detail = await snapshotAndBroadcast(c, billId);
  return c.json(detail, 201);
});

app.patch("/api/bills/:billId/items/:itemId", async (c) => {
  const billId = c.req.param("billId");
  const itemId = parsePositiveIntId(c.req.param("itemId"));
  if (!itemId) return c.json({ detail: "Invalid item ID" }, 400);
  const user = c.get("user");

  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);
  if (bill.host_telegram_id !== user.telegram_id) {
    return c.json({ detail: "Only the bill host can modify bill details or items" }, 403);
  }

  const item = await c.env.DB.prepare("SELECT * FROM bill_items WHERE id = ? AND bill_id = ?")
    .bind(itemId, billId)
    .first<BillItemRow>();
  if (!item) return c.json({ detail: "Bill item not found" }, 404);

  const parsed = await parseJsonBody<Partial<BillItemRow>>(c);
  if (!parsed.ok) return c.json({ detail: "Invalid JSON payload" }, 400);
  const body = parsed.data;

  for (const field of ["quantity", "unit_price_minor", "total_price_minor", "sort_order"] as const) {
    if (body[field] !== undefined && !Number.isFinite(Number(body[field]))) {
      return c.json({ detail: `Invalid numeric value for ${field}` }, 400);
    }
  }
  const nextName = body.name !== undefined ? String(body.name).trim() : item.name;
  const nextQty =
    body.quantity !== undefined ? Math.max(1, Math.round(Number(body.quantity))) : item.quantity;
  const nextUnit =
    body.unit_price_minor !== undefined
      ? Math.max(0, Math.round(Number(body.unit_price_minor)))
      : item.unit_price_minor;
  const nextTotal =
    body.total_price_minor !== undefined
      ? Math.max(0, Math.round(Number(body.total_price_minor)))
      : body.quantity !== undefined || body.unit_price_minor !== undefined
        ? nextUnit * nextQty
        : item.total_price_minor;
  const nextSort = body.sort_order !== undefined ? Number(body.sort_order) : item.sort_order;

  await c.env.DB.prepare(
    `UPDATE bill_items
     SET name = ?, quantity = ?, unit_price_minor = ?, total_price_minor = ?, sort_order = ?
     WHERE id = ?`,
  )
    .bind(nextName, nextQty, nextUnit, nextTotal, nextSort, itemId)
    .run();

  if (body.name !== undefined && nextName !== item.name && bill.merchant_name) {
    c.executionCtx.waitUntil(
      recordMerchantMenuCorrection(c.env.DB, bill.merchant_name, item.name, nextName),
    );
  }

  const detail = await snapshotAndBroadcast(c, billId);
  return c.json(detail);
});

app.delete("/api/bills/:billId/items/:itemId", async (c) => {
  const billId = c.req.param("billId");
  const itemId = parsePositiveIntId(c.req.param("itemId"));
  if (!itemId) return c.json({ detail: "Invalid item ID" }, 400);
  const user = c.get("user");

  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);
  if (bill.host_telegram_id !== user.telegram_id) {
    return c.json({ detail: "Only the bill host can modify bill details or items" }, 403);
  }

  const res = await c.env.DB.prepare("DELETE FROM bill_items WHERE id = ? AND bill_id = ?")
    .bind(itemId, billId)
    .run();
  if ((res.meta.changes ?? 0) === 0) {
    return c.json({ detail: "Bill item not found" }, 404);
  }

  const detail = await snapshotAndBroadcast(c, billId);
  return c.json(detail);
});

app.post("/api/bills/:billId/items/:itemId/claim", async (c) => {
  const billId = c.req.param("billId");
  const itemId = parsePositiveIntId(c.req.param("itemId"));
  if (!itemId) return c.json({ detail: "Invalid item ID" }, 400);
  const user = c.get("user");

  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);
  if (bill.status === "settled") {
    return c.json({ detail: "Cannot modify claims on a settled bill" }, 409);
  }

  const item = await c.env.DB.prepare("SELECT id FROM bill_items WHERE id = ? AND bill_id = ?")
    .bind(itemId, billId)
    .first();
  if (!item) return c.json({ detail: "Bill item not found" }, 404);

  const body = (await c.req.json().catch(() => ({}))) as { share_weight?: string | number | null };
  const existing = await c.env.DB.prepare(
    "SELECT id FROM item_claims WHERE bill_item_id = ? AND user_telegram_id = ?",
  )
    .bind(itemId, user.telegram_id)
    .first<{ id: number }>();

  const sw = body.share_weight;
  if (sw === undefined || sw === null) {
    if (existing) {
      await c.env.DB.prepare("DELETE FROM item_claims WHERE id = ?").bind(existing.id).run();
    } else {
      await c.env.DB.prepare(
        `INSERT INTO item_claims (bill_item_id, user_telegram_id, share_weight, created_at)
         VALUES (?, ?, '1', ?)
         ON CONFLICT(bill_item_id, user_telegram_id) DO UPDATE SET share_weight = excluded.share_weight`,
      )
        .bind(itemId, user.telegram_id, new Date().toISOString())
        .run();
    }
  } else if (sw === 0 || (typeof sw === "string" && sw.trim() === "0")) {
    if (existing) {
      await c.env.DB.prepare("DELETE FROM item_claims WHERE id = ?").bind(existing.id).run();
    }
  } else {
    if (
      (typeof sw !== "string" && typeof sw !== "number") ||
      !isValidShareWeight(sw)
    ) {
      return c.json(
        { detail: "Invalid share_weight. Must be a positive number with up to 4 digits and 4 decimal places." },
        400,
      );
    }
    const weightStr = String(sw).trim();
    await c.env.DB.prepare(
      `INSERT INTO item_claims (bill_item_id, user_telegram_id, share_weight, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(bill_item_id, user_telegram_id) DO UPDATE SET share_weight = excluded.share_weight`,
    )
      .bind(itemId, user.telegram_id, weightStr, new Date().toISOString())
      .run();
  }

  const detail = await snapshotAndBroadcast(c, billId);
  return c.json(detail);
});

app.post("/api/bills/:billId/settlements/mark-paid", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const bill = await c.env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);

  const parsed = await parseJsonBody<{ user_telegram_id?: number | null; is_paid?: boolean }>(c);
  if (!parsed.ok) return c.json({ detail: "Invalid JSON payload" }, 400);
  const body = parsed.data;
  const targetUid = body.user_telegram_id || user.telegram_id;
  const isPaid = body.is_paid ?? true;

  if (targetUid !== user.telegram_id && bill.host_telegram_id !== user.telegram_id) {
    return c.json({ detail: "Only the host can mark another participant's share as paid" }, 403);
  }

  const currentDetail = await buildBillDetail(c.env, billId);
  const participant = currentDetail?.participants.find((p) => p.user.telegram_id === targetUid);
  if (!participant) {
    return c.json({ detail: "Participant has no claimed items on this bill" }, 404);
  }

  const paidAt = isPaid ? new Date().toISOString() : null;
  await c.env.DB.prepare(
    `INSERT INTO bill_settlements (bill_id, user_telegram_id, amount_minor, is_paid, paid_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(bill_id, user_telegram_id)
     DO UPDATE SET amount_minor = excluded.amount_minor, is_paid = excluded.is_paid, paid_at = excluded.paid_at`,
  )
    .bind(billId, targetUid, participant.total_minor, isPaid ? 1 : 0, paidAt)
    .run();

  const detail = await snapshotAndBroadcast(c, billId);
  if (isPaid && targetUid === user.telegram_id && user.telegram_id !== bill.host_telegram_id) {
    c.executionCtx.waitUntil(notifyHostGuestMarkedPaid(c.env, billId, user.telegram_id));
  }
  return c.json(detail);
});

app.post("/api/bills/:billId/lock-share", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const bill = await c.env.DB.prepare("SELECT host_telegram_id FROM bills WHERE id = ?")
    .bind(billId)
    .first<{ host_telegram_id: number }>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);

  const shouldNotify = user.telegram_id !== bill.host_telegram_id;
  if (shouldNotify) {
    c.executionCtx.waitUntil(notifyHostGuestLockedShare(c.env, billId, user.telegram_id));
  }
  return c.json({ ok: true, notified_host: shouldNotify });
});

app.post("/api/bills/:billId/post-summary", async (c) => {
  const billId = c.req.param("billId");
  const user = c.get("user");
  const bill = await c.env.DB.prepare("SELECT id, host_telegram_id FROM bills WHERE id = ?")
    .bind(billId)
    .first<{ id: string; host_telegram_id: number }>();
  if (!bill) return c.json({ detail: "Bill not found" }, 404);

  if (bill.host_telegram_id !== user.telegram_id) {
    const participantRow = await c.env.DB.prepare(
      `SELECT 1 as ok FROM item_claims ic
       INNER JOIN bill_items bi ON bi.id = ic.bill_item_id
       WHERE bi.bill_id = ? AND ic.user_telegram_id = ?
       UNION ALL
       SELECT 1 as ok FROM bill_settlements
       WHERE bill_id = ? AND user_telegram_id = ?
       LIMIT 1`,
    )
      .bind(billId, user.telegram_id, billId, user.telegram_id)
      .first<{ ok: number }>();
    if (!participantRow) {
      return c.json({ detail: "Only the bill host or participants can post a summary" }, 403);
    }
  }

  try {
    const res = await postBillSummaryToTelegram(c.env, billId);
    if (!res) return c.json({ detail: "Bill not found" }, 404);
    return c.json(res);
  } catch (err) {
    console.error("[Telegram] post-summary error:", err instanceof Error ? err.message : "unknown");
    return c.json({ detail: "Failed to post bill summary to Telegram" }, 502);
  }
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(purgeExpiredData(env, 30));
  },
};
