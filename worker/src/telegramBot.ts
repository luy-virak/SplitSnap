import {
  buildBillDetail,
  createBillFromOcr,
  formatSettlementSummaryHtml,
  listUserBills,
  pruneExcessBillsForHost,
  saveMedia,
  upsertUser,
} from "./db";
import {
  buildMiniappUrl,
  buildTmeDeepLink,
  escapeHtml,
  formatMinorAmount,
} from "./formatters";
import { DailyScanQuotaError, extractReceiptWithCache } from "./ocr";
import type { BillRow, Env } from "./types";

const TELEGRAM_API_TIMEOUT_MS = 10_000;
const MAX_TELEGRAM_FILE_BYTES = 8 * 1024 * 1024; // 8 MB

async function tgApi<T = unknown>(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const resp = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(TELEGRAM_API_TIMEOUT_MS),
    body: JSON.stringify(payload),
  });
  let json: { ok?: boolean; result?: T; description?: string };
  try {
    json = (await resp.json()) as { ok?: boolean; result?: T; description?: string };
  } catch {
    throw new Error(`Telegram API ${method} returned non-JSON (HTTP ${resp.status})`);
  }
  if (!resp.ok || !json.ok) {
    throw new Error(json.description || `Telegram API ${method} failed (HTTP ${resp.status})`);
  }
  return json.result as T;
}

async function downloadTelegramFile(botToken: string, fileId: string): Promise<Uint8Array> {
  const fileInfo = await tgApi<{ file_path?: string; file_size?: number }>(botToken, "getFile", {
    file_id: fileId,
  });
  if (!fileInfo?.file_path) throw new Error("Telegram getFile returned no file_path");
  if (typeof fileInfo.file_size === "number" && fileInfo.file_size > MAX_TELEGRAM_FILE_BYTES) {
    throw new Error("Telegram file exceeds 8 MB limit");
  }

  const fileResp = await fetch(
    `https://api.telegram.org/file/bot${botToken}/${fileInfo.file_path}`,
    { signal: AbortSignal.timeout(TELEGRAM_API_TIMEOUT_MS) },
  );
  if (!fileResp.ok) throw new Error(`Failed to download Telegram file (${fileResp.status})`);
  const contentLength = Number(fileResp.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_TELEGRAM_FILE_BYTES) {
    throw new Error("Telegram file exceeds 8 MB limit");
  }
  const bytes = new Uint8Array(await fileResp.arrayBuffer());
  if (bytes.byteLength > MAX_TELEGRAM_FILE_BYTES) {
    throw new Error("Telegram file exceeds 8 MB limit");
  }
  return bytes;
}

export async function postBillSummaryToTelegram(env: Env, billId: string) {
  const detail = await buildBillDetail(env, billId);
  if (!detail) return null;

  const summaryHtml = formatSettlementSummaryHtml(detail);
  const replyMarkup = env.BOT_USERNAME?.trim()
    ? {
        inline_keyboard: [
          [
            {
              text: "Open Bill in JekLuy",
              url: buildTmeDeepLink(env.BOT_USERNAME, env.MINIAPP_SHORT_NAME || "app", billId),
            },
          ],
        ],
      }
    : undefined;

  if (detail.inline_message_id) {
    try {
      await tgApi(env.BOT_TOKEN, "editMessageText", {
        inline_message_id: detail.inline_message_id,
        text: summaryHtml,
        parse_mode: "HTML",
        reply_markup: replyMarkup,
      });
    } catch (err) {
      if (!String(err).toLowerCase().includes("message is not modified")) {
        throw err;
      }
    }
    return {
      ok: true,
      mode: "inline_edit" as const,
      inline_message_id: detail.inline_message_id,
      chat_id: null,
      summary_html: summaryHtml,
    };
  }

  await tgApi(env.BOT_TOKEN, "sendMessage", {
    chat_id: detail.host_telegram_id,
    text: summaryHtml,
    parse_mode: "HTML",
    reply_markup: replyMarkup,
  });

  return {
    ok: true,
    mode: "direct_message" as const,
    inline_message_id: null,
    chat_id: detail.host_telegram_id,
    summary_html: summaryHtml,
  };
}

