import { buildTmeDeepLink, escapeHtml, formatMinorAmount, generateBillId } from "./formatters";
import { normalizeKhmerText } from "./postprocess";
import { calculateSettlement } from "./settlement";
import type { TelegramUserData } from "./telegramAuth";
import type {
  AiStatus,
  BillItemRow,
  BillRow,
  BillSettlementRow,
  Env,
  ItemClaimRow,
  OCRReceiptResult,
  UserPublic,
  UserRow,
} from "./types";

const ALLOWED_MIMES: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

export function getDailyScanLimit(env?: Pick<Env, "DAILY_SCAN_LIMIT">): number {
  return Number.parseInt(env?.DAILY_SCAN_LIMIT || "10", 10) || 10;
}

const AI_STATUS_CACHE_KEY = "__system_ai_status__";
const AI_READY_TTL_MS = 10 * 60 * 1000; // Re-probe at most once every 10 minutes when healthy
const AI_HIGH_LOAD_TTL_MS = 2 * 60 * 1000; // Re-probe every 2 minutes when under high load

export async function recordAiStatus(db: D1Database, status: AiStatus): Promise<void> {
  try {
    await db
      .prepare("INSERT OR REPLACE INTO ocr_cache (sha256, result_json, created_at) VALUES (?, ?, ?)")
      .bind(AI_STATUS_CACHE_KEY, JSON.stringify({ status }), new Date().toISOString())
      .run();
  } catch {
    // Non-fatal telemetry write
  }
}

export async function getCachedAiStatus(
  db: D1Database,
): Promise<{ status: AiStatus; isFresh: boolean }> {
  try {
    const row = await db
      .prepare("SELECT result_json, created_at FROM ocr_cache WHERE sha256 = ?")
      .bind(AI_STATUS_CACHE_KEY)
      .first<{ result_json: string; created_at: string }>();
    if (!row) return { status: "ready", isFresh: false };
    const parsed = JSON.parse(row.result_json) as { status?: AiStatus };
    const status: AiStatus = parsed.status === "high_load" ? "high_load" : "ready";
    const ageMs = Date.now() - Date.parse(row.created_at);
    const ttl = status === "high_load" ? AI_HIGH_LOAD_TTL_MS : AI_READY_TTL_MS;
    const isFresh = Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttl;
    return { status, isFresh };
  } catch {
    return { status: "ready", isFresh: false };
  }
}

export function toUserPublic(
  u: UserRow,
  dailyScanLimit?: number,
  aiStatus?: AiStatus,
): UserPublic {
  const today = new Date().toISOString().slice(0, 10);
  const usedToday = u.last_scan_date === today ? u.daily_scan_count : 0;
  return {
    telegram_id: u.telegram_id,
    username: u.username,
    first_name: u.first_name,
    avatar_url: u.avatar_url,
    payment_qr_url: u.payment_qr_url,
    daily_scan_count: usedToday,
    ...(dailyScanLimit !== undefined ? { daily_scan_limit: dailyScanLimit } : {}),
    ...(aiStatus !== undefined ? { ai_status: aiStatus } : {}),
  };
}

export async function upsertUser(db: D1Database, tg: TelegramUserData): Promise<UserRow> {
  const row = await db
    .prepare(
      `INSERT INTO users (telegram_id, username, first_name, avatar_url)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(telegram_id) DO UPDATE SET
         username = excluded.username,
         first_name = COALESCE(NULLIF(excluded.first_name, ''), users.first_name),
         avatar_url = COALESCE(excluded.avatar_url, users.avatar_url)
       RETURNING *`,
    )
    .bind(tg.id, tg.username ?? null, tg.first_name || "", tg.photo_url ?? null)
    .first<UserRow>();

  return row!;
}

const MAX_D1_MEDIA_BYTES = 850 * 1024; // Stay safely under Cloudflare D1's 1 MB SQL/BLOB limit

