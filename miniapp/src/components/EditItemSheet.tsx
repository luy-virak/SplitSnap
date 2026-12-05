import { useEffect, useState } from "react";
import { Minus, Plus, Trash2, X } from "lucide-react";
import {
  formatMinor,
  inputStringToMinor,
  isZeroDecimalCurrency,
  minorToInputString,
} from "../lib/format";
import type { BillItem } from "../types/api";

interface EditItemSheetProps {
  open: boolean;
  item: BillItem | null; // null = creating a new item
  currencyCode: string;
  saving?: boolean;
  onClose: () => void;
  onSave: (payload: {
    name: string;
    quantity: number;
    unit_price_minor: number;
    total_price_minor: number;
  }) => void;
  onDelete?: () => void;
}

export function EditItemSheet({
  open,
  item,
  currencyCode,
  saving = false,
  onClose,
  onSave,
  onDelete,
}: EditItemSheetProps) {
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [unitPriceStr, setUnitPriceStr] = useState("0.00");

  useEffect(() => {
    if (!open) return;
    if (item) {
      setName(item.name);
      setQuantity(item.quantity);
      setUnitPriceStr(minorToInputString(item.unit_price_minor, currencyCode));
    } else {
      setName("");
      setQuantity(1);
      setUnitPriceStr(isZeroDecimalCurrency(currencyCode) ? "0" : "0.00");
    }
  }, [open, item, currencyCode]);

  if (!open) return null;

  const unitMinor = inputStringToMinor(unitPriceStr, currencyCode);
  const totalMinor = unitMinor * quantity;
  const canSubmit = name.trim().length > 0 && quantity >= 1 && !saving;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    onSave({
      name: name.trim(),
      quantity,
      unit_price_minor: unitMinor,
      total_price_minor: totalMinor,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end justify-center"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[430px] bg-card rounded-t-[20px] border-t border-divider px-4 pt-3 safe-bottom"
      >
        <div className="w-9 h-1 rounded-full bg-divider mx-auto mb-3" />
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-[17px] font-semibold text-tg-text">
            {item ? "Edit Item" : "Add Missing Item"}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-neutral-tint inline-flex items-center justify-center text-tg-hint"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-[12px] font-medium text-tg-hint mb-1.5">
              Item name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Truffle Fries"
              autoFocus
              className="w-full rounded-chip bg-canvas border border-divider px-3.5 py-2.5 text-[15px] text-tg-text focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-medium text-tg-hint mb-1.5">
                Quantity
              </label>
              <div className="flex items-center justify-between rounded-chip bg-canvas border border-divider px-2 py-1.5">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  aria-label="Decrease quantity"
                  className="w-8 h-8 rounded-full bg-card border border-divider inline-flex items-center justify-center text-tg-text active:scale-95"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="text-[15px] font-semibold tabular-nums text-tg-text">
                  x{quantity}
                </span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => q + 1)}
                  aria-label="Increase quantity"
                  className="w-8 h-8 rounded-full bg-card border border-divider inline-flex items-center justify-center text-tg-text active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-tg-hint mb-1.5">
                Unit price ({currencyCode})
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={unitPriceStr}
                onChange={(e) => setUnitPriceStr(e.target.value)}
                className="w-full rounded-chip bg-canvas border border-divider px-3.5 py-2.5 text-[15px] font-medium tabular-nums text-tg-text focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5 rounded-chip bg-canvas">
            <span className="text-[13px] text-tg-hint">Line total</span>
            <span className="text-[15px] font-semibold tabular-nums text-tg-text">
              {formatMinor(totalMinor, currencyCode)}
            </span>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            {item && onDelete && (
              <button
                type="button"
                disabled={saving}
                onClick={onDelete}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-3 rounded-btn bg-amber-tint text-amber-text font-semibold text-[14px] active:opacity-80"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete</span>
              </button>
            )}
            <button
              type="submit"
              disabled={!canSubmit}
              className="flex-1 py-3 px-4 rounded-btn bg-primary text-primary-fg font-semibold text-[15px] active:opacity-85 disabled:opacity-50"
            >
              {saving ? "Saving..." : item ? "Save Changes" : "Add Item"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
