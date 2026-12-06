import { Copy, MessageCircle, Send, X } from "lucide-react";
import { formatMinor, getDisplayName } from "../lib/format";
import {
  shareBillViaTelegramPicker,
  triggerHaptic,
  triggerNotificationHaptic,
} from "../lib/telegram";
import type { BillDetail } from "../types/api";

interface PostSummarySheetProps {
  open: boolean;
  bill: BillDetail | null;
  sendingDm: boolean;
  onClose: () => void;
  onSendBotDm: () => Promise<void>;
  onToast: (text: string, tone?: "default" | "success" | "error") => void;
}

export function buildPlainBreakdownText(bill: BillDetail): string {
  const merchant = bill.merchant_name || "JekLuy Bill";
  const totalStr = formatMinor(bill.grand_total_minor, bill.currency_code);
  const lines: string[] = [
    `🧾 ${merchant} — ${totalStr}`,
    "",
    "Per-Person Breakdown:",
  ];

  if (bill.participants.length > 0) {
    for (const part of bill.participants) {
      const name = part.user.username
        ? `@${part.user.username}`
        : getDisplayName(part.user);
      const owed = formatMinor(part.total_minor, bill.currency_code);
      const icon = part.is_paid ? "✅" : "⏳";
      const status = part.is_paid ? "Paid" : "Pending";
      lines.push(`${icon} ${name}: ${owed} (${status})`);
    }
  } else {
    lines.push("No items claimed yet.");
  }

  if (bill.settlement.unclaimed_total_minor > 0) {
    lines.push(
      "",
      `⚠️ Unclaimed: ${formatMinor(bill.settlement.unclaimed_total_minor, bill.currency_code)}`,
    );
  }

  lines.push(
    "",
    `📊 Tax/Fees/Discount: ${bill.proportional_tax ? "Proportional" : "Split evenly"}`,
  );

  return lines.join("\n");
}

export function PostSummarySheet({
  open,
  bill,
  sendingDm,
  onClose,
  onSendBotDm,
  onToast,
}: PostSummarySheetProps) {
  if (!open || !bill) return null;

  const summaryText = buildPlainBreakdownText(bill);
  const shareUrl = bill.share_url || `${window.location.origin}/?startapp=bill_${bill.id}`;

  const handleChooseGroup = () => {
    triggerHaptic("medium");
    shareBillViaTelegramPicker(shareUrl, summaryText);
    onClose();
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(`${summaryText}\n\n${shareUrl}`);
      triggerNotificationHaptic("success");
      onToast("Breakdown copied! Paste it into your group chat.", "success");
      onClose();
    } catch {
      onToast("Could not copy automatically", "error");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-end justify-center"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[430px] bg-card rounded-t-[20px] border-t border-divider px-4 pt-3 safe-bottom"
      >
        <div className="w-9 h-1 rounded-full bg-divider mx-auto mb-3" />
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-[17px] font-semibold text-tg-text">
              Send Breakdown to Group
            </h3>
            <p className="text-[12px] text-tg-hint">
              Pick the Telegram group or friend to receive this summary
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="w-8 h-8 rounded-full bg-neutral-tint inline-flex items-center justify-center text-tg-hint"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Preview of exact breakdown text */}
        <pre className="whitespace-pre-wrap font-sans text-[12.5px] leading-[18px] text-tg-text bg-canvas border border-divider rounded-chip p-3 mb-3 max-h-44 overflow-y-auto tabular-nums">
          {summaryText}
        </pre>

        <div className="space-y-2">
          <button
            type="button"
            onClick={handleChooseGroup}
            className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-btn bg-primary text-primary-fg font-semibold text-[15px] active:opacity-85"
          >
            <Send className="w-4 h-4" />
            <span>Choose Telegram Group</span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-btn bg-neutral-tint text-tg-text text-[13px] font-semibold active:opacity-80"
            >
              <Copy className="w-4 h-4" />
              <span>Copy Text</span>
            </button>

            <button
              type="button"
              disabled={sendingDm}
              onClick={async () => {
                await onSendBotDm();
                onClose();
              }}
              className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-btn bg-neutral-tint text-tg-text text-[13px] font-semibold active:opacity-80 disabled:opacity-50"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{sendingDm ? "Sending..." : "Save in Bot DM"}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
