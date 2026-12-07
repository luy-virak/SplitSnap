export type BillStatus = "draft" | "claiming" | "settled";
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

export interface ItemClaim {
  id: number;
  bill_item_id: number;
  user_telegram_id: number;
  share_weight: string | number;
}

export interface BillItem {
  id: number;
  bill_id: string;
  name: string;
  quantity: number;
  unit_price_minor: number;
  total_price_minor: number;
  sort_order: number;
  claims: ItemClaim[];
}

export interface ParticipantSettlement {
  user: UserPublic;
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  total_minor: number;
  rounding_adjustment_minor: number;
  is_paid: boolean;
  paid_at: string | null;
}

export interface SettlementSummary {
  items_sum_minor: number;
  computed_grand_total_minor: number;
  grand_total_minor: number;
  math_mismatch_minor: number;
  has_math_mismatch: boolean;
  claimed_subtotal_minor: number;
  claimed_tax_minor: number;
  claimed_service_charge_minor: number;
  claimed_discount_minor: number;
  claimed_total_minor: number;
  unclaimed_items_minor: number;
  unclaimed_total_minor: number;
  unclaimed_item_ids: number[];
  partially_claimed_item_ids: number[];
  rounding_adjustment_minor: number;
}

export interface BillDetail {
  id: string;
  host_telegram_id: number;
  host: UserPublic;
  merchant_name: string | null;
  currency_code: string;
  receipt_image_url: string | null;
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  grand_total_minor: number;
  proportional_tax: boolean;
  status: BillStatus;
  inline_message_id: string | null;
  share_url: string | null;
  created_at: string;
  items: BillItem[];
  participants: ParticipantSettlement[];
  settlement: SettlementSummary;
  math_mismatch_minor: number;
  active_users: UserPublic[];
  active_count: number;
  ocr_from_cache?: boolean | null;
  ocr_confidence_score?: number | null;
}

export interface BillSummary {
  id: string;
  host_telegram_id: number;
  merchant_name: string | null;
  currency_code: string;
  grand_total_minor: number;
  status: BillStatus;
  created_at: string;
  claimed_total_minor: number;
  claimed_percentage: number;
  participant_count: number;
  is_host: boolean;
}

export interface PostSummaryResponse {
  ok: boolean;
  mode: "inline_edit" | "direct_message";
  inline_message_id: string | null;
  chat_id: number | null;
  summary_html: string;
}

export type AppRoute =
  | { view: "home" }
  | { view: "review"; billId: string }
  | { view: "claim"; billId: string }
  | { view: "breakdown"; billId: string };
