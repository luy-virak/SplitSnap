import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  ChevronRight,
  QrCode,
  ReceiptText,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { formatMinor, formatShortDate } from "../lib/format";
import { resolveMediaUrl } from "../lib/api";
import { triggerHaptic } from "../lib/telegram";
import type { BillSummary, UserPublic } from "../types/api";

const MAX_RECENT_BILLS = 8;
const SWIPE_ACTION_WIDTH = 84;

interface HomeViewProps {
  user: UserPublic | null;
  bills: BillSummary[];
  loadingBills: boolean;
  loadError?: boolean;
  onRetryLoad?: () => void;
  uploadingQr: boolean;
  onScanFile: (file: File) => void;
  onUploadQr: (file: File) => void;
  onOpenBill: (bill: BillSummary) => void;
  onDeleteBill: (bill: BillSummary) => Promise<void>;
}

const STATUS_STYLES: Record<
  BillSummary["status"],
  { label: string; className: string }
> = {
  draft: { label: "Draft", className: "bg-amber-tint text-amber-text" },
  claiming: { label: "Claiming", className: "bg-primary-tint text-primary-text" },
  settled: { label: "Settled", className: "bg-success-tint text-success-text" },
};

export function HomeView({
  user,
  bills,
  loadingBills,
  loadError = false,
  onRetryLoad,
  uploadingQr,
  onScanFile,
  onUploadQr,
  onOpenBill,
  onDeleteBill,
}: HomeViewProps) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const qrInputRef = useRef<HTMLInputElement | null>(null);
  const [qrPreviewOpen, setQrPreviewOpen] = useState(false);
  const [swipedBillId, setSwipedBillId] = useState<string | null>(null);
  const [deletingBillId, setDeletingBillId] = useState<string | null>(null);

  const qrUrl = resolveMediaUrl(user?.payment_qr_url);
  const scansUsed = user?.daily_scan_count ?? 0;
  const scanLimit = user?.daily_scan_limit ?? 10;
  const scanLimitReached = scansUsed >= scanLimit;
  const aiHighLoad = user?.ai_status === "high_load";

  const handleScanChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      triggerHaptic("medium");
      onScanFile(file);
    }
  };

  const handleQrChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      triggerHaptic("light");
      onUploadQr(file);
    }
  };

  return (
    <div className="px-4 pt-4 pb-8 space-y-3">
      {/* Header */}
      <header className="flex items-center justify-between px-0.5 pb-1">
        <div>
          <h1 className="text-[20px] font-bold leading-[26px] tracking-[-0.3px] text-tg-text">
            JekLuy
          </h1>
          <p className="text-[13px] text-tg-hint">
            Snap a receipt, split with your group in seconds
          </p>
        </div>
        {aiHighLoad ? (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-tint text-amber-text text-[11px] font-semibold shrink-0">
            <AlertTriangle className="w-3 h-3 shrink-0" />
            AI High Load
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-success-tint text-success-text text-[11px] font-semibold shrink-0">
            <Sparkles className="w-3 h-3 text-success-accent shrink-0" />
            AI Ready to Use
          </span>
        )}
      </header>

      {/* Primary Scan & Upload Card */}
      <section className="bg-card rounded-card border border-divider p-4 space-y-3">
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleScanChange}
        />
        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleScanChange}
        />

        <div className="w-full rounded-btn border border-dashed border-primary/40 bg-primary-tint/50 p-4 flex flex-col items-center justify-center text-center">
          <div className="w-11 h-11 rounded-full bg-primary text-primary-fg inline-flex items-center justify-center mb-2">
            <ReceiptText className="w-5 h-5" />
          </div>
          <span className="text-[16px] font-semibold text-tg-text">
            Snap or Upload Receipt
          </span>
          <span className="text-[13px] text-tg-hint mt-0.5 mb-2.5">
            Extracts dishes, quantities, tax &amp; service automatically
          </span>

          <div
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[12px] font-semibold tabular-nums mb-3.5 ${
              scanLimitReached
                ? "bg-danger/15 text-danger"
                : scansUsed >= scanLimit - 2
                  ? "bg-amber-tint text-amber-text"
                  : "bg-card border border-divider text-tg-hint"
            }`}
          >
            <span>
              {scanLimitReached
                ? `Daily limit reached (${scansUsed} / ${scanLimit} scans today)`
                : `Scans used today: ${scansUsed} / ${scanLimit}`}
            </span>
          </div>

          <div className="w-full grid grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={scanLimitReached}
              onClick={() => {
                triggerHaptic("light");
                cameraInputRef.current?.click();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-btn bg-primary text-primary-fg text-[14px] font-semibold transition-opacity duration-150 active:opacity-85 disabled:opacity-45"
            >
              <Camera className="w-4 h-4 shrink-0" />
              Take Photo
            </button>
            <button
              type="button"
              disabled={scanLimitReached}
              onClick={() => {
                triggerHaptic("light");
                uploadInputRef.current?.click();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-btn bg-card border border-divider text-tg-text text-[14px] font-semibold transition-opacity duration-150 active:opacity-85 disabled:opacity-45"
            >
              <Upload className="w-4 h-4 shrink-0 text-primary" />
              Upload Photo
            </button>
          </div>
        </div>
      </section>

      {/* Compact My Payment QR Setup Row */}
      <section className="bg-card rounded-card border border-divider overflow-hidden">
        <input
          ref={qrInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={handleQrChange}
        />
        <div className="px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-chip bg-primary-tint text-primary inline-flex items-center justify-center shrink-0 overflow-hidden">
              {qrUrl ? (
                <img src={qrUrl} alt="My Payment QR" className="w-full h-full object-cover" />
              ) : (
                <QrCode className="w-5 h-5" />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-tg-text truncate">
                My Payment QR
              </p>
              <p className="text-[12px] text-tg-hint truncate">
                {qrUrl ? "Saved · Shown to friends at checkout" : "Add KHQR / bank QR to get paid faster"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {qrUrl && (
              <button
                type="button"
                onClick={() => setQrPreviewOpen((v) => !v)}
                className="px-2.5 py-1.5 rounded-full bg-neutral-tint text-tg-text text-[12px] font-medium"
              >
                {qrPreviewOpen ? "Hide" : "Preview"}
              </button>
            )}
            <button
              type="button"
              disabled={uploadingQr}
              onClick={() => qrInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-primary-tint text-primary-text text-[12px] font-semibold active:opacity-80 disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{uploadingQr ? "..." : qrUrl ? "Change" : "Upload"}</span>
            </button>
          </div>
        </div>

        {qrPreviewOpen && qrUrl && (
          <div className="px-4 pb-4 pt-1 border-t border-divider bg-canvas/50 flex justify-center">
            <img
              src={qrUrl}
              alt="Payment QR Preview"
              className="w-44 h-44 rounded-chip object-contain bg-white p-2 border border-divider mt-2"
            />
          </div>
        )}
      </section>

      {/* Recent Bills List */}
      <section className="bg-card rounded-card border border-divider overflow-hidden">
        <div className="px-4 py-3 border-b border-divider flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-tg-text">Recent Bills</h2>
          <span
            className={`text-[12px] font-semibold tabular-nums ${
              bills.length >= MAX_RECENT_BILLS ? "text-amber-text" : "text-tg-hint"
            }`}
          >
            {bills.length} / {MAX_RECENT_BILLS}
          </span>
        </div>

        <div
          className={`px-4 py-2.5 border-b border-divider flex items-start gap-2 text-[12px] leading-[16px] ${
            bills.length >= MAX_RECENT_BILLS
              ? "bg-amber-tint text-amber-text"
              : "bg-amber-tint/55 text-amber-text"
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>
            {bills.length >= MAX_RECENT_BILLS
              ? `Limit reached (${MAX_RECENT_BILLS}/${MAX_RECENT_BILLS}). Scanning a new bill will auto-delete your oldest bill. Swipe left on a bill to delete.`
              : `You can keep up to ${MAX_RECENT_BILLS} bills at a time — older bills are auto-deleted. Swipe left on any bill to delete.`}
          </span>
        </div>

        {loadingBills ? (
          <div className="p-4 space-y-3">
            {[1, 2].map((n) => (
              <div key={n} className="animate-pulse flex items-center justify-between">
                <div className="space-y-1.5">
                  <div className="h-3.5 w-32 bg-neutral-tint rounded" />
                  <div className="h-3 w-24 bg-neutral-tint rounded" />
                </div>
                <div className="h-4 w-14 bg-neutral-tint rounded" />
              </div>
            ))}
          </div>
        ) : loadError && bills.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <div className="w-10 h-10 rounded-full bg-danger/15 text-danger inline-flex items-center justify-center mb-2">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <p className="text-[14px] font-medium text-tg-text">Could not load bills</p>
            <p className="text-[12px] text-tg-hint mt-0.5">
              Check your connection and try again.
            </p>
            {onRetryLoad && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  onRetryLoad();
                }}
                className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-primary-tint text-primary-text text-[12px] font-semibold active:opacity-80"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            )}
          </div>
        ) : bills.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <div className="w-10 h-10 rounded-full bg-neutral-tint text-tg-hint inline-flex items-center justify-center mb-2">
              <ReceiptText className="w-5 h-5" />
            </div>
            <p className="text-[14px] font-medium text-tg-text">No bills yet</p>
            <p className="text-[12px] text-tg-hint mt-0.5">
              Snap or upload a receipt above to split your first bill.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-divider">
            {bills.map((bill) => (
              <SwipeableBillRow
                key={bill.id}
                bill={bill}
                isOpen={swipedBillId === bill.id}
                isDeleting={deletingBillId === bill.id}
                onOpenSwipe={() => setSwipedBillId(bill.id)}
                onCloseSwipe={() =>
                  setSwipedBillId((curr) => (curr === bill.id ? null : curr))
                }
                onSelect={() => {
                  if (swipedBillId) {
                    setSwipedBillId(null);
                    return;
                  }
                  triggerHaptic("light");
                  onOpenBill(bill);
                }}
                onDelete={async () => {
                  triggerHaptic("medium");
                  setDeletingBillId(bill.id);
                  try {
                    await onDeleteBill(bill);
                  } finally {
                    setDeletingBillId(null);
                    setSwipedBillId((curr) => (curr === bill.id ? null : curr));
                  }
                }}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

interface SwipeableBillRowProps {
  bill: BillSummary;
  isOpen: boolean;
  isDeleting: boolean;
  onOpenSwipe: () => void;
  onCloseSwipe: () => void;
  onSelect: () => void;
  onDelete: () => Promise<void>;
}

function SwipeableBillRow({
  bill,
  isOpen,
  isDeleting,
  onOpenSwipe,
  onCloseSwipe,
  onSelect,
  onDelete,
}: SwipeableBillRowProps) {
  const badge = STATUS_STYLES[bill.status];
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const [armedAutoDelete, setArmedAutoDelete] = useState(false);
  const [exiting, setExiting] = useState(false);
  const dragOffsetRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const gestureRef = useRef<{
    mode: "touch" | "mouse";
    startX: number;
    startY: number;
    baseOffset: number;
    rowWidth: number;
    autoDeleteThreshold: number;
    locked: "horizontal" | "vertical" | null;
    armed: boolean;
  } | null>(null);

  const triggerAnimatedDelete = () => {
    setExiting(true);
    setDragOffset(null);
    setArmedAutoDelete(false);
    // Let the slide-out + collapse animation play smoothly alongside the API delete
    void onDelete().catch(() => {
      setExiting(false);
    });
  };

  const beginSwipe = (
    mode: "touch" | "mouse",
    clientX: number,
    clientY: number,
    el: HTMLDivElement,
  ) => {
    if (isDeleting || exiting) return;
    const rowWidth = el.offsetWidth || 360;
    const autoDeleteThreshold = Math.max(150, Math.round(rowWidth * 0.48));
    dragOffsetRef.current = null;
    gestureRef.current = {
      mode,
      startX: clientX,
      startY: clientY,
      baseOffset: isOpen ? -SWIPE_ACTION_WIDTH : 0,
      rowWidth,
      autoDeleteThreshold,
      locked: null,
      armed: false,
    };
  };

  const moveSwipe = (clientX: number, clientY: number, preventDefault?: () => void) => {
    const g = gestureRef.current;
    if (!g) return;

    const dx = clientX - g.startX;
    const dy = clientY - g.startY;

    if (!g.locked) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      // Forgiving horizontal lock for natural thumb arc on mobile
      if (Math.abs(dy) > Math.abs(dx) * 1.15) {
        g.locked = "vertical";
        return;
      }
      g.locked = "horizontal";
    }

    if (g.locked !== "horizontal") return;
    // Prevent iOS/Android WebView from cancelling the horizontal gesture
    preventDefault?.();

    const next = Math.max(-g.rowWidth, Math.min(0, g.baseOffset + dx));
    const nowArmed = -next >= g.autoDeleteThreshold;
    if (nowArmed !== g.armed) {
      g.armed = nowArmed;
      setArmedAutoDelete(nowArmed);
      triggerHaptic(nowArmed ? "medium" : "light");
    }
    dragOffsetRef.current = next;
    setDragOffset(next);
  };

  const endSwipe = (cancelled = false) => {
    const g = gestureRef.current;
    if (!g) return;
    const wasHorizontal = g.locked === "horizontal";
    const finalX = dragOffsetRef.current ?? g.baseOffset;
    const shouldAutoDelete = !cancelled && wasHorizontal && -finalX >= g.autoDeleteThreshold;
    gestureRef.current = null;
    dragOffsetRef.current = null;

    if (wasHorizontal) {
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 260);

      if (shouldAutoDelete) {
        triggerAnimatedDelete();
        return;
      }
      setDragOffset(null);
      setArmedAutoDelete(false);
      if (finalX <= -(SWIPE_ACTION_WIDTH / 2)) {
        if (!isOpen) triggerHaptic("light");
        onOpenSwipe();
      } else {
        onCloseSwipe();
      }
    } else {
      setDragOffset(null);
      setArmedAutoDelete(false);
    }
  };

  // Attach non-passive native touchmove listener so mobile WebViews never hijack horizontal swipe
  const moveSwipeRef = useRef(moveSwipe);
  moveSwipeRef.current = moveSwipe;

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;
    const onNativeTouchMove = (e: TouchEvent) => {
      if (!gestureRef.current || gestureRef.current.mode !== "touch") return;
      const t = e.touches[0];
      if (!t) return;
      moveSwipeRef.current(t.clientX, t.clientY, () => {
        if (e.cancelable) e.preventDefault();
      });
    };
    el.addEventListener("touchmove", onNativeTouchMove, { passive: false });
    return () => el.removeEventListener("touchmove", onNativeTouchMove);
  }, []);

  const translateX = exiting
    ? -460
    : dragOffset !== null
      ? dragOffset
      : isOpen
        ? -SWIPE_ACTION_WIDTH
        : 0;

  const isDragging = dragOffset !== null;
  const showDeleteTray = translateX < 0 || isOpen || exiting;
  const trayWidth = exiting ? "100%" : `${Math.max(SWIPE_ACTION_WIDTH, Math.ceil(-translateX))}px`;

  return (
    <div
      style={{
        maxHeight: exiting ? "0px" : "120px",
        opacity: exiting ? 0 : 1,
        transition: exiting
          ? "max-height 240ms cubic-bezier(0.22, 1, 0.36, 1) 80ms, opacity 200ms ease-out 60ms"
          : "none",
      }}
      className="relative overflow-hidden bg-card"
    >
      {/* Revealed Delete Action (right side only when swiping left) */}
      <div
        style={{
          width: trayWidth,
          transition: isDragging ? "none" : "width 220ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className={`absolute inset-y-0 right-0 bg-danger flex items-stretch justify-end ${
          showDeleteTray ? "opacity-100" : "opacity-0 pointer-events-none"
        }`}
      >
        <button
          type="button"
          disabled={isDeleting || exiting || !showDeleteTray}
          onClick={triggerAnimatedDelete}
          className="w-full min-w-[84px] px-3 bg-danger text-white flex flex-col items-center justify-center gap-0.5 text-[12px] font-semibold active:brightness-90 disabled:opacity-70"
          aria-label={`Delete ${bill.merchant_name || "receipt"}`}
        >
          <Trash2
            className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
              armedAutoDelete ? "scale-125" : "scale-100"
            }`}
          />
          <span className="whitespace-nowrap transition-opacity duration-150">
            {isDeleting || exiting ? "Deleting..." : armedAutoDelete ? "Release to delete" : "Delete"}
          </span>
        </button>
      </div>

      {/* Foreground Bill Row */}
      <div
        ref={rowRef}
        role="button"
        tabIndex={0}
        onTouchStart={(e) => {
          const t = e.touches[0];
          if (t) beginSwipe("touch", t.clientX, t.clientY, e.currentTarget);
        }}
        onTouchEnd={() => {
          if (gestureRef.current?.mode === "touch") endSwipe(false);
        }}
        onTouchCancel={() => {
          if (gestureRef.current?.mode === "touch") endSwipe(true);
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse" || e.button !== 0) return;
          beginSwipe("mouse", e.clientX, e.clientY, e.currentTarget);
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore
          }
        }}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse" || gestureRef.current?.mode !== "mouse") return;
          moveSwipe(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (e.pointerType !== "mouse" || gestureRef.current?.mode !== "mouse") return;
          endSwipe(false);
        }}
        onPointerCancel={(e) => {
          if (e.pointerType !== "mouse" || gestureRef.current?.mode !== "mouse") return;
          endSwipe(true);
        }}
        onClick={() => {
          if (suppressClickRef.current || isDragging || exiting) return;
          onSelect();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        style={{
          transform: `translate3d(${translateX}px, 0, 0)`,
          transition: isDragging
            ? "none"
            : exiting
              ? "transform 220ms cubic-bezier(0.22, 1, 0.36, 1)"
              : "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="relative z-10 w-full bg-card px-4 py-3 flex items-center justify-between gap-3 text-left select-none touch-pan-y active:brightness-95"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[15px] font-semibold text-tg-text truncate">
              {bill.merchant_name || "Untitled Receipt"}
            </span>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${badge.className}`}
            >
              {badge.label}
            </span>
          </div>
          <div className="flex items-center gap-2 text-[12px] text-tg-hint mt-0.5">
            <span>{formatShortDate(bill.created_at)}</span>
            <span>·</span>
            <span className="tabular-nums">{bill.claimed_percentage}% claimed</span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="text-[15px] font-semibold tabular-nums text-tg-text">
            {formatMinor(bill.grand_total_minor, bill.currency_code)}
          </span>
          <ChevronRight className="w-4 h-4 text-tg-hint" />
        </div>
      </div>
    </div>
  );
}
