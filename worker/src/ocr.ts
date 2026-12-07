import { applyMerchantMenuCorrections } from "./db";
import { postprocessOcrResult, validateOcrReceipt, type ValidationReport } from "./postprocess";
import type { Env, OCRReceiptResult, UserRow } from "./types";

const RECEIPT_OCR_SYSTEM_PROMPT = `You are a precision receipt OCR engine specialized in Cambodian (Khmer ភាសាខ្មែរ) and English POS receipts.

STEP 1 — TRANSCRIBE FIRST (raw_lines):
- Transcribe every visible receipt line verbatim into raw_lines in reading order BEFORE parsing structured fields.
- Preserve exact Khmer script (including stacked Coeng subscripts and vowels) and English characters faithfully. NEVER translate Khmer dish names into English, and NEVER invent or guess blurred digits.

STEP 2 — PARSE STRICT INTEGER MINOR UNITS:
1. Khmer numerals (០=0, ១=1, ២=2, ៣=3, ៤=4, ៥=5, ៦=6, ៧=7, ៨=8, ៩=9) -> integer minor units.
2. Khmer receipt vocabulary (do NOT put these in items):
   - Subtotal: សរុបរង / សរុបបឋម
   - Grand Total: សរុប / សរុបទាំងអស់ / ទឹកប្រាក់ត្រូវបង់ / តម្លៃសរុប
   - Tax/VAT: ពន្ធ / អាករ / អាករលើតម្លៃបន្ថែម
   - Service Charge: ថ្លៃសេវា / សេវាកម្ម
   - Discount: បញ្ចុះតម្លៃ / កាត់បន្ថយ / ប្រូម៉ូសិន (sum negative discounts into positive discount_minor)
   - IGNORE completely: ប្រាក់ទទួល (Cash Received), ប្រាក់អាប់ (Change), អត្រាប្តូរប្រាក់ (Exchange Rate).
3. Dual currency (USD + KHR): pick the PRIMARY currency of line items (USD cents * 100, or KHR whole riel). Never mix USD and KHR; ignore the secondary converted total.
4. 3-Column POS Receipts (Item | Qty | Amount): if a receipt prints only ONE price column (Amount), that number is the LINE TOTAL (total_price_minor), so unit_price_minor = total_price_minor / quantity. Do NOT multiply it by quantity again.
5. Flag any smudged, cut-off, or uncertain Khmer text/numbers in low_confidence_fields (e.g. "grand_total_minor", "items[0].name", "items[2].total_price_minor") instead of guessing.`;

const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    raw_lines: { type: "ARRAY", items: { type: "STRING" } },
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
    low_confidence_fields: { type: "ARRAY", items: { type: "STRING" } },
  },
  required: [
    "raw_lines",
    "currency_code",
    "items",
    "subtotal_minor",
    "tax_minor",
    "service_charge_minor",
    "discount_minor",
    "grand_total_minor",
    "confidence_score",
    "low_confidence_fields",
  ],
};

