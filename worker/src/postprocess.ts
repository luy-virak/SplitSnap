import type { OCRReceiptResult } from "./types";

const KHMER_DIGIT_START = 0x17e0; // ០
const KHMER_DIGIT_END = 0x17e9; // ៩

const CURRENCY_ALIASES: Record<string, string> = {
  $: "USD",
  US$: "USD",
  USD: "USD",
  "៛": "KHR",
  RIEL: "KHR",
  KHR: "KHR",
  "฿": "THB",
  THB: "THB",
  "€": "EUR",
  EUR: "EUR",
  "£": "GBP",
  GBP: "GBP",
  "₫": "VND",
  VND: "VND",
};

const CRITICAL_FIELDS = new Set([
  "grand_total_minor",
  "subtotal_minor",
  "items",
  "currency_code",
  "tax_minor",
  "service_charge_minor",
  "discount_minor",
]);

/** Convert Khmer digits (០-៩) to ASCII digits (0-9). */
export function khmerDigitsToArabic(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= KHMER_DIGIT_START && cp <= KHMER_DIGIT_END) {
      out += String(cp - KHMER_DIGIT_START);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Canonical Khmer Unicode Normalizer (zero-dependency, edge-safe).
 *
 * Enforces deterministic Unicode ordering for visually identical Khmer syllables:
 * 1. Strips stray zero-width spaces / joiners (U+200B, U+200C, U+200D, U+FEFF).
 * 2. Composes split two-part vowels (e.g. េ + ា -> ោ, ា + េ -> ោ).
 * 3. Reorders Coeng subscripts (្ + consonant) before dependent vowels & signs.
 * 4. Reorders register shifters (៉, ៊) before dependent vowels and final signs (ំ, ះ) after vowels.
 * 5. Applies Unicode NFC and collapses redundant whitespace.
 */
export function normalizeKhmerText(input: string): string {
  if (!input) return "";

  let s = input
    // Strip zero-width spaces / non-joiners / BOM that corrupt OCR comparison & search
    .replace(/[\u200B\u200C\u200D\uFEFF]/g, "")
    .normalize("NFC");

  // Reorder Coeng subscripts (U+17D2 + base consonant U+1780..U+17A2) before dependent vowels
  // Run twice to handle double-stacked Coeng subscripts
  for (let i = 0; i < 2; i++) {
    s = s.replace(/([\u17B6-\u17C5]+)(\u17D2[\u1780-\u17A2])/g, "$2$1");
    // Reorder Coeng before register shifters if inverted? Canonical: Coeng then shifter then vowel
    s = s.replace(/([\u17C9\u17CA])(\u17D2[\u1780-\u17A2])/g, "$2$1");
    // Reorder register shifters (៉/៊) before dependent vowels
    s = s.replace(/([\u17B6-\u17C5])([\u17C9\u17CA])/g, "$2$1");
    // Reorder signs (ំ/ះ/ៈ) after dependent vowels
    s = s.replace(/([\u17C6-\u17C8])([\u17B6-\u17C5])/g, "$2$1");
  }

  // Compose visually identical split Khmer vowels into single canonical codepoints
  s = s
    .replace(/\u17C1\u17B6/g, "\u17C4") // េ + ា -> ោ
    .replace(/\u17B6\u17C1/g, "\u17C4") // ា + េ -> ោ
    .replace(/\u17C1\u17BE/g, "\u17BE") // េ + ើ -> ើ
    .replace(/\u17C1\u17BF/g, "\u17BF") // េ + ឿ -> ឿ
    .replace(/\u17C1\u17C0/g, "\u17C0") // េ + ៀ -> ៀ
    .replace(/\u17C1\u17C5/g, "\u17C5") // េ + ៅ -> ៅ
    .replace(/\u17C6\u17B6/g, "\u17B6\u17C6") // ំ + ា -> ាំ
    .replace(/\u17C6\u17BB/g, "\u17BB\u17C6"); // ំ + ុ -> ុំ

  // Normalize duplicate Robat / Coeng sequences and collapse spaces
  s = s.replace(/\s+/g, " ").trim();
  return s.normalize("NFC");
}

export function normalizeCurrencyCode(raw: string | null | undefined): string {
  const cleaned = (raw || "USD").trim().toUpperCase();
  return CURRENCY_ALIASES[cleaned] ?? (cleaned.length >= 3 ? cleaned.slice(0, 8) : "USD");
}

export function repairThreeColumnPosTotals(res: OCRReceiptResult): OCRReceiptResult {
  if (res.items.length === 0 || res.grand_total_minor <= 0) return res;

  const hasMultiQty = res.items.some((i) => i.quantity > 1);
  if (!hasMultiQty) return res;

  const currentItemsSum = res.items.reduce((acc, i) => acc + i.total_price_minor, 0);
  const currentGrand =
    currentItemsSum + res.tax_minor + res.service_charge_minor - res.discount_minor;

  // Already exact — no repair needed
  if (currentGrand === res.grand_total_minor) return res;

  // Test 3-column POS hypothesis: the printed price column was ALREADY the line total,
  // but the model put it in unit_price_minor and multiplied by quantity.
  const altItemsSum = res.items.reduce((acc, i) => acc + i.unit_price_minor, 0);
  const altGrand = altItemsSum + res.tax_minor + res.service_charge_minor - res.discount_minor;

  if (altGrand !== res.grand_total_minor) return res;

  const repairedItems = res.items.map((item) => {
    if (item.quantity <= 1) return item;
    const lineTotal = item.unit_price_minor;
    const unitPrice = Math.round(lineTotal / item.quantity);
    return {
      ...item,
      unit_price_minor: unitPrice,
      total_price_minor: lineTotal,
    };
  });

  return {
    ...res,
    items: repairedItems,
    subtotal_minor: altItemsSum,
  };
}

export function postprocessOcrResult(res: OCRReceiptResult): OCRReceiptResult {
  const normalizedItems = res.items
    .map((item) => ({
      name: normalizeKhmerText(item.name),
      quantity: Math.max(1, Math.round(item.quantity)),
      unit_price_minor: Math.max(0, Math.round(item.unit_price_minor)),
      total_price_minor: Math.max(0, Math.round(item.total_price_minor)),
    }))
    .filter((i) => i.name.length > 0);

  const normalized: OCRReceiptResult = {
    raw_lines: (res.raw_lines ?? []).map((line) => normalizeKhmerText(line)).filter(Boolean),
    merchant_name: res.merchant_name ? normalizeKhmerText(res.merchant_name) : null,
    receipt_date: res.receipt_date ? khmerDigitsToArabic(res.receipt_date).trim() : null,
    currency_code: normalizeCurrencyCode(res.currency_code),
    items: normalizedItems,
    subtotal_minor: Math.max(0, Math.round(res.subtotal_minor)),
    tax_minor: Math.max(0, Math.round(res.tax_minor)),
    service_charge_minor: Math.max(0, Math.round(res.service_charge_minor)),
    discount_minor: Math.max(0, Math.round(res.discount_minor)),
    grand_total_minor: Math.max(0, Math.round(res.grand_total_minor)),
    confidence_score: Math.min(1, Math.max(0, res.confidence_score)),
    low_confidence_fields: (res.low_confidence_fields ?? [])
      .map((f) => f.trim())
      .filter(Boolean),
  };

  return repairThreeColumnPosTotals(normalized);
}

export interface ValidationReport {
  is_valid: boolean;
  needs_retry: boolean;
  math_mismatch_minor: number;
  issues: string[];
  critical_low_confidence: string[];
}

export function validateOcrReceipt(res: OCRReceiptResult): ValidationReport {
  const issues: string[] = [];

  if (!/^[A-Z]{3}$/.test(res.currency_code)) {
    issues.push(`Unusual currency code '${res.currency_code}' (expected 3-letter ISO like USD/KHR)`);
  }

  if (res.receipt_date && !/^\d{4}-\d{2}-\d{2}$/.test(res.receipt_date)) {
    issues.push(`Receipt date '${res.receipt_date}' is not ISO YYYY-MM-DD`);
  }

  let itemsSum = 0;
  for (let i = 0; i < res.items.length; i++) {
    const item = res.items[i];
    itemsSum += item.total_price_minor;
    const expectedLine = item.quantity * item.unit_price_minor;
    if (expectedLine !== item.total_price_minor) {
      issues.push(
        `Item #${i + 1} '${item.name}': quantity (${item.quantity}) * unit_price (${item.unit_price_minor}) = ${expectedLine}, but total_price_minor = ${item.total_price_minor}`,
      );
    }
  }

  if (res.subtotal_minor > 0 && itemsSum !== res.subtotal_minor) {
    issues.push(
      `Sum of items (${itemsSum}) does not equal subtotal_minor (${res.subtotal_minor})`,
    );
  }

  const computedGrand =
    itemsSum + res.tax_minor + res.service_charge_minor - res.discount_minor;
  const mathMismatch = res.grand_total_minor - computedGrand;
  if (mathMismatch !== 0) {
    issues.push(
      `Grand total mismatch: sum(items)+tax+service-discount = ${computedGrand}, but grand_total_minor = ${res.grand_total_minor} (delta=${mathMismatch})`,
    );
  }

  const KHMER_RE = /[\u1780-\u17FF]/;
  const THAI_OR_LAO_RE = /[\u0E00-\u0E7F\u0E80-\u0EFF]/;
  const allTexts = [
    res.merchant_name ?? "",
    ...res.items.map((it) => it.name),
    ...(res.raw_lines ?? []),
  ];
  const hasKhmer = allTexts.some((t) => KHMER_RE.test(t));
  let hasScriptAnomaly = false;
  if (hasKhmer) {
    if (res.merchant_name && THAI_OR_LAO_RE.test(res.merchant_name)) {
      hasScriptAnomaly = true;
      issues.push(
        `Unexpected Thai/Lao script characters detected in Khmer merchant_name '${res.merchant_name}'`,
      );
    }
    for (let i = 0; i < res.items.length; i++) {
      if (THAI_OR_LAO_RE.test(res.items[i].name)) {
        hasScriptAnomaly = true;
        issues.push(
          `Item #${i + 1} '${res.items[i].name}' contains unexpected Thai/Lao characters in a Khmer receipt`,
        );
      }
    }
  }

  const criticalLow = (res.low_confidence_fields ?? []).filter((f) =>
    CRITICAL_FIELDS.has(f) || f.startsWith("items["),
  );

  const hasArithmeticFailure =
    mathMismatch !== 0 || issues.some((msg) => msg.startsWith("Item #"));
  const needsRetry =
    res.items.length > 0 &&
    (hasArithmeticFailure ||
      hasScriptAnomaly ||
      criticalLow.length > 0 ||
      res.confidence_score < 0.75);

  return {
    is_valid: issues.length === 0 && criticalLow.length === 0,
    needs_retry: needsRetry,
    math_mismatch_minor: mathMismatch,
    issues,
    critical_low_confidence: criticalLow,
  };
}
