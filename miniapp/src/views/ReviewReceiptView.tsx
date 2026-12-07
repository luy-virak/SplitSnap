import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Pencil,
  Plus,
  Sparkles,
} from "lucide-react";
import { EditFeeSheet, type FeeFieldKey } from "../components/EditFeeSheet";
import { EditItemSheet } from "../components/EditItemSheet";
import { ReceiptLightboxModal } from "../components/ReceiptLightboxModal";
import { StickyActionDock } from "../components/StickyActionDock";
import { formatMinor, formatShortDate } from "../lib/format";
import { triggerHaptic } from "../lib/telegram";
import type { BillDetail, BillItem } from "../types/api";

const CURRENCIES = ["USD", "KHR", "THB", "EUR", "SGD", "VND", "GBP", "JPY"];

interface ReviewReceiptViewProps {
  bill: BillDetail;
  saving: boolean;
  onUpdateBill: (
    payload: Partial<{
      merchant_name: string | null;
      currency_code: string;
      tax_minor: number;
      service_charge_minor: number;
      discount_minor: number;
      grand_total_minor: number;
      proportional_tax: boolean;
      status: "draft" | "claiming" | "settled";
    }>,
  ) => Promise<void>;
  onAddItem: (payload: {
    name: string;
    quantity: number;
    unit_price_minor: number;
    total_price_minor: number;
  }) => Promise<void>;
  onUpdateItem: (
    itemId: number,
    payload: {
      name: string;
      quantity: number;
      unit_price_minor: number;
      total_price_minor: number;
    },
  ) => Promise<void>;
  onDeleteItem: (itemId: number) => Promise<void>;
  onShareToGroup: () => void;
}

