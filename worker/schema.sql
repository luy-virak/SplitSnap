-- JekLuy / SplitSnap Cloudflare D1 (SQLite) Schema
-- All monetary amounts are stored strictly as INTEGER minor units (cents / riel).

CREATE TABLE IF NOT EXISTS users (
  telegram_id INTEGER PRIMARY KEY,
  username TEXT,
  first_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  payment_qr_url TEXT,
  daily_scan_count INTEGER NOT NULL DEFAULT 0,
  last_scan_date TEXT
);

CREATE TABLE IF NOT EXISTS bills (
  id TEXT PRIMARY KEY,
  host_telegram_id INTEGER NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  merchant_name TEXT,
  currency_code TEXT NOT NULL DEFAULT 'USD',
  receipt_image_url TEXT,
  subtotal_minor INTEGER NOT NULL DEFAULT 0,
  tax_minor INTEGER NOT NULL DEFAULT 0,
  service_charge_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  grand_total_minor INTEGER NOT NULL DEFAULT 0,
  proportional_tax INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'claiming', 'settled')),
  inline_message_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bills_host ON bills(host_telegram_id);
CREATE INDEX IF NOT EXISTS idx_bills_created ON bills(created_at DESC);

CREATE TABLE IF NOT EXISTS bill_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_minor INTEGER NOT NULL DEFAULT 0,
  total_price_minor INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_bill_items_bill ON bill_items(bill_id);

CREATE TABLE IF NOT EXISTS item_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bill_item_id INTEGER NOT NULL REFERENCES bill_items(id) ON DELETE CASCADE,
  user_telegram_id INTEGER NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  share_weight TEXT NOT NULL DEFAULT '1',
  created_at TEXT NOT NULL,
  UNIQUE(bill_item_id, user_telegram_id)
);

CREATE INDEX IF NOT EXISTS idx_item_claims_item ON item_claims(bill_item_id);
CREATE INDEX IF NOT EXISTS idx_item_claims_user ON item_claims(user_telegram_id);

CREATE TABLE IF NOT EXISTS bill_settlements (
  bill_id TEXT NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  user_telegram_id INTEGER NOT NULL REFERENCES users(telegram_id) ON DELETE CASCADE,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  is_paid INTEGER NOT NULL DEFAULT 0,
  paid_at TEXT,
  PRIMARY KEY (bill_id, user_telegram_id)
);

-- Persistent SHA-256 Vision OCR cache ($0 duplicate scans across all edge servers)
CREATE TABLE IF NOT EXISTS ocr_cache (
  sha256 TEXT PRIMARY KEY,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Zero-card media fallback when R2 is not bound (stores compressed ~120KB JPEGs / QRs)
CREATE TABLE IF NOT EXISTS media_files (
  key TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);

-- Active-learning Merchant Menu Memory ($0 auto-correction of recurring Khmer/English dish names)
CREATE TABLE IF NOT EXISTS merchant_menu_corrections (
  merchant_key TEXT NOT NULL,
  raw_name TEXT NOT NULL,
  corrected_name TEXT NOT NULL,
  use_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (merchant_key, raw_name)
);