const OPENROUTER_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    raw_lines: { type: "array", items: { type: "string" } },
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
    low_confidence_fields: { type: "array", items: { type: "string" } },
  },
  required: [
    "raw_lines",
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
    "low_confidence_fields",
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

function coerceAndNormalizeOcr(raw: unknown): OCRReceiptResult {
  const obj = (raw ?? {}) as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems.map((item) => {
    const it = (item ?? {}) as Record<string, unknown>;
    const qty = Math.max(1, Math.round(Number(it.quantity ?? 1) || 1));
    const unit = Math.max(0, Math.round(Number(it.unit_price_minor ?? 0) || 0));
    const total = Math.max(0, Math.round(Number(it.total_price_minor ?? unit * qty) || 0));
    return { name: String(it.name ?? ""), quantity: qty, unit_price_minor: unit, total_price_minor: total };
  });

  const coerced: OCRReceiptResult = {
    raw_lines: Array.isArray(obj.raw_lines) ? obj.raw_lines.map(String) : [],
    merchant_name: typeof obj.merchant_name === "string" ? obj.merchant_name : null,
    receipt_date: typeof obj.receipt_date === "string" ? obj.receipt_date : null,
    currency_code: typeof obj.currency_code === "string" ? obj.currency_code : "USD",
    items,
    subtotal_minor: Math.max(0, Math.round(Number(obj.subtotal_minor ?? 0) || 0)),
    tax_minor: Math.max(0, Math.round(Number(obj.tax_minor ?? 0) || 0)),
    service_charge_minor: Math.max(0, Math.round(Number(obj.service_charge_minor ?? 0) || 0)),
    discount_minor: Math.max(0, Math.round(Number(obj.discount_minor ?? 0) || 0)),
    grand_total_minor: Math.max(0, Math.round(Number(obj.grand_total_minor ?? 0) || 0)),
    confidence_score: Math.min(1, Math.max(0, Number(obj.confidence_score ?? 0.9) || 0.9)),
    low_confidence_fields: Array.isArray(obj.low_confidence_fields)
      ? obj.low_confidence_fields.map(String)
      : [],
  };

  return postprocessOcrResult(coerced);
}

function buildCorrectionPrompt(previous: OCRReceiptResult, report: ValidationReport): string {
  const details = [
    ...report.issues,
    ...report.critical_low_confidence.map((f) => `Low confidence field flagged: ${f}`),
  ].join("\n- ");

  return (
    `${RECEIPT_OCR_SYSTEM_PROMPT}\n\n` +
    `TARGETED VERIFICATION PASS:\n` +
    `Your previous extraction failed deterministic validation:\n- ${details}\n` +
    `Previous JSON: ${JSON.stringify(previous)}\n` +
    `Re-examine the high-resolution image carefully for the exact discrepancies above ` +
    `(especially Khmer digits ០-៩, stacked subscripts, line math quantity*unit_price=total, and dual USD/KHR totals). ` +
    `Return the corrected JSON only.`
  );
}

async function callGemini(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  prompt: string = RECEIPT_OCR_SYSTEM_PROMPT,
  timeoutMs = 18_000,
  modelOverride?: string,
): Promise<OCRReceiptResult> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new OCRProviderError("GEMINI_API_KEY is not configured");
  const model = modelOverride || env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model,
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { inline_data: { mime_type: mimeType, data: uint8ToBase64(bytes) } },
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        mediaResolution: "MEDIA_RESOLUTION_HIGH",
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
  return coerceAndNormalizeOcr(JSON.parse(text));
}

async function callOpenRouter(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  prompt: string = RECEIPT_OCR_SYSTEM_PROMPT,
  timeoutMs = 18_000,
): Promise<OCRReceiptResult> {
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new OCRProviderError("OPENROUTER_API_KEY is not configured");

  const dataUrl = `data:${mimeType};base64,${uint8ToBase64(bytes)}`;
  const openrouterPrompt =
    `${prompt}\n\nReturn ONLY a single raw JSON object with keys: ` +
    `raw_lines (string[]), merchant_name (string|null), receipt_date (YYYY-MM-DD|null), ` +
    `currency_code (3-letter ISO), items ([{name, quantity, unit_price_minor, total_price_minor}]), ` +
    `subtotal_minor (int), tax_minor (int), service_charge_minor (int), discount_minor (int), ` +
    `grand_total_minor (int), confidence_score (0..1), low_confidence_fields (string[]).`;

  const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: env.OPENROUTER_MODEL || "openrouter/free",
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: openrouterPrompt },
            { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
          ],
        },
      ],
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
  const parsed =
    typeof content === "string" ? JSON.parse(extractJsonString(content)) : content;
  return coerceAndNormalizeOcr(parsed);
}

function extractJsonString(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

async function callZai(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  prompt: string = RECEIPT_OCR_SYSTEM_PROMPT,
  timeoutMs = 18_000,
): Promise<OCRReceiptResult> {
  const apiKey = env.ZAI_API_KEY?.trim();
  if (!apiKey) throw new OCRProviderError("ZAI_API_KEY is not configured");

  const dataUrl = `data:${mimeType};base64,${uint8ToBase64(bytes)}`;
  const zaiPrompt =
    `${prompt}\n\nReturn ONLY a single raw JSON object with keys: ` +
    `raw_lines (string[]), merchant_name (string|null), receipt_date (YYYY-MM-DD|null), ` +
    `currency_code (3-letter ISO), items ([{name, quantity, unit_price_minor, total_price_minor}]), ` +
    `subtotal_minor (int), tax_minor (int), service_charge_minor (int), discount_minor (int), ` +
    `grand_total_minor (int), confidence_score (0..1), low_confidence_fields (string[]).`;

  const resp = await fetch("https://api.z.ai/api/paas/v4/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: env.ZAI_MODEL || "glm-4.6v-flash",
      temperature: 0,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: zaiPrompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new OCRProviderError(`Z.ai HTTP ${resp.status}: ${errText.slice(0, 240)}`);
  }

  const body = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Record<string, unknown> } }>;
  };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new OCRProviderError("Z.ai returned empty content");
  const parsed =
    typeof content === "string" ? JSON.parse(extractJsonString(content)) : content;
  return coerceAndNormalizeOcr(parsed);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const GEMINI_BACKUP_MODEL = "gemini-3.1-flash-lite";

