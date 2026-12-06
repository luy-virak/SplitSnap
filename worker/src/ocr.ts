import type { Env, OCRReceiptResult, UserRow } from "./types";

const RECEIPT_OCR_SYSTEM_PROMPT = `You are a precision receipt OCR and structured data extraction engine.
Carefully inspect the receipt image, even if it is angled, crumpled, dimly lit, or contains mixed languages (such as Khmer and English, Thai, Vietnamese, Chinese, etc.).

Rules:
1. Extract every purchased line item with its name, integer quantity (>= 1), unit_price_minor, and total_price_minor.
2. Convert ALL monetary values to integer minor units (NEVER floats):
   - For 2-decimal currencies (USD, EUR, GBP, SGD, THB, etc.), multiply by 100 (e.g., $12.50 -> 1250).
   - For 0-decimal currencies (KHR, VND, JPY, KRW, IDR, etc.), use the exact integer amount (e.g., 45,000៛ -> 45000).
   - If a receipt displays dual currencies (e.g., USD and KHR), pick the primary billing currency shown on the line items.
3. Negative discount lines (e.g., "-$2.00", "Promo -10%", "(5.00)") MUST NOT be listed as negative line items; sum them into discount_minor as a POSITIVE integer minor unit value.
4. Separate tax_minor (VAT/GST/Sales Tax) and service_charge_minor (Service Charge/Tip/Gratuity) accurately.
5. subtotal_minor is the pre-tax/pre-service sum of items; grand_total_minor is the final payable amount printed on the receipt.
6. Set confidence_score between 0.0 and 1.0 reflecting visual clarity and extraction certainty.
7. Return ONLY valid JSON matching the required schema.`;

const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    merchant_name: { type: "STRING", nullable: true },
    receipt_date: { type: "STRING", nullable: true },
    currency_code: { type: "STRING" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING" },
          quantity: { type: "INTEGER" },
          unit_price_minor: { type: "INTEGER" },
          total_price_minor: { type: "INTEGER" },
        },
        required: ["name", "quantity", "unit_price_minor", "total_price_minor"],
      },
    },
    subtotal_minor: { type: "INTEGER" },
    tax_minor: { type: "INTEGER" },
    service_charge_minor: { type: "INTEGER" },
    discount_minor: { type: "INTEGER" },
    grand_total_minor: { type: "INTEGER" },
    confidence_score: { type: "NUMBER" },
  },
  required: [
    "currency_code",
    "items",
    "subtotal_minor",
    "tax_minor",
    "service_charge_minor",
    "discount_minor",
    "grand_total_minor",
    "confidence_score",
  ],
};

const OPENROUTER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    merchant_name: { type: ["string", "null"] },
    receipt_date: { type: ["string", "null"] },
    currency_code: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          quantity: { type: "integer" },
          unit_price_minor: { type: "integer" },
          total_price_minor: { type: "integer" },
        },
        required: ["name", "quantity", "unit_price_minor", "total_price_minor"],
      },
    },
    subtotal_minor: { type: "integer" },
    tax_minor: { type: "integer" },
    service_charge_minor: { type: "integer" },
    discount_minor: { type: "integer" },
    grand_total_minor: { type: "integer" },
    confidence_score: { type: "number" },
  },
  required: [
    "merchant_name",
    "receipt_date",
    "currency_code",
    "items",
    "subtotal_minor",
    "tax_minor",
    "service_charge_minor",
    "discount_minor",
    "grand_total_minor",
    "confidence_score",
  ],
};

export class DailyScanQuotaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DailyScanQuotaError";
  }
}

