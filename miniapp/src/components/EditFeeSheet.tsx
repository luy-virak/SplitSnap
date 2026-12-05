import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { inputStringToMinor, minorToInputString } from "../lib/format";

export type FeeFieldKey = "service_charge_minor" | "tax_minor" | "discount_minor" | "grand_total_minor";

interface EditFeeSheetProps {
  open: boolean;
  label: string;
  currentMinor: number;
  currencyCode: string;
  saving?: boolean;
  onClose: () => void;
  onSave: (amountMinor: number) => void;
}

export function EditFeeSheet({
  open,
  label,
  currentMinor,
  currencyCode,
  saving = false,
  onClose,
  onSave,
}: EditFeeSheetProps) {
  const [valueStr, setValueStr] = useState("0.00");

  useEffect(() => {
    if (open) {
      setValueStr(minorToInputString(currentMinor, currencyCode));
    }
  }, [open, currentMinor, currencyCode]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(inputStringToMinor(valueStr, currencyCode));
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
          <h3 className="text-[17px] font-semibold text-tg-text">Edit {label}</h3>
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
              Amount ({currencyCode})
            </label>
            <input
              type="text"
              inputMode="decimal"
              value={valueStr}
              onChange={(e) => setValueStr(e.target.value)}
              autoFocus
              className="w-full rounded-chip bg-canvas border border-divider px-3.5 py-3 text-[18px] font-semibold tabular-nums text-tg-text focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full py-3 px-4 rounded-btn bg-primary text-primary-fg font-semibold text-[15px] active:opacity-85 disabled:opacity-50"
          >
            {saving ? "Saving..." : `Update ${label}`}
          </button>
        </div>
      </form>
    </div>
  );
}