export async function saveMedia(
  env: Env,
  bytes: Uint8Array,
  folder: string,
  contentType: string,
): Promise<string | null> {
  const ext = ALLOWED_MIMES[contentType.toLowerCase()] ?? ".jpg";
  const key = `${folder}/${crypto.randomUUID().replace(/-/g, "")}${ext}`;

  if (env.MEDIA_BUCKET) {
    await env.MEDIA_BUCKET.put(key, bytes, {
      httpMetadata: { contentType },
    });
    return `/uploads/${key}`;
  }

  if (bytes.byteLength > MAX_D1_MEDIA_BYTES) {
    // Skip persisting oversized image in D1 so OCR scan still succeeds cleanly
    return null;
  }

  try {
    await env.DB.prepare(
      "INSERT INTO media_files (key, content_type, data, created_at) VALUES (?, ?, ?, ?)",
    )
      .bind(key, contentType, bytes, new Date().toISOString())
      .run();
    return `/uploads/${key}`;
  } catch {
    return null;
  }
}

export async function deleteMediaByUrl(env: Env, mediaUrl: string | null | undefined): Promise<void> {
  if (!mediaUrl || !mediaUrl.startsWith("/uploads/")) return;
  const key = mediaUrl.slice("/uploads/".length);
  if (!key || key.includes("..")) return;
  try {
    if (env.MEDIA_BUCKET) {
      await env.MEDIA_BUCKET.delete(key);
    } else {
      await env.DB.prepare("DELETE FROM media_files WHERE key = ?").bind(key).run();
    }
  } catch {
    // Non-fatal media cleanup failure
  }
}

export async function getMedia(
  env: Env,
  key: string,
): Promise<{ data: ArrayBuffer | ReadableStream; contentType: string } | null> {
  if (env.MEDIA_BUCKET) {
    const obj = await env.MEDIA_BUCKET.get(key);
    if (!obj) return null;
    return {
      data: obj.body,
      contentType: obj.httpMetadata?.contentType || "image/jpeg",
    };
  }

  const row = await env.DB.prepare("SELECT content_type, data FROM media_files WHERE key = ?")
    .bind(key)
    .first<{ content_type: string; data: ArrayBuffer | number[] }>();

  if (!row) return null;
  const buf =
    row.data instanceof ArrayBuffer
      ? row.data
      : new Uint8Array(row.data as number[]).buffer;
  return { data: buf, contentType: row.content_type };
}

export async function createBillFromOcr(
  db: D1Database,
  hostId: number,
  ocr: OCRReceiptResult,
  receiptUrl: string | null,
): Promise<string> {
  const billId = generateBillId();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO bills (
        id, host_telegram_id, merchant_name, currency_code, receipt_image_url,
        subtotal_minor, tax_minor, service_charge_minor, discount_minor,
        grand_total_minor, proportional_tax, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'draft', ?)`,
    )
    .bind(
      billId,
      hostId,
      ocr.merchant_name,
      ocr.currency_code.toUpperCase(),
      receiptUrl,
      ocr.subtotal_minor,
      ocr.tax_minor,
      ocr.service_charge_minor,
      ocr.discount_minor,
      ocr.grand_total_minor,
      now,
    )
    .run();

  if (ocr.items.length > 0) {
    const stmts = ocr.items.map((item, idx) =>
      db
        .prepare(
          `INSERT INTO bill_items (bill_id, name, quantity, unit_price_minor, total_price_minor, sort_order)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(billId, item.name, item.quantity, item.unit_price_minor, item.total_price_minor, idx),
    );
    await db.batch(stmts);
  }

  return billId;
}

const DEMO_FRIENDS = [
  { telegram_id: 9000000001, username: "alex_demo", first_name: "Alex" },
  { telegram_id: 9000000002, username: "maya_demo", first_name: "Maya" },
  { telegram_id: 9000000003, username: "dara_demo", first_name: "Dara" },
];