export async function notifyHostGuestLockedShare(
  env: Env,
  billId: string,
  guestTelegramId: number,
): Promise<boolean> {
  const detail = await buildBillDetail(env, billId);
  if (!detail || detail.host_telegram_id === guestTelegramId) return false;

  const participant = detail.participants.find((p) => p.user.telegram_id === guestTelegramId);
  if (!participant) return false;

  const guestName = participant.user.username
    ? `@${participant.user.username}`
    : participant.user.first_name || `User ${guestTelegramId}`;
  const merchant = escapeHtml(detail.merchant_name || "your bill");
  const guestOwed = escapeHtml(formatMinorAmount(participant.total_minor, detail.currency_code));
  const claimedStr = escapeHtml(
    formatMinorAmount(detail.settlement.claimed_total_minor, detail.currency_code),
  );
  const totalStr = escapeHtml(formatMinorAmount(detail.grand_total_minor, detail.currency_code));
  const leftCount =
    detail.settlement.unclaimed_item_ids.length +
    detail.settlement.partially_claimed_item_ids.length;
  const leftNote =
    leftCount === 0
      ? "All items claimed!"
      : `${leftCount} ${leftCount === 1 ? "item" : "items"} left`;

  const text =
    `🔔 <b>${escapeHtml(guestName)}</b> just locked in their share on <b>${merchant}</b>!\n\n` +
    `💰 ${escapeHtml(guestName)}'s share: <b>${guestOwed}</b>\n` +
    `📊 Claimed so far: <b>${claimedStr}</b> of <b>${totalStr}</b> (${leftNote})`;

  const replyMarkup = env.BOT_USERNAME?.trim()
    ? {
        inline_keyboard: [
          [
            {
              text: "Open Bill in JekLuy",
              url: buildTmeDeepLink(env.BOT_USERNAME, env.MINIAPP_SHORT_NAME || "app", billId),
            },
          ],
        ],
      }
    : undefined;

  try {
    await tgApi(env.BOT_TOKEN, "sendMessage", {
      chat_id: detail.host_telegram_id,
      text,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
    return true;
  } catch {
    return false;
  }
}

export async function notifyHostGuestMarkedPaid(
  env: Env,
  billId: string,
  guestTelegramId: number,
): Promise<boolean> {
  const detail = await buildBillDetail(env, billId);
  if (!detail || detail.host_telegram_id === guestTelegramId) return false;

  const participant = detail.participants.find((p) => p.user.telegram_id === guestTelegramId);
  if (!participant) return false;

  const guestName = participant.user.username
    ? `@${participant.user.username}`
    : participant.user.first_name || `User ${guestTelegramId}`;
  const merchant = escapeHtml(detail.merchant_name || "your bill");
  const paidAmt = escapeHtml(formatMinorAmount(participant.total_minor, detail.currency_code));
  const allPaid =
    detail.participants.length > 0 && detail.participants.every((p) => p.is_paid);

  const text =
    `✅ <b>${escapeHtml(guestName)}</b> marked <b>${paidAmt}</b> as Paid on <b>${merchant}</b>!` +
    (allPaid ? "\n\n🎉 <b>Everyone on this bill has paid!</b>" : "");

  const replyMarkup = env.BOT_USERNAME?.trim()
    ? {
        inline_keyboard: [
          [
            {
              text: "Open Bill in JekLuy",
              url: buildTmeDeepLink(env.BOT_USERNAME, env.MINIAPP_SHORT_NAME || "app", billId),
            },
          ],
        ],
      }
    : undefined;

  try {
    await tgApi(env.BOT_TOKEN, "sendMessage", {
      chat_id: detail.host_telegram_id,
      text,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
    return true;
  } catch {
    return false;
  }
}

interface TelegramUpdate {
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; first_name?: string; last_name?: string; username?: string };
    text?: string;
    photo?: Array<{ file_id: string; width: number; height: number }>;
  };
  inline_query?: {
    id: string;
    from: { id: number; first_name?: string; username?: string };
    query: string;
  };
  chosen_inline_result?: {
    result_id: string;
    from?: { id: number; first_name?: string; username?: string };
    inline_message_id?: string;
  };
}

export async function handleTelegramUpdate(env: Env, update: TelegramUpdate): Promise<void> {
  try {
    await processTelegramUpdate(env, update);
  } catch (err) {
    console.error("[Telegram] Unhandled webhook update error:", err instanceof Error ? err.message : "unknown");
  }
}

async function processTelegramUpdate(env: Env, update: TelegramUpdate): Promise<void> {
  // 1. /start command
  if (update.message?.text?.startsWith("/start")) {
    const chatId = update.message.chat.id;
    const baseUrl = (env.MINIAPP_URL || "").trim();
    const welcomeText =
      "👋 <b>Welcome to JekLuy!</b>\n\n" +
      "Snap a photo of any receipt, let AI extract every dish and fee, " +
      "and share it right into your Telegram group chat so everyone can " +
      "tap to claim what they ordered.\n\n" +
      "📸 <i>Tip: You can also send a receipt photo directly in this chat!</i>";

    const replyMarkup = baseUrl
      ? {
          inline_keyboard: [
            [{ text: "🚀 Open JekLuy", web_app: { url: buildMiniappUrl(baseUrl) } }],
          ],
        }
      : undefined;

    await tgApi(env.BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: welcomeText,
      parse_mode: "HTML",
      reply_markup: replyMarkup,
    });
    return;
  }

  // 2. Private chat receipt photo scan
  if (
    update.message?.chat.type === "private" &&
    update.message.photo &&
    update.message.photo.length > 0 &&
    update.message.from
  ) {
    const chatId = update.message.chat.id;
    const from = update.message.from;
    const statusMsg = await tgApi<{ message_id: number }>(env.BOT_TOKEN, "sendMessage", {
      chat_id: chatId,
      text: "🔍 Scanning receipt with AI...",
    });

    try {
      const largest = update.message.photo[update.message.photo.length - 1];
      const rawBytes = await downloadTelegramFile(env.BOT_TOKEN, largest.file_id);
      const user = await upsertUser(env.DB, {
        id: from.id,
        first_name: from.first_name || "",
        last_name: from.last_name ?? null,
        username: from.username ?? null,
      });

      const { result: ocr, fromCache } = await extractReceiptWithCache(
        env,
        rawBytes,
        "image/jpeg",
        user,
      );
      const receiptUrl = await saveMedia(env, rawBytes, "receipts", "image/jpeg");
      const billId = await createBillFromOcr(env.DB, user.telegram_id, ocr, receiptUrl);
      await pruneExcessBillsForHost(env, user.telegram_id);

      const merchant = escapeHtml(ocr.merchant_name || "Untitled Receipt");
      const totalStr = escapeHtml(formatMinorAmount(ocr.grand_total_minor, ocr.currency_code));
      const cacheNote = fromCache ? " (cached)" : "";
      const baseUrl = (env.MINIAPP_URL || "").trim();

      await tgApi(env.BOT_TOKEN, "editMessageText", {
        chat_id: chatId,
        message_id: statusMsg.message_id,
        text:
          `✅ <b>Receipt Scanned!</b>${cacheNote}\n\n` +
          `🧾 <b>${merchant}</b>\n` +
          `💰 Detected Total: <b>${totalStr}</b> (${ocr.items.length} items)\n\n` +
          `Tap below to review line items and share to your group chat.`,
        parse_mode: "HTML",
        reply_markup: baseUrl
          ? {
              inline_keyboard: [
                [
                  {
                    text: "✏️ Review & Edit Receipt",
                    web_app: { url: buildMiniappUrl(baseUrl, `bill_${billId}`) },
                  },
                ],
              ],
            }
          : undefined,
      });
    } catch (err) {
      const msg =
        err instanceof DailyScanQuotaError
          ? `⏳ ${err.message}`
          : "⚠️ Couldn't read the receipt right now. Please try again in a moment.";
      try {
        await tgApi(env.BOT_TOKEN, "editMessageText", {
          chat_id: chatId,
          message_id: statusMsg.message_id,
          text: msg,
        });
      } catch {
        // Non-fatal if status message was deleted
      }
    }
    return;
  }

  // 3. Inline query (`bill_<id>` or recent 5 bills)
  if (update.inline_query) {
    const iq = update.inline_query;
    const query = (iq.query || "").trim();
    const articles: Array<Record<string, unknown>> = [];

    if (query.startsWith("bill_")) {
      const billId = query.slice("bill_".length).trim();
      const bill = await env.DB.prepare("SELECT * FROM bills WHERE id = ?")
        .bind(billId)
        .first<BillRow>();
      if (bill) {
        const cnt = await env.DB.prepare(
          "SELECT COUNT(*) as c FROM bill_items WHERE bill_id = ?",
        )
          .bind(bill.id)
          .first<{ c: number }>();
        articles.push(buildInlineArticle(env, bill, cnt?.c ?? 0));
      }
    } else {
      const recent = await listUserBills(env.DB, iq.from.id, 5);
      for (const s of recent) {
        const cnt = await env.DB.prepare(
          "SELECT COUNT(*) as c FROM bill_items WHERE bill_id = ?",
        )
          .bind(s.id)
          .first<{ c: number }>();
        articles.push(
          buildInlineArticle(
            env,
            {
              id: s.id,
              host_telegram_id: s.host_telegram_id,
              merchant_name: s.merchant_name,
              currency_code: s.currency_code,
              receipt_image_url: null,
              subtotal_minor: 0,
              tax_minor: 0,
              service_charge_minor: 0,
              discount_minor: 0,
              grand_total_minor: s.grand_total_minor,
              proportional_tax: 1,
              status: s.status,
              inline_message_id: null,
              created_at: s.created_at,
            },
            cnt?.c ?? 0,
          ),
        );
      }
    }

    await tgApi(env.BOT_TOKEN, "answerInlineQuery", {
      inline_query_id: iq.id,
      results: articles,
      cache_time: 0,
      is_personal: true,
    });
    return;
  }

  // 4. Chosen inline result -> save inline_message_id (host only)
  if (update.chosen_inline_result?.inline_message_id && update.chosen_inline_result.from?.id) {
    const { result_id, inline_message_id, from } = update.chosen_inline_result;
    if (result_id.startsWith("bill_")) {
      const billId = result_id.slice("bill_".length).trim();
      await env.DB.prepare(
        `UPDATE bills
         SET inline_message_id = ?, status = CASE WHEN status = 'draft' THEN 'claiming' ELSE status END
         WHERE id = ? AND host_telegram_id = ?`,
      )
        .bind(inline_message_id, billId, from.id)
        .run();
    }
  }
}

function buildInlineArticle(env: Env, bill: BillRow, itemCount: number) {
  const merchant = bill.merchant_name || "Untitled Receipt";
  const totalStr = formatMinorAmount(bill.grand_total_minor, bill.currency_code);
  const itemLabel = itemCount === 1 ? "item" : "items";
  const url = buildTmeDeepLink(env.BOT_USERNAME || "", env.MINIAPP_SHORT_NAME || "app", bill.id);

  return {
    type: "article",
    id: `bill_${bill.id}`,
    title: `🧾 ${merchant} — ${totalStr}`,
    description: `${itemCount} ${itemLabel} · Tap to share & split in chat`,
    input_message_content: {
      message_text:
        `🧾 <b>${escapeHtml(merchant)}</b>\n` +
        `💰 Total: <b>${escapeHtml(totalStr)}</b> (${itemCount} ${itemLabel})\n\n` +
        `Tap below to claim your dishes and see your exact share!`,
      parse_mode: "HTML",
    },
    reply_markup: {
      inline_keyboard: [[{ text: "Open & Claim Items", url }]],
    },
  };
}
