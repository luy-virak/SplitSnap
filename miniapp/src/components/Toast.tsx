import { CheckCircle2, AlertCircle } from "lucide-react";

export interface ToastMessage {
  id: number;
  text: string;
  tone?: "default" | "success" | "error";
}

export function Toast({ toast }: { toast: ToastMessage | null }) {
  if (!toast) return null;

  return (
    <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 w-max max-w-[90vw] pointer-events-none">
      <div
        role="status"
        className="flex items-center gap-2 px-3.5 py-2 rounded-full bg-tg-text text-card text-[13px] font-medium shadow-lg"
      >
        {toast.tone === "success" && <CheckCircle2 className="w-4 h-4 text-success-accent shrink-0" />}
        {toast.tone === "error" && <AlertCircle className="w-4 h-4 text-amber-accent shrink-0" />}
        <span>{toast.text}</span>
      </div>
    </div>
  );
}