const DEMO_ITEMS = [
  {
    name: "Wagyu Beef Tataki",
    quantity: 1,
    unit_price_minor: 1850,
    total_price_minor: 1850,
    claims: [
      [9000000001, "1"],
      [9000000002, "1"],
    ],
  },
  {
    name: "Truffle Edamame",
    quantity: 1,
    unit_price_minor: 800,
    total_price_minor: 800,
    claims: [
      [9000000001, "1"],
      [9000000002, "1"],
      [9000000003, "1"],
    ],
  },
  {
    name: "Sapporo Draft Beer",
    quantity: 3,
    unit_price_minor: 600,
    total_price_minor: 1800,
    claims: [
      [9000000001, "1"],
      [9000000003, "1"],
    ],
  },
  {
    name: "Salmon Sashimi Platter",
    quantity: 1,
    unit_price_minor: 1600,
    total_price_minor: 1600,
    claims: [[9000000002, "1"]],
  },
  {
    name: "Spicy Tuna Roll",
    quantity: 2,
    unit_price_minor: 550,
    total_price_minor: 1100,
    claims: [],
  },
  {
    name: "Matcha Tiramisu",
    quantity: 1,
    unit_price_minor: 800,
    total_price_minor: 800,
    claims: [],
  },
] as const;

export async function createDemoBill(db: D1Database, hostId: number): Promise<string> {
  for (const f of DEMO_FRIENDS) {
    await db
      .prepare(
        "INSERT OR IGNORE INTO users (telegram_id, username, first_name) VALUES (?, ?, ?)",
      )
      .bind(f.telegram_id, f.username, f.first_name)
      .run();
  }

  const billId = generateBillId();
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO bills (
        id, host_telegram_id, merchant_name, currency_code,
        subtotal_minor, tax_minor, service_charge_minor, discount_minor,
        grand_total_minor, proportional_tax, status, created_at
      ) VALUES (?, ?, 'Sora Kitchen & Grill', 'USD', 7950, 795, 795, 0, 9540, 1, 'claiming', ?)`,
    )
    .bind(billId, hostId, now)
    .run();

  for (let idx = 0; idx < DEMO_ITEMS.length; idx++) {
    const spec = DEMO_ITEMS[idx];
    const insertRes = await db
      .prepare(
        `INSERT INTO bill_items (bill_id, name, quantity, unit_price_minor, total_price_minor, sort_order)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(billId, spec.name, spec.quantity, spec.unit_price_minor, spec.total_price_minor, idx)
      .run();
    const itemId = Number(insertRes.meta.last_row_id);

    for (const [uid, weight] of spec.claims) {
      await db
        .prepare(
          `INSERT INTO item_claims (bill_item_id, user_telegram_id, share_weight, created_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(itemId, uid, weight, now)
        .run();
    }
  }

  return billId;
}

export interface BillDetailPayload {
  id: string;
  host_telegram_id: number;
  host: UserPublic;
  merchant_name: string | null;
  currency_code: string;
  receipt_image_url: string | null;
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  grand_total_minor: number;
  proportional_tax: boolean;
  status: BillRow["status"];
  inline_message_id: string | null;
  share_url: string | null;
  created_at: string;
  items: Array<
    BillItemRow & {
      claims: Array<{
        id: number;
        bill_item_id: number;
        user_telegram_id: number;
        share_weight: string;
      }>;
    }
  >;
  participants: Array<{
    user: UserPublic;
    subtotal_minor: number;
    tax_minor: number;
    service_charge_minor: number;
    discount_minor: number;
    total_minor: number;
    rounding_adjustment_minor: number;
    is_paid: boolean;
    paid_at: string | null;
  }>;
  settlement: Omit<ReturnType<typeof calculateSettlement>, "participants">;
  math_mismatch_minor: number;
  active_users: UserPublic[];
  active_count: number;
  ocr_from_cache?: boolean | null;
  ocr_confidence_score?: number | null;
}

export async function buildBillDetail(
  env: Env,
  billId: string,
  options: {
    activeUsers?: UserPublic[];
    ocrFromCache?: boolean | null;
    ocrConfidenceScore?: number | null;
  } = {},
): Promise<BillDetailPayload | null> {
  const bill = await env.DB.prepare("SELECT * FROM bills WHERE id = ?")
    .bind(billId)
    .first<BillRow>();
  if (!bill) return null;

  const [hostRow, itemsRes, claimsRes, settlementsRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM users WHERE telegram_id = ?")
      .bind(bill.host_telegram_id)
      .first<UserRow>(),
    env.DB.prepare("SELECT * FROM bill_items WHERE bill_id = ? ORDER BY sort_order ASC, id ASC")
      .bind(billId)
      .all<BillItemRow>(),
    env.DB.prepare(
      `SELECT ic.* FROM item_claims ic
       INNER JOIN bill_items bi ON bi.id = ic.bill_item_id
       WHERE bi.bill_id = ?`,
    )
      .bind(billId)
      .all<ItemClaimRow>(),
    env.DB.prepare("SELECT * FROM bill_settlements WHERE bill_id = ?")
      .bind(billId)
      .all<BillSettlementRow>(),
  ]);

  const items = itemsRes.results ?? [];
  const claims = claimsRes.results ?? [];
  const settlementRows = settlementsRes.results ?? [];

  const claimsByItem = new Map<number, ItemClaimRow[]>();
  const userIds = new Set<number>([bill.host_telegram_id]);
  for (const c of claims) {
    const arr = claimsByItem.get(c.bill_item_id) ?? [];
    arr.push(c);
    claimsByItem.set(c.bill_item_id, arr);
    userIds.add(c.user_telegram_id);
  }
  const settlementByUid = new Map<number, BillSettlementRow>();
  for (const s of settlementRows) {
    settlementByUid.set(s.user_telegram_id, s);
    userIds.add(s.user_telegram_id);
  }

  const usersById = new Map<number, UserPublic>();
  if (hostRow) usersById.set(hostRow.telegram_id, toUserPublic(hostRow));
  const missingIds = Array.from(userIds).filter((id) => !usersById.has(id));
  const CHUNK_SIZE = 50; // Stay safely under D1's 100 bound-parameter limit
  for (let i = 0; i < missingIds.length; i += CHUNK_SIZE) {
    const chunk = missingIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    const uRes = await env.DB.prepare(
      `SELECT * FROM users WHERE telegram_id IN (${placeholders})`,
    )
      .bind(...chunk)
      .all<UserRow>();
    for (const u of uRes.results ?? []) {
      usersById.set(u.telegram_id, toUserPublic(u));
    }
  }

  const calc = calculateSettlement({
    items: items.map((it) => ({
      ...it,
      claims: (claimsByItem.get(it.id) ?? []).map((c) => ({
        user_telegram_id: c.user_telegram_id,
        share_weight: c.share_weight,
      })),
    })),
    tax_minor: bill.tax_minor,
    service_charge_minor: bill.service_charge_minor,
    discount_minor: bill.discount_minor,
    grand_total_minor: bill.grand_total_minor,
    proportional_tax: Boolean(bill.proportional_tax),
  });

  const { participants: rawParticipants, ...summary } = calc;

  const participants = rawParticipants.map((p) => {
    const user = usersById.get(p.user_telegram_id) ?? {
      telegram_id: p.user_telegram_id,
      username: null,
      first_name: `User ${p.user_telegram_id}`,
      avatar_url: null,
      payment_qr_url: null,
    };
    const paidRow = settlementByUid.get(p.user_telegram_id);
    return {
      user,
      subtotal_minor: p.subtotal_minor,
      tax_minor: p.tax_minor,
      service_charge_minor: p.service_charge_minor,
      discount_minor: p.discount_minor,
      total_minor: p.total_minor,
      rounding_adjustment_minor: p.rounding_adjustment_minor,
      is_paid: Boolean(paidRow?.is_paid),
      paid_at: paidRow?.paid_at ?? null,
    };
  });

  const activeUsers = options.activeUsers ?? [];
  const shareUrl = env.BOT_USERNAME?.trim()
    ? buildTmeDeepLink(env.BOT_USERNAME, env.MINIAPP_SHORT_NAME || "app", bill.id)
    : null;

  return {
    id: bill.id,
    host_telegram_id: bill.host_telegram_id,
    host: usersById.get(bill.host_telegram_id) ?? {
      telegram_id: bill.host_telegram_id,
      username: null,
      first_name: "Host",
      avatar_url: null,
      payment_qr_url: null,
    },
    merchant_name: bill.merchant_name,
    currency_code: bill.currency_code,
    receipt_image_url: bill.receipt_image_url,
    subtotal_minor: bill.subtotal_minor,
    tax_minor: bill.tax_minor,
    service_charge_minor: bill.service_charge_minor,
    discount_minor: bill.discount_minor,
    grand_total_minor: bill.grand_total_minor,
    proportional_tax: Boolean(bill.proportional_tax),
    status: bill.status,
    inline_message_id: bill.inline_message_id,
    share_url: shareUrl,
    created_at: bill.created_at,
    items: items.map((it) => ({
      ...it,
      claims: (claimsByItem.get(it.id) ?? []).map((c) => ({
        id: c.id,
        bill_item_id: c.bill_item_id,
        user_telegram_id: c.user_telegram_id,
        share_weight: c.share_weight,
      })),
    })),
    participants,
    settlement: summary,
    math_mismatch_minor: calc.math_mismatch_minor,
    active_users: activeUsers,
    active_count: activeUsers.length,
    ocr_from_cache: options.ocrFromCache ?? null,
    ocr_confidence_score: options.ocrConfidenceScore ?? null,
  };
}

export const MAX_BILLS_PER_USER = 8;

export async function listUserBills(
  db: D1Database,
  userId: number,
  limit = MAX_BILLS_PER_USER,
) {
  const cutoffIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const res = await db
    .prepare(
      `SELECT DISTINCT b.* FROM bills b
       LEFT JOIN bill_items bi ON bi.bill_id = b.id
       LEFT JOIN item_claims ic ON ic.bill_item_id = bi.id
       LEFT JOIN bill_settlements bs ON bs.bill_id = b.id
       WHERE (b.host_telegram_id = ? OR ic.user_telegram_id = ? OR bs.user_telegram_id = ?)
         AND b.created_at >= ?
       ORDER BY b.created_at DESC
       LIMIT ?`,
    )
    .bind(userId, userId, userId, cutoffIso, limit)
    .all<BillRow>();

  const bills = res.results ?? [];
  const summaries = [];

  for (const bill of bills) {
    const [itemsRes, claimsRes] = await Promise.all([
      db.prepare("SELECT * FROM bill_items WHERE bill_id = ?").bind(bill.id).all<BillItemRow>(),
      db
        .prepare(
          `SELECT ic.* FROM item_claims ic
           INNER JOIN bill_items bi ON bi.id = ic.bill_item_id
           WHERE bi.bill_id = ?`,
        )
        .bind(bill.id)
        .all<ItemClaimRow>(),
    ]);
    const claimsByItem = new Map<number, ItemClaimRow[]>();
    for (const c of claimsRes.results ?? []) {
      const arr = claimsByItem.get(c.bill_item_id) ?? [];
      arr.push(c);
      claimsByItem.set(c.bill_item_id, arr);
    }
    const calc = calculateSettlement({
      items: (itemsRes.results ?? []).map((it) => ({
        ...it,
        claims: (claimsByItem.get(it.id) ?? []).map((c) => ({
          user_telegram_id: c.user_telegram_id,
          share_weight: c.share_weight,
        })),
      })),
      tax_minor: bill.tax_minor,
      service_charge_minor: bill.service_charge_minor,
      discount_minor: bill.discount_minor,
      grand_total_minor: bill.grand_total_minor,
      proportional_tax: Boolean(bill.proportional_tax),
    });

    const denom = calc.computed_grand_total_minor || bill.grand_total_minor;
    const pct =
      denom > 0
        ? Math.min(100, Math.max(0, Math.round((calc.claimed_total_minor * 100) / denom)))
        : calc.participants.length > 0
          ? 100
          : 0;

    summaries.push({
      id: bill.id,
      host_telegram_id: bill.host_telegram_id,
      merchant_name: bill.merchant_name,
      currency_code: bill.currency_code,
      grand_total_minor: bill.grand_total_minor,
      status: bill.status,
      created_at: bill.created_at,
      claimed_total_minor: calc.claimed_total_minor,
      claimed_percentage: pct,
      participant_count: calc.participants.length,
      is_host: bill.host_telegram_id === userId,
    });
  }

  return summaries;
}

export async function deleteBillById(
  env: Env,
  billId: string,
  receiptImageUrl?: string | null,
): Promise<void> {
  let mediaUrl = receiptImageUrl;
  if (mediaUrl === undefined) {
    const row = await env.DB.prepare("SELECT receipt_image_url FROM bills WHERE id = ?")
      .bind(billId)
      .first<{ receipt_image_url: string | null }>();
    mediaUrl = row?.receipt_image_url ?? null;
  }

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM item_claims WHERE bill_item_id IN (
         SELECT id FROM bill_items WHERE bill_id = ?
       )`,
    ).bind(billId),
    env.DB.prepare("DELETE FROM bill_items WHERE bill_id = ?").bind(billId),
    env.DB.prepare("DELETE FROM bill_settlements WHERE bill_id = ?").bind(billId),
    env.DB.prepare("DELETE FROM bills WHERE id = ?").bind(billId),
  ]);

  await deleteMediaByUrl(env, mediaUrl);
}

