export const MAX_AUTH_AGE_SECONDS = 86_400; // 24 hours
export const MAX_FUTURE_SKEW_SECONDS = 60;

export class TelegramAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TelegramAuthError";
  }
}

export interface TelegramUserData {
  id: number;
  first_name: string;
  last_name?: string | null;
  username?: string | null;
  photo_url?: string | null;
}

const encoder = new TextEncoder();

async function hmacSha256(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyTelegramInitData(
  initData: string,
  botToken: string,
  options: { maxAgeSeconds?: number; now?: number } = {},
): Promise<TelegramUserData> {
  if (!botToken) {
    throw new TelegramAuthError("BOT_TOKEN is not configured");
  }
  if (!initData || !initData.trim()) {
    throw new TelegramAuthError("Missing Telegram initData");
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  if (!receivedHash) {
    throw new TelegramAuthError("Missing hash in initData");
  }

  const entries: Array<[string, string]> = [];
  params.forEach((value, key) => {
    if (key !== "hash") entries.push([key, value]);
  });
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const dataCheckString = entries.map(([k, v]) => `${k}=${v}`).join("\n");
  const secretKey = await hmacSha256(encoder.encode("WebAppData"), botToken);
  const expectedHash = toHex(await hmacSha256(secretKey, dataCheckString));

  if (!timingSafeEqual(expectedHash, receivedHash)) {
    throw new TelegramAuthError("Invalid initData signature");
  }

  const rawAuthDate = params.get("auth_date");
  if (!rawAuthDate || !/^\d+$/.test(rawAuthDate)) {
    throw new TelegramAuthError("Invalid auth_date in initData");
  }

  const authDate = Number.parseInt(rawAuthDate, 10);
  const currentTs = options.now ?? Math.floor(Date.now() / 1000);
  const maxAge = options.maxAgeSeconds ?? MAX_AUTH_AGE_SECONDS;

  if (currentTs - authDate > maxAge) {
    throw new TelegramAuthError("Expired initData auth_date");
  }
  if (authDate - currentTs > MAX_FUTURE_SKEW_SECONDS) {
    throw new TelegramAuthError("auth_date is in the future");
  }

  const rawUser = params.get("user");
  if (!rawUser) {
    throw new TelegramAuthError("Missing user payload in initData");
  }

  try {
    const parsed = JSON.parse(rawUser) as Partial<TelegramUserData>;
    if (typeof parsed.id !== "number" || !Number.isInteger(parsed.id)) {
      throw new Error("Invalid user id");
    }
    return {
      id: parsed.id,
      first_name: typeof parsed.first_name === "string" ? parsed.first_name : "",
      last_name: parsed.last_name ?? null,
      username: parsed.username ?? null,
      photo_url: parsed.photo_url ?? null,
    };
  } catch {
    throw new TelegramAuthError("Invalid user JSON in initData");
  }
}