async function runWithProviderFailover(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  prompt: string,
  timeoutMs = 18_000,
): Promise<OCRReceiptResult> {
  const errors: string[] = [];

  if (env.GEMINI_API_KEY?.trim()) {
    const primaryModel = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
    try {
      return await callGemini(env, bytes, mimeType, prompt, timeoutMs, primaryModel);
    } catch (err) {
      const msg = String(err);
      errors.push(`Gemini(${primaryModel}): ${msg}`);
      // Brief 800ms backoff retry on transient 503/high-demand spikes
      if (msg.includes("503") || msg.toLowerCase().includes("high demand")) {
        await sleep(800);
        try {
          return await callGemini(env, bytes, mimeType, prompt, 12_000, primaryModel);
        } catch (retryErr) {
          errors.push(`Gemini(${primaryModel} retry): ${String(retryErr)}`);
        }
      }
      // Try alternate Gemini model pool (still with strict responseSchema)
      if (primaryModel !== GEMINI_BACKUP_MODEL) {
        try {
          return await callGemini(env, bytes, mimeType, prompt, 12_000, GEMINI_BACKUP_MODEL);
        } catch (backupErr) {
          errors.push(`Gemini(${GEMINI_BACKUP_MODEL}): ${String(backupErr)}`);
        }
      }
    }
  }

  if (env.OPENROUTER_API_KEY?.trim()) {
    try {
      return await callOpenRouter(env, bytes, mimeType, prompt, 14_000);
    } catch (err) {
      errors.push(`OpenRouter: ${String(err)}`);
    }
  }

  if (env.ZAI_API_KEY?.trim()) {
    try {
      return await callZai(env, bytes, mimeType, prompt, 14_000);
    } catch (err) {
      errors.push(`Z.ai: ${String(err)}`);
    }
  }

  throw new OCRProviderError(
    errors.length > 0
      ? `All configured OCR providers failed (${errors.join(" | ")})`
      : "No Vision OCR API keys configured",
  );
}

function isBetterCandidate(
  candidate: OCRReceiptResult,
  candReport: ValidationReport,
  best: OCRReceiptResult,
  bestReport: ValidationReport,
): boolean {
  if (Math.abs(candReport.math_mismatch_minor) < Math.abs(bestReport.math_mismatch_minor)) {
    return true;
  }
  if (Math.abs(candReport.math_mismatch_minor) > Math.abs(bestReport.math_mismatch_minor)) {
    return false;
  }
  if (candReport.issues.length < bestReport.issues.length) return true;
  if (candReport.issues.length > bestReport.issues.length) return false;
  return candidate.confidence_score > best.confidence_score;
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
    return { result: coerceAndNormalizeOcr(JSON.parse(cached.result_json)), fromCache: true };
  }

  const today = new Date().toISOString().slice(0, 10);
  const limit = Number.parseInt(env.DAILY_SCAN_LIMIT || "10", 10) || 10;
  const currentCount = user.last_scan_date === today ? user.daily_scan_count : 0;

  if (currentCount >= limit) {
    throw new DailyScanQuotaError(
      `Daily live scan limit reached (${limit} scans/day). Scan again tomorrow.`,
    );
  }

  // Pass 1: High-resolution transcribe-before-parse extraction + Khmer canonical normalization
  const t0 = Date.now();
  let best = await runWithProviderFailover(env, bytes, mimeType, RECEIPT_OCR_SYSTEM_PROMPT, 18_000);
  const pass1Ms = Date.now() - t0;
  let bestReport = validateOcrReceipt(best);

  // Pass 2: One targeted verification retry with model escalation (stronger Gemini or OpenRouter second opinion)
  if (bestReport.needs_retry && pass1Ms < 9_000) {
    const correctionPrompt = buildCorrectionPrompt(best, bestReport);
    try {
      let retry: OCRReceiptResult;
      if (env.GEMINI_ESCALATION_MODEL?.trim()) {
        retry = await callGemini(
          env,
          bytes,
          mimeType,
          correctionPrompt,
          10_000,
          env.GEMINI_ESCALATION_MODEL.trim(),
        );
      } else if (env.OPENROUTER_API_KEY) {
        try {
          retry = await callOpenRouter(env, bytes, mimeType, correctionPrompt, 10_000);
        } catch {
          retry = await callGemini(env, bytes, mimeType, correctionPrompt, 10_000);
        }
      } else {
        retry = await callGemini(env, bytes, mimeType, correctionPrompt, 10_000);
      }

      const retryReport = validateOcrReceipt(retry);
      if (isBetterCandidate(retry, retryReport, best, bestReport)) {
        best = retry;
        bestReport = retryReport;
      }
    } catch {
      // Retain Pass 1 result if retry fails or times out
    }
  }

  // Apply learned Merchant Menu Memory corrections ($0 active learning)
  best = await applyMerchantMenuCorrections(env.DB, best);

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET daily_scan_count = ?, last_scan_date = ? WHERE telegram_id = ?",
    ).bind(currentCount + 1, today, user.telegram_id),
    env.DB.prepare(
      "INSERT OR REPLACE INTO ocr_cache (sha256, result_json, created_at) VALUES (?, ?, ?)",
    ).bind(hash, JSON.stringify(best), new Date().toISOString()),
  ]);

  return { result: best, fromCache: false };
}