export async function pruneExcessBillsForHost(
  env: Env,
  hostId: number,
  maxBills = MAX_BILLS_PER_USER,
): Promise<number> {
  const res = await env.DB.prepare(
    `SELECT id, receipt_image_url FROM bills
     WHERE host_telegram_id = ?
     ORDER BY created_at DESC
     LIMIT 100 OFFSET ?`,
  )
    .bind(hostId, maxBills)
    .all<{ id: string; receipt_image_url: string | null }>();

  const excess = res.results ?? [];
  for (const row of excess) {
    await deleteBillById(env, row.id, row.receipt_image_url);
  }
  return excess.length;
}

export async function deleteBillForUser(
  env: Env,
  billId: string,
  userId: number,
): Promise<"deleted" | "left" | "not_found"> {
  const bill = await env.DB.prepare(
    "SELECT id, host_telegram_id, receipt_image_url FROM bills WHERE id = ?",
  )
    .bind(billId)
    .first<{ id: string; host_telegram_id: number; receipt_image_url: string | null }>();

  if (!bill) return "not_found";

  if (bill.host_telegram_id === userId) {
    await deleteBillById(env, bill.id, bill.receipt_image_url);
    return "deleted";
  }

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM item_claims
       WHERE user_telegram_id = ?
         AND bill_item_id IN (SELECT id FROM bill_items WHERE bill_id = ?)`,
    ).bind(userId, billId),
    env.DB.prepare(
      "DELETE FROM bill_settlements WHERE bill_id = ? AND user_telegram_id = ?",
    ).bind(billId, userId),
  ]);
  return "left";
}

export async function purgeExpiredData(env: Env, retentionDays = 30): Promise<void> {
  const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();

  if (env.MEDIA_BUCKET) {
    try {
      const expiredMedia = await env.DB.prepare(
        "SELECT receipt_image_url FROM bills WHERE created_at < ? AND receipt_image_url LIKE '/uploads/%'",
      )
        .bind(cutoffIso)
        .all<{ receipt_image_url: string }>();
      const keys = (expiredMedia.results ?? [])
        .map((r) => r.receipt_image_url.slice("/uploads/".length))
        .filter((k) => k && !k.includes(".."));
      if (keys.length > 0) {
        await env.MEDIA_BUCKET.delete(keys);
      }
    } catch {
      // Non-fatal R2 cleanup failure
    }
  }

  await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM item_claims WHERE bill_item_id IN (
         SELECT bi.id FROM bill_items bi
         INNER JOIN bills b ON b.id = bi.bill_id
         WHERE b.created_at < ?
       )`,
    ).bind(cutoffIso),
    env.DB.prepare(
      `DELETE FROM bill_items WHERE bill_id IN (SELECT id FROM bills WHERE created_at < ?)`,
    ).bind(cutoffIso),
    env.DB.prepare(
      `DELETE FROM bill_settlements WHERE bill_id IN (SELECT id FROM bills WHERE created_at < ?)`,
    ).bind(cutoffIso),
    env.DB.prepare("DELETE FROM bills WHERE created_at < ?").bind(cutoffIso),
    env.DB.prepare(
      "DELETE FROM media_files WHERE key LIKE 'receipts/%' AND created_at < ?",
    ).bind(cutoffIso),
    env.DB.prepare("DELETE FROM ocr_cache WHERE created_at < ?").bind(cutoffIso),
  ]);
}

