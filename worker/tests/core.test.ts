import { describe, expect, it } from "vitest";
import { decodeUtf8Base64, encodeUtf8Base64, isValidBillStatus } from "../src/formatters";
import { calculateSettlement, isValidShareWeight } from "../src/settlement";
import { TelegramAuthError, verifyTelegramInitData } from "../src/telegramAuth";

async function signInitData(
  botToken: string,
  user: Record<string, unknown>,
  authDate: number,
): Promise<string> {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
    user: JSON.stringify(user),
  });
  const entries = Array.from(params.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const checkStr = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const enc = new TextEncoder();

  const webAppKey = await crypto.subtle.importKey(
    "raw",
    enc.encode("WebAppData"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const secretBytes = await crypto.subtle.sign("HMAC", webAppKey, enc.encode(botToken));
  const secretKey = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", secretKey, enc.encode(checkStr));
  const hex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  params.set("hash", hex);
  return params.toString();
}

describe("Cloudflare Worker Telegram initData Auth", () => {
  const TOKEN = "123456:TEST_BOT_TOKEN_WORKER";

  it("verifies a validly signed initData payload", async () => {
    const now = 1_750_000_000;
    const initData = await signInitData(
      TOKEN,
      { id: 1001, first_name: "Virak", username: "luyvirak" },
      now - 30,
    );
    const user = await verifyTelegramInitData(initData, TOKEN, { now });
    expect(user.id).toBe(1001);
    expect(user.username).toBe("luyvirak");
  });

  it("rejects tampered and expired initData payloads", async () => {
    const now = 1_750_000_000;
    const initData = await signInitData(TOKEN, { id: 1001, first_name: "Virak" }, now - 30);
    await expect(
      verifyTelegramInitData(initData.replace("1001", "9999"), TOKEN, { now }),
    ).rejects.toThrow(TelegramAuthError);

    const expired = await signInitData(TOKEN, { id: 1001, first_name: "Virak" }, now - 90_000);
    await expect(verifyTelegramInitData(expired, TOKEN, { now })).rejects.toThrow(/Expired/);
  });
});

describe("Cloudflare Worker Exact Settlement Engine", () => {
  it("splits $10.00 3 ways with Largest Remainder Method", () => {
    const res = calculateSettlement({
      items: [
        {
          id: 1,
          name: "Shared Nachos",
          quantity: 1,
          unit_price_minor: 1000,
          total_price_minor: 1000,
          claims: [
            { user_telegram_id: 101, share_weight: "1" },
            { user_telegram_id: 102, share_weight: "1" },
            { user_telegram_id: 103, share_weight: "1" },
          ],
        },
      ],
      tax_minor: 0,
      service_charge_minor: 0,
      discount_minor: 0,
      grand_total_minor: 1000,
      proportional_tax: true,
    });

    expect(res.has_math_mismatch).toBe(false);
    expect(res.rounding_adjustment_minor).toBe(1);
    expect(res.participants.map((p) => p.total_minor)).toEqual([334, 333, 333]);
  });

  it("handles multi-quantity partial claims, proportional tax/discount, and math mismatch", () => {
    const res = calculateSettlement({
      items: [
        {
          id: 1,
          name: "Craft Beer",
          quantity: 2,
          unit_price_minor: 1000,
          total_price_minor: 2000,
          claims: [{ user_telegram_id: 1, share_weight: "1" }],
        },
      ],
      tax_minor: 200,
      service_charge_minor: 0,
      discount_minor: 0,
      grand_total_minor: 2500, // +300 mismatch
      proportional_tax: true,
    });

    expect(res.partially_claimed_item_ids).toEqual([1]);
    expect(res.claimed_total_minor).toBe(1100);
    expect(res.unclaimed_total_minor).toBe(1100);
    expect(res.math_mismatch_minor).toBe(300);
    expect(res.has_math_mismatch).toBe(true);
  });
});


import {
  khmerDigitsToArabic,
  normalizeKhmerText,
  postprocessOcrResult,
  validateOcrReceipt,
} from "../src/postprocess";

describe("Cloudflare Worker Khmer Unicode Normalizer & Deterministic Validator", () => {
  it("normalizes visually identical Khmer vowels, Coeng order, and strips ZWSP", () => {
    const splitVowel = "គ\u17C1\u17B6\u200Bល"; // គ + េ + ា + ZWSP + ល
    const canonical = "គ\u17C4ល"; // គោល
    expect(normalizeKhmerText(splitVowel)).toBe(normalizeKhmerText(canonical));

    const invertedCoeng = "ស\u17BB\u17D2\u1780";
    const canonicalCoeng = "ស\u17D2\u1780\u17BB";
    expect(normalizeKhmerText(invertedCoeng)).toBe(normalizeKhmerText(canonicalCoeng));
    expect(khmerDigitsToArabic("២០២៦-១២-០៧")).toBe("2026-12-07");
  });

  it("flags line-item math mismatch and critical low-confidence fields for retry", () => {
    const normalized = postprocessOcrResult({
      raw_lines: ["បាយឆា x2 10000", "សរុប 25000"],
      merchant_name: "ភោជនីយដ្ឋាន\u200B ខ្មែរ",
      receipt_date: "២០២៦-១២-០៧",
      currency_code: "៛",
      items: [
        { name: "បាយឆា", quantity: 2, unit_price_minor: 10000, total_price_minor: 18000 },
      ],
      subtotal_minor: 18000,
      tax_minor: 0,
      service_charge_minor: 0,
      discount_minor: 0,
      grand_total_minor: 25000,
      confidence_score: 0.88,
      low_confidence_fields: ["grand_total_minor"],
    });

    expect(normalized.currency_code).toBe("KHR");
    expect(normalized.receipt_date).toBe("2026-12-07");
    expect(normalized.merchant_name).not.toContain("\u200B");

    const report = validateOcrReceipt(normalized);
    expect(report.is_valid).toBe(false);
    expect(report.needs_retry).toBe(true);
    expect(report.math_mismatch_minor).toBe(7000);
    expect(report.critical_low_confidence).toContain("grand_total_minor");
  });

  it("auto-repairs 3-column Cambodian POS receipts where Amount was multiplied by quantity", () => {
    // Exact Morodok Khmer Restaurant case: Water x4 printed 4,000៛ (total), Beer x3 printed 18,000៛ (total)
    const repaired = postprocessOcrResult({
      merchant_name: "MORODOK KHMER RESTAURANT",
      receipt_date: null,
      currency_code: "KHR",
      items: [
        { name: "ត្រីអាំង / Grilled Fish", quantity: 1, unit_price_minor: 28000, total_price_minor: 28000 },
        { name: "សម្លម្ជូរគ្រឿង / Sour Soup", quantity: 1, unit_price_minor: 20000, total_price_minor: 20000 },
        { name: "ឆាក្តាមម្រេចខ្ចី / Fried Crab", quantity: 1, unit_price_minor: 48000, total_price_minor: 48000 },
        { name: "បាយស / White Rice", quantity: 1, unit_price_minor: 8000, total_price_minor: 8000 },
        { name: "ទឹកបរិសុទ្ធ / Water", quantity: 4, unit_price_minor: 4000, total_price_minor: 16000 },
        { name: "ស្រាបៀរអង្គរ / Angkor Beer", quantity: 3, unit_price_minor: 18000, total_price_minor: 54000 },
      ],
      subtotal_minor: 174000,
      tax_minor: 0,
      service_charge_minor: 0,
      discount_minor: 0,
      grand_total_minor: 126000,
      confidence_score: 0.92,
    });

    const report = validateOcrReceipt(repaired);
    expect(report.is_valid).toBe(true);
    expect(report.math_mismatch_minor).toBe(0);
    expect(repaired.subtotal_minor).toBe(126000);
    expect(repaired.items[4]).toMatchObject({ quantity: 4, unit_price_minor: 1000, total_price_minor: 4000 });
    expect(repaired.items[5]).toMatchObject({ quantity: 3, unit_price_minor: 6000, total_price_minor: 18000 });
  });

  it("flags unexpected Thai/Lao characters in a Khmer receipt for Pass 2 verification", () => {
    const report = validateOcrReceipt({
      raw_lines: ["ភោជនីយដ្ឋាន GS", "បាយឆា 18000"],
      merchant_name: "ភោជនីយដ្ឋាន GS",
      receipt_date: "2026-12-07",
      currency_code: "KHR",
      items: [
        { name: "បាយឆា ข้าวผัด", quantity: 1, unit_price_minor: 18000, total_price_minor: 18000 },
      ],
      subtotal_minor: 18000,
      tax_minor: 0,
      service_charge_minor: 0,
      discount_minor: 0,
      grand_total_minor: 18000,
      confidence_score: 0.96,
      low_confidence_fields: [],
    });

    expect(report.is_valid).toBe(false);
    expect(report.needs_retry).toBe(true);
    expect(report.issues.some((i) => i.includes("Thai/Lao"))).toBe(true);
  });
});

describe("Cloudflare Worker Production-Hardening Guards", () => {
  it("validates share_weight and blocks BigInt DoS, negative, zero, and NaN payloads", () => {
    // Valid positive weights (up to 4 integer digits and 4 decimal digits)
    expect(isValidShareWeight("1")).toBe(true);
    expect(isValidShareWeight("0.5")).toBe(true);
    expect(isValidShareWeight("2.25")).toBe(true);
    expect(isValidShareWeight(3)).toBe(true);
    expect(isValidShareWeight("9999.9999")).toBe(true);

    // Blocked DoS / invalid payloads
    const dosPayload = "0." + "0".repeat(50_000) + "1";
    expect(isValidShareWeight(dosPayload)).toBe(false);
    expect(isValidShareWeight("-1")).toBe(false);
    expect(isValidShareWeight(-0.5)).toBe(false);
    expect(isValidShareWeight("0")).toBe(false);
    expect(isValidShareWeight("0.0000")).toBe(false);
    expect(isValidShareWeight(0)).toBe(false);
    expect(isValidShareWeight("NaN")).toBe(false);
    expect(isValidShareWeight(Number.NaN)).toBe(false);
    expect(isValidShareWeight(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidShareWeight("1e5")).toBe(false);
    expect(isValidShareWeight("abc")).toBe(false);
    expect(isValidShareWeight("10000")).toBe(false);
  });

  it("round-trips UTF-8 Base64 encoding for Khmer script, emojis, and ASCII", () => {
    const sample = JSON.stringify({
      telegram_id: 1001,
      first_name: "វិរៈ 🍜🔥",
      merchant_name: "ភោជនីយដ្ឋាន មរតក (Morodok Khmer)",
    });
    const encoded = encodeUtf8Base64(sample);
    // Must be pure ASCII so Fetch Headers never throws ByteString TypeError
    expect(/^[\x00-\x7F]+$/.test(encoded)).toBe(true);
    expect(decodeUtf8Base64(encoded)).toBe(sample);
  });

  it("validates bill status allowlist", () => {
    expect(isValidBillStatus("draft")).toBe(true);
    expect(isValidBillStatus("claiming")).toBe(true);
    expect(isValidBillStatus("settled")).toBe(true);

    expect(isValidBillStatus("paid")).toBe(false);
    expect(isValidBillStatus("DRAFT")).toBe(false);
    expect(isValidBillStatus("")).toBe(false);
    expect(isValidBillStatus(null)).toBe(false);
    expect(isValidBillStatus(123)).toBe(false);
  });
});
