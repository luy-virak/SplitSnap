import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";

const SCAN_STAGES = [
  "Optimizing receipt photo...",
  "Reading dishes & quantities with AI...",
  "Extracting tax, service & discounts...",
  "Verifying receipt math...",
];

export function ScanningOverlay({ visible }: { visible: boolean }) {
  const [stageIdx, setStageIdx] = useState(0);

  useEffect(() => {
    if (!visible) {
      setStageIdx(0);
      return;
    }
    const timer = window.setInterval(() => {
      setStageIdx((idx) => (idx < SCAN_STAGES.length - 1 ? idx + 1 : idx));
    }, 1300);
    return () => window.clearInterval(timer);
  }, [visible]);

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-50 bg-canvas/95 backdrop-blur-md flex flex-col items-center justify-center px-6">
      <div className="w-full max-w-[320px] bg-card rounded-card border border-divider p-5 text-center relative overflow-hidden">
        <div className="relative mx-auto w-28 h-36 rounded-chip bg-canvas border border-divider p-3 overflow-hidden mb-5">
          <div className="space-y-2">
            <div className="h-2.5 w-16 bg-divider rounded-full mx-auto" />
            <div className="h-2 w-full bg-divider/70 rounded-full" />
            <div className="h-2 w-4/5 bg-divider/70 rounded-full" />
            <div className="h-2 w-full bg-divider/70 rounded-full" />
            <div className="h-2 w-3/4 bg-divider/70 rounded-full" />
            <div className="pt-2 border-t border-divider flex justify-between">
              <div className="h-2.5 w-10 bg-primary/30 rounded-full" />
              <div className="h-2.5 w-10 bg-primary/50 rounded-full" />
            </div>
          </div>
          <div className="animate-scan-beam absolute inset-x-0 top-0 h-10 bg-gradient-to-b from-transparent via-primary/25 to-primary/40 border-b-2 border-primary" />
        </div>

        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-tint text-primary-text text-[11px] font-semibold mb-2">
          <Sparkles className="w-3.5 h-3.5" />
          <span>Vision OCR Active</span>
        </div>

        <h3 className="text-[17px] font-semibold text-tg-text">Scanning Receipt</h3>
        <p className="text-[13px] text-tg-hint mt-1 min-h-[20px]">{SCAN_STAGES[stageIdx]}</p>

        <div className="mt-4 h-1.5 w-full rounded-full bg-neutral-tint overflow-hidden">
          <div
            className="h-full bg-primary rounded-full transition-all duration-500"
            style={{ width: `${((stageIdx + 1) / SCAN_STAGES.length) * 100}%` }}
          />
        </div>
      </div>
    </div>
  );
}
