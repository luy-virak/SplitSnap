const ZERO_DECIMAL = new Set(["KHR", "VND", "JPY", "KRW", "IDR", "LAK"]);
const SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  THB: "฿",
  JPY: "¥",
  KRW: "₩",
  KHR: "៛",
  VND: "₫",
};

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatMinorAmount(amountMinor: number, currencyCode = "USD"): string {
  const code = (currencyCode || "USD").toUpperCase();
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(amountMinor));
  const symbol = SYMBOLS[code];

  if (ZERO_DECIMAL.has(code)) {
    const formatted = abs.toLocaleString("en-US");
    if (code === "KHR" || code === "VND") return `${sign}${formatted}${symbol}`;
    if (symbol) return `${sign}${symbol}${formatted}`;
    return `${sign}${formatted} ${code}`;
  }

  const major = Math.floor(abs / 100);
  const minor = abs % 100;
  const formatted = `${major.toLocaleString("en-US")}.${minor.toString().padStart(2, "0")}`;
  if (symbol) return `${sign}${symbol}${formatted}`;
  return `${sign}${code} ${formatted}`;
}

export function buildMiniappUrl(baseUrl: string, startapp?: string): string {
  const cleaned = baseUrl.replace(/\/+$/, "");
  if (!startapp) return cleaned;
  const sep = cleaned.includes("?") ? "&" : "?";
  return `${cleaned}${sep}startapp=${encodeURIComponent(startapp)}`;
}

export function buildTmeDeepLink(
  botUsername: string,
  miniappShortName: string,
  billId: string,
): string {
  const cleanUser = botUsername.replace(/^@/, "").trim();
  const cleanShort = miniappShortName.replace(/^\/+|\/+$/g, "") || "app";
  return `https://t.me/${cleanUser}/${cleanShort}?startapp=bill_${billId}`;
}

export function generateBillId(size = 12): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  let id = "";
  for (let i = 0; i < size; i++) {
    id += alphabet[bytes[i] & 63];
  }
  return id;
}

const VALID_BILL_STATUSES = new Set(["draft", "claiming", "settled"]);

export function isValidBillStatus(val: unknown): val is "draft" | "claiming" | "settled" {
  return typeof val === "string" && VALID_BILL_STATUSES.has(val);
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export function encodeUtf8Base64(text: string): string {
  const bytes = utf8Encoder.encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function decodeUtf8Base64(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return utf8Decoder.decode(bytes);
}
