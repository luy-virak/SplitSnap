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
