const ZERO_DECIMAL_CURRENCIES = new Set(["KHR", "VND", "JPY", "KRW", "IDR", "LAK"]);

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  THB: "฿",
  JPY: "¥",
  KRW: "₩",
  KHR: "៛",
  VND: "₫",
};

export function isZeroDecimalCurrency(currencyCode: string): boolean {
  return ZERO_DECIMAL_CURRENCIES.has((currencyCode || "USD").toUpperCase());
}

export function formatMinor(amountMinor: number, currencyCode = "USD"): string {
  const code = (currencyCode || "USD").toUpperCase();
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(Math.round(amountMinor));
  const symbol = CURRENCY_SYMBOLS[code];

  if (ZERO_DECIMAL_CURRENCIES.has(code)) {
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

export function minorToInputString(amountMinor: number, currencyCode = "USD"): string {
  if (isZeroDecimalCurrency(currencyCode)) {
    return String(Math.round(amountMinor));
  }
  return (amountMinor / 100).toFixed(2);
}

export function inputStringToMinor(raw: string, currencyCode = "USD"): number {
  const cleaned = raw.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const parsed = Number.parseFloat(cleaned);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  if (isZeroDecimalCurrency(currencyCode)) {
    return Math.round(parsed);
  }
  return Math.round(parsed * 100);
}

export function getDisplayName(user: {
  first_name?: string;
  username?: string | null;
  telegram_id: number;
}): string {
  if (user.first_name?.trim()) return user.first_name.trim();
  if (user.username?.trim()) return `@${user.username.trim()}`;
  return `User ${user.telegram_id}`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

const AVATAR_PALETTES = [
  { bg: "#E0E7FF", text: "#3730A3" }, // Stitch Avatar Indigo
  { bg: "#FFE4E6", text: "#9F1239" }, // Stitch Avatar Rose
  { bg: "#CCFBF1", text: "#115E59" }, // Stitch Avatar Teal
  { bg: "#E9F1FF", text: "#00497B" }, // Stitch Primary Tint
  { bg: "#FEF3C7", text: "#92400E" }, // Stitch Amber Tint
];

export function getAvatarColors(telegramId: number): { bg: string; text: string } {
  const index = Math.abs(telegramId) % AVATAR_PALETTES.length;
  return AVATAR_PALETTES[index];
}

export function formatShortDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleDateString("en-US", {
      weekday: "short",
      month: "short",
      day: "numeric",
    });
  } catch {
    return "";
  }
}
