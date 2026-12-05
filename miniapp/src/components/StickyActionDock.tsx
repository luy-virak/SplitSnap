import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { isInsideTelegram, useTelegramMainButton } from "../lib/telegram";

interface StickyActionDockProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  loading?: boolean;
  summary?: ReactNode;
}

export function StickyActionDock({
  label,
  onClick,
  disabled = false,
  loading = false,
  summary,
}: StickyActionDockProps) {
  const inTelegram = isInsideTelegram();

  useTelegramMainButton({
    text: label,
    visible: inTelegram,
    disabled,
    loading,
    onClick,
  });

  // Inside Telegram, native MainButton handles the CTA; only render dock if there's a summary strip
  if (inTelegram && !summary) {
    return null;
  }

  return (
    <div className="fixed bottom-0 left-0 right-0 z-30 flex justify-center pointer-events-none">
      <div className="w-full max-w-[430px] bg-card/95 backdrop-blur-md border-t border-divider px-4 pt-3 safe-bottom pointer-events-auto">
        {summary && <div className="mb-2.5">{summary}</div>}
        {!inTelegram && (
          <button
            type="button"
            disabled={disabled || loading}
            onClick={onClick}
            className="w-full inline-flex items-center justify-center gap-2 bg-primary text-primary-fg font-semibold text-[16px] leading-5 tracking-[-0.1px] py-3.5 px-4 rounded-btn transition-opacity duration-150 active:opacity-85 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{label}</span>
          </button>
        )}
      </div>
    </div>
  );
}
