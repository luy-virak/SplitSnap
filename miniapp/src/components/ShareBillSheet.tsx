import { Copy, Send, Share2, X } from "lucide-react";
import { formatMinor } from "../lib/format";
import {
  isInsideTelegram,
  shareBillInline,
  shareBillViaTelegramPicker,
  triggerHaptic,
  triggerNotificationHaptic,
} from "../lib/telegram";
import type { BillDetail } from "../types/api";

interface ShareBillSheetProps {
  open: boolean;
  bill: BillDetail | null;
  onClose: () => void;
  onToast: (text: string, tone?: "default" | "success" | "error") => void;
}

export function ShareBillSheet({
  open,
  bill,
  onClose,
  onToast,
}: ShareBillSheetProps) {
  if (!open || !bill) return null;

  const fallbackUrl = `${window.location.origin}/?startapp=bill_${bill.id}`;
  const shareUrl = bill.share_url || fallbackUrl;
  const merchant = bill.merchant_name || "Our Bill";
  const totalStr = formatMinor(bill.grand_total_minor, bill.currency_code);
  const shareText = `🧾 ${merchant} (${totalStr}) — Tap to claim your items on JekLuy!`;

  const handleTelegramShare = () => {
    triggerHaptic("medium");
    const ok = shareBillViaTelegramPicker(shareUrl, shareText);
    if (!ok) {
      onToast("Copy the link below to share in your group", "default");
    }
  };

  const handleInlineShare = () => {
    triggerHaptic("light");
    const ok = shareBillInline(bill.id);
    if (!ok) {
      handleTelegramShare();
    }
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      triggerNotificationHaptic("success");
      onToast("Invite link copied! Paste it in your group chat.", "success");
    } catch {
      onToast(shareUrl, "default");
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
          <div className="min-w-0">
            <h3 className="text-[17px] font-semibold text-tg-text">Share to Group Chat</h3>
            <p className="text-[12px] text-tg-hint truncate">
              {merchant} · <span className="tabular-nums font-semibold">{totalStr}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share sheet"
            className="w-8 h-8 rounded-full bg-neutral-tint inline-flex items-center justify-center text-tg-hint"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-[13px] text-tg-hint mb-3">
          Send this link to your Telegram group so friends can tap and claim their dishes in real time.
        </p>

        {/* Visible Invite Link Box */}
        <div className="flex items-center gap-2 rounded-chip bg-canvas border border-divider px-3 py-2.5 mb-3">
          <span className="text-[12px] text-tg-text font-mono truncate flex-1 select-all">
            {shareUrl}
          </span>
          <button
            type="button"
            onClick={() => void handleCopyLink()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-primary-tint text-primary-text text-[12px] font-semibold shrink-0 active:opacity-80"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Copy</span>
          </button>
        </div>

        {/* Share Action Buttons */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={handleTelegramShare}
            className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-btn bg-primary text-primary-fg font-semibold text-[15px] active:opacity-85"
          >
            <Send className="w-4 h-4" />
            <span>Choose Telegram Group</span>
          </button>

          {isInsideTelegram() && (
            <button
              type="button"
              onClick={handleInlineShare}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-btn bg-neutral-tint text-tg-text font-semibold text-[14px] active:opacity-80"
            >
              <Share2 className="w-4 h-4" />
              <span>Share as Interactive Bot Card</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
