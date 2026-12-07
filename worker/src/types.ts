export interface Env {
  DB: D1Database;
  BILL_ROOM: DurableObjectNamespace;
  MEDIA_BUCKET?: R2Bucket;

  BOT_TOKEN: string;
  BOT_USERNAME: string;
  MINIAPP_SHORT_NAME: string;
  WEBHOOK_SECRET: string;
  MINIAPP_URL: string;
  GEMINI_API_KEY: string;
  GEMINI_MODEL: string;
  GEMINI_ESCALATION_MODEL?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL: string;
  ZAI_API_KEY?: string;
  ZAI_MODEL?: string;
  DAILY_SCAN_LIMIT: string;
  DEV_BYPASS_AUTH: string;
}

export type BillStatus = "draft" | "claiming" | "settled";

export interface UserRow {
  telegram_id: number;
  username: string | null;
  first_name: string;
  avatar_url: string | null;
  payment_qr_url: string | null;
  daily_scan_count: number;
  last_scan_date: string | null;
}

export type AiStatus = "ready" | "high_load";

export interface UserPublic {
  telegram_id: number;
  username: string | null;
  first_name: string;
  avatar_url: string | null;
  payment_qr_url: string | null;
  daily_scan_count?: number;
  daily_scan_limit?: number;
  ai_status?: AiStatus;
}

export interface BillRow {
  id: string;
  host_telegram_id: number;
  merchant_name: string | null;
  currency_code: string;
  receipt_image_url: string | null;
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  grand_total_minor: number;
  proportional_tax: number; // SQLite 0 | 1
  status: BillStatus;
  inline_message_id: string | null;
  created_at: string;
}

export interface BillItemRow {
  id: number;
  bill_id: string;
  name: string;
  quantity: number;
  unit_price_minor: number;
  total_price_minor: number;
  sort_order: number;
}

export interface ItemClaimRow {
  id: number;
  bill_item_id: number;
  user_telegram_id: number;
  share_weight: string;
  created_at: string;
}

export interface BillSettlementRow {
  bill_id: string;
  user_telegram_id: number;
  amount_minor: number;
  is_paid: number; // SQLite 0 | 1
  paid_at: string | null;
}

export interface OCRLineItem {
  name: string;
  quantity: number;
  unit_price_minor: number;
  total_price_minor: number;
}

export interface OCRReceiptResult {
  raw_lines?: string[];
  merchant_name: string | null;
  receipt_date: string | null;
  currency_code: string;
  items: OCRLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  grand_total_minor: number;
  confidence_score: number;
  low_confidence_fields?: string[];
}