export function ReviewReceiptView({
  bill,
  saving,
  onUpdateBill,
  onAddItem,
  onUpdateItem,
  onDeleteItem,
  onShareToGroup,
}: ReviewReceiptViewProps) {
  const [merchantDraft, setMerchantDraft] = useState(bill.merchant_name || "");
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    setMerchantDraft(bill.merchant_name || "");
  }, [bill.id, bill.merchant_name]);

  const currencyOptions = CURRENCIES.includes(bill.currency_code)
    ? CURRENCIES
    : [bill.currency_code, ...CURRENCIES];

  const [itemSheetOpen, setItemSheetOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<BillItem | null>(null);

  const [feeSheet, setFeeSheet] = useState<{
    open: boolean;
    field: FeeFieldKey;
    label: string;
    currentMinor: number;
  }>({
    open: false,
    field: "tax_minor",
    label: "Tax / VAT",
    currentMinor: 0,
  });

  const confidencePct = Math.round((bill.ocr_confidence_score ?? 0.98) * 100);
  const hasMismatch = bill.math_mismatch_minor !== 0;

  const commitMerchantBlur = () => {
    const trimmed = merchantDraft.trim();
    if (trimmed !== (bill.merchant_name || "")) {
      void onUpdateBill({ merchant_name: trimmed || "Untitled Receipt" });
    }
  };

  const openFeeEditor = (field: FeeFieldKey, label: string, currentMinor: number) => {
    triggerHaptic("light");
    setFeeSheet({ open: true, field, label, currentMinor });
  };

  return (
    <div className="px-4 pt-4 pb-28 space-y-3">
      {/* Header */}
      <header className="flex items-center justify-between gap-2 px-0.5">
        <div>
          <h1 className="text-[20px] font-bold leading-[26px] tracking-[-0.3px] text-tg-text">
            Review Receipt
          </h1>
          <p className="text-[12px] text-tg-hint">{formatShortDate(bill.created_at)}</p>
        </div>
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-success-tint text-success-text text-[11px] font-semibold">
          <Sparkles className="w-3 h-3 text-success-accent" />
          AI Scanned · {confidencePct}%
        </span>
      </header>

      {/* Merchant, Currency & View Photo Card */}
      <section className="bg-card rounded-card border border-divider p-4 space-y-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={merchantDraft}
            onChange={(e) => setMerchantDraft(e.target.value)}
            onBlur={commitMerchantBlur}
            placeholder="Restaurant or store name"
            aria-label="Merchant name"
            className="flex-1 min-w-0 text-[17px] font-semibold text-tg-text bg-transparent border-b border-transparent focus:border-primary focus:outline-none py-0.5"
          />
          <select
            value={bill.currency_code}
            aria-label="Currency"
            onChange={(e) => {
              triggerHaptic("light");
              void onUpdateBill({ currency_code: e.target.value });
            }}
            className="rounded-chip bg-neutral-tint text-tg-text text-[13px] font-semibold px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary"
          >
            {currencyOptions.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between pt-1 border-t border-divider">
          <span className="text-[13px] text-tg-hint">
            {bill.items.length} {bill.items.length === 1 ? "item" : "items"} parsed
          </span>
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              setLightboxOpen(true);
            }}
            className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-primary active:opacity-75"
          >
            <Eye className="w-4 h-4" />
            <span>View Photo</span>
          </button>
        </div>
      </section>

      {/* Math Match or Amber Mismatch Warning */}
      {hasMismatch ? (
        <div className="rounded-card bg-amber-tint border border-amber-accent/30 px-4 py-3 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-accent shrink-0 mt-0.5" />
            <div>
              <p className="text-[13px] font-semibold text-amber-text">
                Receipt total off by{" "}
                <span className="tabular-nums">
                  {formatMinor(Math.abs(bill.math_mismatch_minor), bill.currency_code)}
                </span>
              </p>
              <p className="text-[12px] text-amber-text/85 mt-0.5">
                Items + fees equal{" "}
                <span className="font-semibold tabular-nums">
                  {formatMinor(bill.settlement.computed_grand_total_minor, bill.currency_code)}
                </span>
                , receipt says{" "}
                <span className="font-semibold tabular-nums">
                  {formatMinor(bill.grand_total_minor, bill.currency_code)}
                </span>
                .
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => {
              triggerHaptic("light");
              void onUpdateBill({
                grand_total_minor: bill.settlement.computed_grand_total_minor,
              });
            }}
            className="px-2.5 py-1.5 rounded-full bg-amber-accent text-white text-[11px] font-semibold shrink-0 active:opacity-85"
          >
            Sync Total
          </button>
        </div>
      ) : (
        <div className="rounded-card bg-success-tint px-3.5 py-2.5 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-success-accent shrink-0" />
          <span className="text-[13px] font-medium text-success-text">
            Totals match receipt exactly
          </span>
        </div>
      )}

      {/* Parsed Line Items Card */}
      <section className="bg-card rounded-card border border-divider overflow-hidden">
        <div className="px-4 py-3 border-b border-divider flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-tg-text">Parsed Items</h2>
          <span className="text-[12px] text-tg-hint">Tap pencil to edit</span>
        </div>

        <div className="divide-y divide-divider">
          {bill.items.map((item) => (
            <div
              key={item.id}
              className="px-4 py-3 flex items-center justify-between gap-2.5"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full bg-neutral-tint text-tg-hint text-[11px] font-semibold tabular-nums shrink-0">
                  x{item.quantity}
                </span>
                <div className="min-w-0">
                  <p className="text-[15px] font-medium text-tg-text truncate">{item.name}</p>
                  {item.quantity > 1 && (
                    <p className="text-[12px] text-tg-hint tabular-nums">
                      {formatMinor(item.unit_price_minor, bill.currency_code)} each
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[15px] font-semibold tabular-nums text-tg-text">
                  {formatMinor(item.total_price_minor, bill.currency_code)}
                </span>
                <button
                  type="button"
                  aria-label={`Edit ${item.name}`}
                  onClick={() => {
                    triggerHaptic("light");
                    setEditingItem(item);
                    setItemSheetOpen(true);
                  }}
                  className="w-8 h-8 rounded-full inline-flex items-center justify-center text-tg-hint hover:bg-neutral-tint active:scale-95"
                >
                  <Pencil className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="px-4 py-3 border-t border-divider">
          <button
            type="button"
            onClick={() => {
              triggerHaptic("light");
              setEditingItem(null);
              setItemSheetOpen(true);
            }}
            className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-primary active:opacity-75"
          >
            <Plus className="w-4 h-4" />
            <span>Add missing item</span>
          </button>
        </div>
      </section>

      {/* Fees, Discount & Grand Total Card */}
      <section className="bg-card rounded-card border border-divider overflow-hidden divide-y divide-divider">
        <div className="px-4 py-3 flex items-center justify-between text-[14px]">
          <span className="text-tg-hint">Subtotal</span>
          <span className="font-medium tabular-nums text-tg-text">
            {formatMinor(bill.settlement.items_sum_minor, bill.currency_code)}
          </span>
        </div>

        <button
          type="button"
          onClick={() =>
            openFeeEditor("service_charge_minor", "Service Charge", bill.service_charge_minor)
          }
          className="w-full px-4 py-3 flex items-center justify-between text-[14px] active:bg-neutral-tint"
        >
          <span className="text-tg-hint inline-flex items-center gap-1.5">
            Service Charge
            <Pencil className="w-3.5 h-3.5 opacity-60" />
          </span>
          <span className="font-medium tabular-nums text-tg-text">
            {formatMinor(bill.service_charge_minor, bill.currency_code)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => openFeeEditor("tax_minor", "Tax / VAT", bill.tax_minor)}
          className="w-full px-4 py-3 flex items-center justify-between text-[14px] active:bg-neutral-tint"
        >
          <span className="text-tg-hint inline-flex items-center gap-1.5">
            Tax / VAT
            <Pencil className="w-3.5 h-3.5 opacity-60" />
          </span>
          <span className="font-medium tabular-nums text-tg-text">
            {formatMinor(bill.tax_minor, bill.currency_code)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => openFeeEditor("discount_minor", "Discount", bill.discount_minor)}
          className="w-full px-4 py-3 flex items-center justify-between text-[14px] active:bg-neutral-tint"
        >
          <span className={bill.discount_minor > 0 ? "text-success-text font-medium" : "text-primary font-medium"}>
            {bill.discount_minor > 0 ? "Discount" : "+ Add discount"}
          </span>
          <span className="font-medium tabular-nums text-success-text">
            {bill.discount_minor > 0
              ? `-${formatMinor(bill.discount_minor, bill.currency_code)}`
              : formatMinor(0, bill.currency_code)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => openFeeEditor("grand_total_minor", "Grand Total", bill.grand_total_minor)}
          className="w-full px-4 py-3.5 flex items-center justify-between text-[16px] font-bold active:bg-neutral-tint"
        >
          <span className="text-tg-text">Grand Total</span>
          <span className="tabular-nums text-tg-text">
            {formatMinor(bill.grand_total_minor, bill.currency_code)}
          </span>
        </button>
      </section>

      {/* Proportional Tax Toggle Card */}
      <section className="bg-card rounded-card border border-divider px-4 py-3.5 flex items-center justify-between gap-3">
        <div>
          <p className="text-[14px] font-medium text-tg-text">
            Split tax &amp; service proportionally
          </p>
          <p className="text-[12px] text-tg-hint">
            {bill.proportional_tax
              ? "Weighted by each person's item subtotal"
              : "Split evenly across all participants"}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={bill.proportional_tax}
          aria-label="Split tax and service proportionally"
          onClick={() => {
            triggerHaptic("light");
            void onUpdateBill({ proportional_tax: !bill.proportional_tax });
          }}
          className={`relative inline-flex h-[28px] w-[48px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-200 ${
            bill.proportional_tax ? "bg-primary" : "bg-divider"
          }`}
        >
          <span
            className={`inline-block h-[24px] w-[24px] rounded-full bg-white shadow-sm transition-transform duration-200 ${
              bill.proportional_tax ? "translate-x-[20px]" : "translate-x-0"
            }`}
          />
        </button>
      </section>

      <StickyActionDock
        label="Share to Group Chat"
        loading={saving}
        onClick={onShareToGroup}
      />

      <ReceiptLightboxModal
        open={lightboxOpen}
        imageUrl={bill.receipt_image_url}
        merchantName={bill.merchant_name}
        onClose={() => setLightboxOpen(false)}
      />

      <EditItemSheet
        open={itemSheetOpen}
        item={editingItem}
        currencyCode={bill.currency_code}
        saving={saving}
        onClose={() => setItemSheetOpen(false)}
        onSave={async (payload) => {
          if (editingItem) {
            await onUpdateItem(editingItem.id, payload);
          } else {
            await onAddItem(payload);
          }
          setItemSheetOpen(false);
        }}
        onDelete={
          editingItem
            ? async () => {
                await onDeleteItem(editingItem.id);
                setItemSheetOpen(false);
              }
            : undefined
        }
      />

      <EditFeeSheet
        open={feeSheet.open}
        label={feeSheet.label}
        currentMinor={feeSheet.currentMinor}
        currencyCode={bill.currency_code}
        saving={saving}
        onClose={() => setFeeSheet((prev) => ({ ...prev, open: false }))}
        onSave={async (amountMinor) => {
          const patch: Record<string, number> = { [feeSheet.field]: amountMinor };
          if (feeSheet.field !== "grand_total_minor") {
            // Auto-keep grand_total_minor aligned when editing a fee on an exact receipt
            const nextService =
              feeSheet.field === "service_charge_minor" ? amountMinor : bill.service_charge_minor;
            const nextTax = feeSheet.field === "tax_minor" ? amountMinor : bill.tax_minor;
            const nextDiscount =
              feeSheet.field === "discount_minor" ? amountMinor : bill.discount_minor;
            if (bill.math_mismatch_minor === 0) {
              patch.grand_total_minor = Math.max(
                0,
                bill.settlement.items_sum_minor + nextService + nextTax - nextDiscount,
              );
            }
          }
          await onUpdateBill(patch);
          setFeeSheet((prev) => ({ ...prev, open: false }));
        }}
      />
    </div>
  );
}