export function formatSettlementSummaryHtml(detail: BillDetailPayload): string {
  const merchant = escapeHtml(detail.merchant_name || "JekLuy Bill");
  const totalStr = escapeHtml(formatMinorAmount(detail.grand_total_minor, detail.currency_code));
  const statusLabel = detail.status.charAt(0).toUpperCase() + detail.status.slice(1);

  const lines: string[] = [
    `🧾 <b>${merchant}</b> — <b>${totalStr}</b>`,
    `Status: <i>${escapeHtml(statusLabel)}</i>`,
    "",
  ];

  if (detail.participants.length > 0) {
    lines.push("<b>Per-Person Breakdown:</b>");
    for (const part of detail.participants) {
      const displayName = part.user.username
        ? `@${part.user.username}`
        : part.user.first_name || `User ${part.user.telegram_id}`;
      const owed = formatMinorAmount(part.total_minor, detail.currency_code);
      const emoji = part.is_paid ? "✅" : "⏳";
      const state = part.is_paid ? "Paid" : "Pending";
      lines.push(`${emoji} ${escapeHtml(displayName)}: <b>${escapeHtml(owed)}</b> (${state})`);
    }
  } else {
    lines.push("<i>No items claimed yet.</i>");
  }

  if (detail.settlement.unclaimed_total_minor > 0) {
    const unclaimed = formatMinorAmount(
      detail.settlement.unclaimed_total_minor,
      detail.currency_code,
    );
    lines.push(`\n⚠️ Unclaimed remaining: <b>${escapeHtml(unclaimed)}</b>`);
  }

  const taxMode = detail.proportional_tax
    ? "Proportional to each person's subtotal"
    : "Split evenly";
  lines.push(`\n📊 Tax/Fees/Discount: <i>${taxMode}</i>`);

  if (detail.settlement.rounding_adjustment_minor > 0) {
    const adj = formatMinorAmount(detail.settlement.rounding_adjustment_minor, detail.currency_code);
    lines.push(`⚖️ <i>${escapeHtml(adj)} automatically balanced</i>`);
  }

  return lines.join("\n");
}


