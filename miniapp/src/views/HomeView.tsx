import { useRef, useState } from "react";
import {
  Camera,
  ChevronRight,
  QrCode,
  ReceiptText,
  Sparkles,
  Upload,
} from "lucide-react";
import { formatMinor, formatShortDate } from "../lib/format";
import { resolveMediaUrl } from "../lib/api";
import { triggerHaptic } from "../lib/telegram";
import type { BillSummary, UserPublic } from "../types/api";

interface HomeViewProps {
  user: UserPublic | null;
  bills: BillSummary[];
  loadingBills: boolean;
  uploadingQr: boolean;
  onScanFile: (file: File) => void;
  onUploadQr: (file: File) => void;
  onOpenBill: (bill: BillSummary) => void;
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
  uploadingQr,
  onScanFile,
  onUploadQr,
  onOpenBill,
}: HomeViewProps) {
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const qrInputRef = useRef<HTMLInputElement | null>(null);
  const [qrPreviewOpen, setQrPreviewOpen] = useState(false);

  const qrUrl = resolveMediaUrl(user?.payment_qr_url);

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
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-success-tint text-success-text text-[11px] font-semibold">
          <Sparkles className="w-3 h-3 text-success-accent" />
          AI Ready
        </span>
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
          <span className="text-[13px] text-tg-hint mt-0.5 mb-3.5">
            Extracts dishes, quantities, tax &amp; service automatically
          </span>

          <div className="w-full grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                cameraInputRef.current?.click();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-btn bg-primary text-primary-fg text-[14px] font-semibold transition-opacity duration-150 active:opacity-85"
            >
              <Camera className="w-4 h-4 shrink-0" />
              Take Photo
            </button>
            <button
              type="button"
              onClick={() => {
                triggerHaptic("light");
                uploadInputRef.current?.click();
              }}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-btn bg-card border border-divider text-tg-text text-[14px] font-semibold transition-opacity duration-150 active:opacity-85"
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
          <span className="text-[12px] text-tg-hint tabular-nums">
            {bills.length} {bills.length === 1 ? "bill" : "bills"}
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
            {bills.map((bill) => {
              const badge = STATUS_STYLES[bill.status];
              return (
                <button
                  key={bill.id}
                  type="button"
                  onClick={() => {
                    triggerHaptic("light");
                    onOpenBill(bill);
                  }}
                  className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition-colors duration-150 active:bg-neutral-tint"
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
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
