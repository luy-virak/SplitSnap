import { compressImageForUpload } from "./image";
import { getTelegramInitData, isInsideTelegram } from "./telegram";
import type {
  BillDetail,
  BillStatus,
  BillSummary,
  PostSummaryResponse,
  UserPublic,
} from "../types/api";

const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");

const DEV_USER_ID_KEY = "splitsnap_dev_user_id";

export function getDevUserId(): number {
  const stored = window.localStorage.getItem(DEV_USER_ID_KEY);
  if (stored && /^\d+$/.test(stored)) return Number.parseInt(stored, 10);
  return 10001;
}

export function setDevUserId(id: number): void {
  window.localStorage.setItem(DEV_USER_ID_KEY, String(id));
}

export function isBrowserDevMode(): boolean {
  return import.meta.env.DEV && !isInsideTelegram();
}

export function resolveMediaUrl(path: string | null | undefined): string | null {
  if (!path) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${API_BASE}${path}`;
}

function buildAuthHeaders(): Record<string, string> {
  const initData = getTelegramInitData();
  if (initData) {
    return { Authorization: `tma ${initData}` };
  }
  if (import.meta.env.DEV) {
    const devId = getDevUserId();
    return {
      "X-Dev-User-Id": String(devId),
      "X-Dev-Username": `dev_${devId}`,
      "X-Dev-First-Name": devId === 10001 ? "You (Dev)" : `Tester ${devId}`,
    };
  }
  return {};
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<T> {
  const headers: Record<string, string> = {
    ...buildAuthHeaders(),
    ...(init.headers as Record<string, string> | undefined),
  };

  if (!(init.body instanceof FormData) && init.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  let signal = init.signal;
  let controller: AbortController | null = null;
  let timeoutId: number | null = null;

  if (!signal && timeoutMs > 0) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      signal = AbortSignal.timeout(timeoutMs);
    } else {
      controller = new AbortController();
      signal = controller.signal;
      timeoutId = window.setTimeout(() => controller?.abort(), timeoutMs);
    }
  }

  try {
    const resp = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers,
      signal,
    });

    if (!resp.ok) {
      let detail = `Request failed (${resp.status})`;
      try {
        const json = await resp.json();
        if (typeof json?.detail === "string") detail = json.detail;
      } catch {
        // ignore non-json error body
      }
      throw new ApiError(resp.status, detail);
    }

    return (await resp.json()) as T;
  } catch (err) {
    if (err instanceof DOMException && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error("Request timed out (TimeoutError). Please try again.");
    }
    throw err;
  } finally {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
    }
  }
}

export const api = {
  getMe: () => apiFetch<UserPublic>("/api/me"),

  uploadPaymentQr: async (file: File) => {
    const compressed = await compressImageForUpload(file, 1024, 0.88);
    const form = new FormData();
    form.append("file", compressed);
    return apiFetch<UserPublic>("/api/me/payment-qr", { method: "POST", body: form });
  },

  listBills: () => apiFetch<BillSummary[]>("/api/bills"),

  deleteBill: (billId: string) =>
    apiFetch<{ ok: boolean; action: "deleted" | "left" }>(`/api/bills/${billId}`, {
      method: "DELETE",
    }),

  scanReceipt: async (file: File) => {
    // 1800px / 0.85 keeps Khmer subscripts crisp while staying safely <700KB for fast iOS upload
    const compressed = await compressImageForUpload(file, 1800, 0.85, 700 * 1024);
    const form = new FormData();
    form.append("file", compressed);
    return apiFetch<BillDetail>("/api/bills/scan", { method: "POST", body: form }, 30_000);
  },

  createDemoBill: () => apiFetch<BillDetail>("/api/bills/demo", { method: "POST" }),

  getBill: (billId: string) => apiFetch<BillDetail>(`/api/bills/${billId}`),

  updateBill: (
    billId: string,
    payload: Partial<{
      merchant_name: string | null;
      currency_code: string;
      subtotal_minor: number;
      tax_minor: number;
      service_charge_minor: number;
      discount_minor: number;
      grand_total_minor: number;
      proportional_tax: boolean;
      status: BillStatus;
    }>,
  ) =>
    apiFetch<BillDetail>(`/api/bills/${billId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  addItem: (
    billId: string,
    payload: {
      name: string;
      quantity: number;
      unit_price_minor: number;
      total_price_minor?: number;
    },
  ) =>
    apiFetch<BillDetail>(`/api/bills/${billId}/items`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateItem: (
    billId: string,
    itemId: number,
    payload: Partial<{
      name: string;
      quantity: number;
      unit_price_minor: number;
      total_price_minor: number;
    }>,
  ) =>
    apiFetch<BillDetail>(`/api/bills/${billId}/items/${itemId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteItem: (billId: string, itemId: number) =>
    apiFetch<BillDetail>(`/api/bills/${billId}/items/${itemId}`, {
      method: "DELETE",
    }),

  claimItem: (billId: string, itemId: number, shareWeight?: number | null) =>
    apiFetch<BillDetail>(`/api/bills/${billId}/items/${itemId}/claim`, {
      method: "POST",
      body: JSON.stringify(
        shareWeight === undefined ? {} : { share_weight: shareWeight },
      ),
    }),

  markPaid: (billId: string, payload: { user_telegram_id?: number; is_paid: boolean }) =>
    apiFetch<BillDetail>(`/api/bills/${billId}/settlements/mark-paid`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  lockShare: (billId: string) =>
    apiFetch<{ ok: boolean; notified_host: boolean }>(`/api/bills/${billId}/lock-share`, {
      method: "POST",
    }),

  postSummary: (billId: string) =>
    apiFetch<PostSummaryResponse>(`/api/bills/${billId}/post-summary`, {
      method: "POST",
    }),
};

export function buildBillWsUrl(billId: string): string | null {
  const initData = getTelegramInitData();
  if (!initData && !import.meta.env.DEV) {
    return null;
  }

  const base = API_BASE
    ? API_BASE.replace(/^http/, "ws")
    : `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;

  const query = initData
    ? `initData=${encodeURIComponent(initData)}`
    : `devUserId=${encodeURIComponent(String(getDevUserId()))}`;

  return `${base}/ws/bills/${billId}?${query}`;
}