export async function recordMerchantMenuCorrection(
  db: D1Database,
  merchantName: string | null,
  rawName: string,
  correctedName: string,
): Promise<void> {
  if (!merchantName) return;
  const merchantKey = normalizeKhmerText(merchantName).toLowerCase();
  const normRaw = normalizeKhmerText(rawName);
  const normCorrected = normalizeKhmerText(correctedName);
  if (!merchantKey || !normRaw || !normCorrected || normRaw === normCorrected) return;

  try {
    await db
      .prepare(
        `INSERT INTO merchant_menu_corrections (merchant_key, raw_name, corrected_name, use_count, updated_at)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(merchant_key, raw_name)
         DO UPDATE SET corrected_name = excluded.corrected_name,
                       use_count = merchant_menu_corrections.use_count + 1,
                       updated_at = excluded.updated_at`,
      )
      .bind(merchantKey, normRaw, normCorrected, new Date().toISOString())
      .run();
  } catch {
    // Non-fatal if table is still migrating
  }
}

export async function applyMerchantMenuCorrections(
  db: D1Database,
  ocr: OCRReceiptResult,
): Promise<OCRReceiptResult> {
  if (!ocr.merchant_name || ocr.items.length === 0) return ocr;
  const merchantKey = normalizeKhmerText(ocr.merchant_name).toLowerCase();
  if (!merchantKey) return ocr;

  try {
    const res = await db
      .prepare(
        "SELECT raw_name, corrected_name FROM merchant_menu_corrections WHERE merchant_key = ?",
      )
      .bind(merchantKey)
      .all<{ raw_name: string; corrected_name: string }>();

    const rows = res.results ?? [];
    if (rows.length === 0) return ocr;

    const map = new Map<string, string>();
    for (const r of rows) map.set(r.raw_name, r.corrected_name);

    return {
      ...ocr,
      items: ocr.items.map((item) => {
        const fixed = map.get(normalizeKhmerText(item.name));
        return fixed ? { ...item, name: fixed } : item;
      }),
    };
  } catch {
    return ocr;
  }
}
