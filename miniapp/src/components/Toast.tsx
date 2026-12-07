import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "default" | "success" | "error";
}

interface ToastProps {
  toast: ToastMessage | null;
  onDismiss?: () => void;
}

const TONE_STYLES = {
  default: {
    container: "border-divider",
    iconWrap: "bg-primary-tint text-primary",
    title: "Notice",
    Icon: Info,
  },
  success: {
    container: "border-success-accent/30",
    iconWrap: "bg-success-tint text-success-accent",
    title: "Success",
    Icon: CheckCircle2,
  },
  error: {
    container: "border-danger/35",
    iconWrap: "bg-danger/15 text-danger",
    title: "Something went wrong",
    Icon: AlertCircle,
  },
} as const;

export function Toast({ toast, onDismiss }: ToastProps) {
  if (!toast) return null;

  const tone = toast.tone ?? "default";
  const style = TONE_STYLES[tone];
  const Icon = style.Icon;
  const showTitle = tone === "error" || toast.text.length > 52;

  return (
    <div className="fixed top-3 inset-x-3 z-50 mx-auto max-w-[406px] pointer-events-none">
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-auto flex items-start gap-3 px-3.5 py-3 rounded-2xl bg-card/95 backdrop-blur-md border ${style.container} shadow-[0_12px_32px_rgba(0,0,0,0.28)] text-tg-text`}
      >
        <div
          className={`w-8 h-8 rounded-full inline-flex items-center justify-center shrink-0 mt-0.5 ${style.iconWrap}`}
        >
          <Icon className="w-4 h-4" />
        </div>

        <div className="min-w-0 flex-1 py-0.5">
          {showTitle && (
            <p className="text-[12px] font-semibold uppercase tracking-wide text-tg-hint leading-tight mb-0.5">
              {style.title}
            </p>
          )}
          <p className="text-[13px] font-medium leading-[18px] text-tg-text break-words">
            {toast.text}
          </p>
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss notification"
            className="p-1 -mr-1 -mt-0.5 rounded-full text-tg-hint hover:text-tg-text active:bg-neutral-tint shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
}