export class OCRProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OCRProviderError";
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function sanitizeOcrResult(raw: unknown): OCRReceiptResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems
    .map((item) => {
      const it = (item ?? {}) as Record<string, unknown>;
      const qty = Math.max(1, Math.round(Number(it.quantity ?? 1) || 1));
      const unit = Math.max(0, Math.round(Number(it.unit_price_minor ?? 0) || 0));
      const total = Math.max(0, Math.round(Number(it.total_price_minor ?? unit * qty) || 0));
      const name = String(it.name ?? "").trim();
      return { name, quantity: qty, unit_price_minor: unit, total_price_minor: total };
    })
    .filter((i) => i.name.length > 0);

  return {
    merchant_name:
      typeof obj.merchant_name === "string" && obj.merchant_name.trim()
        ? obj.merchant_name.trim()
        : null,
    receipt_date: typeof obj.receipt_date === "string" ? obj.receipt_date : null,
    currency_code:
      typeof obj.currency_code === "string" && obj.currency_code.trim().length >= 3
        ? obj.currency_code.trim().toUpperCase().slice(0, 8)
        : "USD",
    items,
    subtotal_minor: Math.max(0, Math.round(Number(obj.subtotal_minor ?? 0) || 0)),
    tax_minor: Math.max(0, Math.round(Number(obj.tax_minor ?? 0) || 0)),
    service_charge_minor: Math.max(0, Math.round(Number(obj.service_charge_minor ?? 0) || 0)),
    discount_minor: Math.max(0, Math.round(Number(obj.discount_minor ?? 0) || 0)),
    grand_total_minor: Math.max(0, Math.round(Number(obj.grand_total_minor ?? 0) || 0)),
    confidence_score: Math.min(1, Math.max(0, Number(obj.confidence_score ?? 0.9) || 0.9)),
  };
}

async function callGemini(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
): Promise<OCRReceiptResult> {
  if (!env.GEMINI_API_KEY) throw new OCRProviderError("GEMINI_API_KEY is not configured");
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { inline_data: { mime_type: mimeType, data: uint8ToBase64(bytes) } },
            { text: RECEIPT_OCR_SYSTEM_PROMPT },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: GEMINI_RESPONSE_SCHEMA,
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new OCRProviderError(`Gemini HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }

  const body = (await resp.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = body.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new OCRProviderError("Gemini returned empty text");
  return sanitizeOcrResult(JSON.parse(text));
}

async function callOpenRouter(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
): Promise<OCRReceiptResult> {
  if (!env.OPENROUTER_API_KEY) throw new OCRProviderError("OPENROUTER_API_KEY is not configured");

  const dataUrl = `data:${mimeType};base64,${uint8ToBase64(bytes)}`;
  const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL || "openrouter/free",
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: RECEIPT_OCR_SYSTEM_PROMPT },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "receipt_ocr_result",
          strict: true,
          schema: OPENROUTER_JSON_SCHEMA,
        },
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new OCRProviderError(`OpenRouter HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }

  const body = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Record<string, unknown> } }>;
  };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new OCRProviderError("OpenRouter returned empty content");
  const parsed = typeof content === "string" ? JSON.parse(content) : content;
  return sanitizeOcrResult(parsed);
}

export async function extractReceiptWithCache(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  user: UserRow,
): Promise<{ result: OCRReceiptResult; fromCache: boolean }> {
  const hash = await sha256Hex(bytes);

  const cached = await env.DB.prepare("SELECT result_json FROM ocr_cache WHERE sha256 = ?")
    .bind(hash)
    .first<{ result_json: string }>();

  if (cached?.result_json) {
    return { result: sanitizeOcrResult(JSON.parse(cached.result_json)), fromCache: true };
  }

  // Enforce per-user daily live scan quota
  const today = new Date().toISOString().slice(0, 10);
  const limit = Number.parseInt(env.DAILY_SCAN_LIMIT || "5", 10) || 5;
  const currentCount = user.last_scan_date === today ? user.daily_scan_count : 0;

  if (currentCount >= limit) {
    throw new DailyScanQuotaError(
      `Daily live scan limit reached (${limit} scans/day). Try Demo Mode or scan again tomorrow.`,
    );
  }

  let result: OCRReceiptResult;
  try {
    result = await callGemini(env, bytes, mimeType);
  } catch (err) {
    if (env.OPENROUTER_API_KEY) {
      try {
        result = await callOpenRouter(env, bytes, mimeType);
      } catch (fallbackErr) {
        throw new OCRProviderError(
          `Both Gemini and OpenRouter failover failed: ${String(fallbackErr)}`,
        );
      }
    } else {
      throw err instanceof OCRProviderError ? err : new OCRProviderError(String(err));
    }
  }

  // Increment quota and persist cache
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET daily_scan_count = ?, last_scan_date = ? WHERE telegram_id = ?",
    ).bind(currentCount + 1, today, user.telegram_id),
    env.DB.prepare(
      "INSERT OR REPLACE INTO ocr_cache (sha256, result_json, created_at) VALUES (?, ?, ?)",
    ).bind(hash, JSON.stringify(result), new Date().toISOString()),
  ]);

  return { result, fromCache: false };
}