export interface AiProbeDetail {
  status: "ready" | "high_load";
  providers: Record<string, string>;
}

export async function probeAiAvailabilityDetailed(env: Env): Promise<AiProbeDetail> {
  const timeoutMs = 5_000;
  const providers: Record<string, string> = {};
  let configuredAny = false;
  let anyReady = false;

  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    configuredAny = true;
    const t0 = Date.now();
    try {
      const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "OK" }] }],
          generationConfig: { maxOutputTokens: 1, temperature: 0 },
        }),
      });
      providers.gemini = `HTTP ${resp.status} (${Date.now() - t0}ms)`;
      if (resp.ok) anyReady = true;
    } catch (err) {
      providers.gemini = `${err instanceof Error ? err.name : "ERR"} (${Date.now() - t0}ms)`;
    }
  } else {
    providers.gemini = "not_configured";
  }

  const orKey = env.OPENROUTER_API_KEY?.trim();
  if (orKey) {
    configuredAny = true;
    const t0 = Date.now();
    try {
      const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${orKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: env.OPENROUTER_MODEL || "openrouter/free",
          max_tokens: 1,
          temperature: 0,
          messages: [{ role: "user", content: "OK" }],
        }),
      });
      providers.openrouter = `HTTP ${resp.status} (${Date.now() - t0}ms)`;
      if (resp.ok) anyReady = true;
    } catch (err) {
      providers.openrouter = `${err instanceof Error ? err.name : "ERR"} (${Date.now() - t0}ms)`;
    }
  } else {
    providers.openrouter = "not_configured";
  }

  const zaiKey = env.ZAI_API_KEY?.trim();
  if (zaiKey) {
    configuredAny = true;
    const t0 = Date.now();
    try {
      const resp = await fetch("https://api.z.ai/api/paas/v4/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${zaiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: env.ZAI_MODEL || "glm-4.6v-flash",
          max_tokens: 1,
          temperature: 0,
          messages: [{ role: "user", content: "OK" }],
        }),
      });
      providers.zai = `HTTP ${resp.status} (${Date.now() - t0}ms)`;
      if (resp.ok) anyReady = true;
    } catch (err) {
      providers.zai = `${err instanceof Error ? err.name : "ERR"} (${Date.now() - t0}ms)`;
    }
  } else {
    providers.zai = "not_configured";
  }

  return {
    status: !configuredAny || anyReady ? "ready" : "high_load",
    providers,
  };
}

export async function probeAiAvailability(env: Env): Promise<"ready" | "high_load"> {
  const timeoutMs = 5_000;
  let configuredAny = false;

  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey) {
    configuredAny = true;
    try {
      const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        model,
      )}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const resp = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "OK" }] }],
          generationConfig: { maxOutputTokens: 1, temperature: 0 },
        }),
      });
      if (resp.ok) return "ready";
    } catch {
      // Fall through to backup providers
    }
  }

  const orKey = env.OPENROUTER_API_KEY?.trim();
  if (orKey) {
    configuredAny = true;
    try {
      const resp = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${orKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: env.OPENROUTER_MODEL || "openrouter/free",
          max_tokens: 1,
          temperature: 0,
          messages: [{ role: "user", content: "OK" }],
        }),
      });
      if (resp.ok) return "ready";
    } catch {
      // Fall through to Z.ai
    }
  }

  const zaiKey = env.ZAI_API_KEY?.trim();
  if (zaiKey) {
    configuredAny = true;
    try {
      const resp = await fetch("https://api.z.ai/api/paas/v4/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${zaiKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: env.ZAI_MODEL || "glm-4.6v-flash",
          max_tokens: 1,
          temperature: 0,
          messages: [{ role: "user", content: "OK" }],
        }),
      });
      if (resp.ok) return "ready";
    } catch {
      // All providers busy/unavailable
    }
  }

  return configuredAny ? "high_load" : "ready";
}
