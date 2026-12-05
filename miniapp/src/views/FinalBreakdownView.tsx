import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  LogOut,
  QrCode,
  Scale,
} from "lucide-react";
import { AvatarChip } from "../components/AvatarChip";
import { StickyActionDock } from "../components/StickyActionDock";
import { resolveMediaUrl } from "../lib/api";
import { formatMinor, getDisplayName } from "../lib/format";
import { triggerHaptic, triggerNotificationHaptic } from "../lib/telegram";
import type { BillDetail, ParticipantSettlement, UserPublic } from "../types/api";

interface FinalBreakdownViewProps {
  bill: BillDetail;
  currentUser: UserPublic | null;
  postingSummary: boolean;
  onMarkPaid: (userTelegramId: number, isPaid: boolean) => Promise<void>;
  onPostSummary: () => Promise<void>;
  onCompleteAndExit: () => Promise<void>;
  onToast: (text: string, tone?: "default" | "success" | "error") => void;
}

export function FinalBreakdownView({
  bill,
  currentUser,
  postingSummary,
  onMarkPaid,
  onPostSummary,
  onCompleteAndExit,
  onToast,
}: FinalBreakdownViewProps) {
  const [expandedUserId, setExpandedUserId] = useState<number | null>(
    currentUser?.telegram_id ?? bill.participants[0]?.user.telegram_id ?? null,
  );
  const [busyUserId, setBusyUserId] = useState<number | null>(null);

  const myId = currentUser?.telegram_id ?? -1;
  const isHost = myId === bill.host_telegram_id;
  const myParticipant = bill.participants.find((p) => p.user.telegram_id === myId);
  const copyAmountMinor = myParticipant?.total_minor ?? bill.grand_total_minor;

  const paidCount = bill.participants.filter((p) => p.is_paid).length;
  const allPaid = bill.participants.length > 0 && paidCount === bill.participants.length;
  const hostQrUrl = resolveMediaUrl(bill.host.payment_qr_url);

  const handleCopyAmount = async () => {
    const text = formatMinor(copyAmountMinor, bill.currency_code);
    try {
      await navigator.clipboard.writeText(text);
      triggerNotificationHaptic("success");
      onToast(`Copied ${text} to clipboard`, "success");
    } catch {
      onToast(`Amount: ${text}`, "default");
    }
  };

  const handleSaveQr = () => {
    if (!hostQrUrl) {
      onToast("Host hasn't uploaded a payment QR yet", "error");
      return;
    }
    triggerHaptic("light");
    const link = document.createElement("a");
    link.href = hostQrUrl;
    link.download = `jekluy-qr-${bill.id}.png`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onToast("Downloading host payment QR", "success");
  };

  const getUserItemLines = (uid: number) => {
    const lines: Array<{ name: string; shareMinor: number; detail: string }> = [];
    for (const item of bill.items) {
      const claim = item.claims.find((c) => c.user_telegram_id === uid);
      if (!claim) continue;
      const weight = Number(claim.share_weight);
      const totalWeight = item.claims.reduce((s, c) => s + Number(c.share_weight), 0);
      const denom = item.quantity > 1 && totalWeight < item.quantity ? item.quantity : totalWeight;
      const shareMinor = Math.round((item.total_price_minor * weight) / denom);
      const detail =
        item.quantity > 1
          ? `x${weight} of x${item.quantity}`
          : item.claims.length > 1
            ? `1/${item.claims.length} split`
            : "x1";
      lines.push({ name: item.name, shareMinor, detail });
    }
    return lines;
  };

  return (
    <div className="px-4 pt-4 pb-28 space-y-3">
      {/* Hero Status Banner */}
      <section className="bg-card rounded-card border border-divider p-4 text-center space-y-1.5">
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-success-tint text-success-text text-[12px] font-semibold">
          {allPaid ? (
            <>
              <CheckCircle2 className="w-3.5 h-3.5 text-success-accent" />
              <span>All Settled!</span>
            </>
          ) : (
            <>
              <Clock className="w-3.5 h-3.5 text-success-accent" />
              <span>
                {paidCount} of {bill.participants.length} Paid
              </span>
            </>
          )}
        </div>

        <h1 className="text-[24px] font-bold tabular-nums text-tg-text pt-1">
          {formatMinor(bill.grand_total_minor, bill.currency_code)}
        </h1>
        <p className="text-[13px] text-tg-hint">
          {bill.merchant_name || "Final Breakdown"} ·{" "}
          {bill.proportional_tax ? "Proportional tax & service" : "Even tax & service"}
        </p>

        {bill.settlement.unclaimed_total_minor > 0 && (
          <p className="text-[12px] font-medium text-amber-text bg-amber-tint rounded-full inline-block px-3 py-1 mt-1 tabular-nums">
            {formatMinor(bill.settlement.unclaimed_total_minor, bill.currency_code)} unclaimed
          </p>
        )}
      </section>

      {/* Host Payment QR Card */}
      <section className="bg-card rounded-card border border-divider p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <AvatarChip user={bill.host} size="sm" />
            <div className="min-w-0">
              <p className="text-[14px] font-semibold text-tg-text truncate">
                Pay {getDisplayName(bill.host)}
              </p>
              <p className="text-[12px] text-tg-hint">Bill Host · Scan QR or copy exact total</p>
            </div>
          </div>
        </div>

        {hostQrUrl ? (
          <div className="flex justify-center py-2 bg-canvas rounded-chip border border-divider">
            <img
              src={hostQrUrl}
              alt="Host Payment QR"
              className="w-44 h-44 object-contain rounded-chip bg-white p-2"
            />
          </div>
        ) : (
          <div className="py-5 px-4 rounded-chip bg-canvas border border-dashed border-divider text-center">
            <QrCode className="w-7 h-7 text-tg-hint mx-auto mb-1.5" />
            <p className="text-[13px] font-medium text-tg-text">No Payment QR Uploaded</p>
            <p className="text-[12px] text-tg-hint mt-0.5">
              Host can upload their bank / KHQR code from the Home screen.
            </p>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={handleSaveQr}
            className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-btn bg-neutral-tint text-tg-text text-[13px] font-semibold active:opacity-80"
          >
            <Download className="w-4 h-4" />
            <span>Save QR</span>
          </button>
          <button
            type="button"
            onClick={() => void handleCopyAmount()}
            className="inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-btn bg-primary-tint text-primary-text text-[13px] font-semibold tabular-nums active:opacity-80"
          >
            <Copy className="w-4 h-4" />
            <span>Copy {formatMinor(copyAmountMinor, bill.currency_code)}</span>
          </button>
        </div>
      </section>

      {/* Per-Person Breakdown Accordion Card */}
      <section className="bg-card rounded-card border border-divider overflow-hidden">
        <div className="px-4 py-3 border-b border-divider flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-tg-text">Per-Person Breakdown</h2>
          <span className="text-[12px] text-tg-hint">Tap row for math</span>
        </div>

        <div className="divide-y divide-divider">
          {bill.participants.map((part: ParticipantSettlement) => {
            const uid = part.user.telegram_id;
            const expanded = expandedUserId === uid;
            const canTogglePaid = isHost || uid === myId;
            const itemLines = expanded ? getUserItemLines(uid) : [];

            return (
              <div key={uid}>
                <div className="px-4 py-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      triggerHaptic("light");
                      setExpandedUserId(expanded ? null : uid);
                    }}
                    className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                  >
                    <AvatarChip user={part.user} size="sm" />
                    <div className="min-w-0">
                      <p className="text-[15px] font-semibold text-tg-text truncate">
                        {getDisplayName(part.user)}
                        {uid === myId ? " (You)" : ""}
                      </p>
                      <p className="text-[12px] text-tg-hint tabular-nums">
                        {formatMinor(part.total_minor, bill.currency_code)}
                      </p>
                    </div>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={!canTogglePaid || busyUserId === uid}
                      onClick={async () => {
                        triggerHaptic("medium");
                        setBusyUserId(uid);
                        try {
                          await onMarkPaid(uid, !part.is_paid);
                        } finally {
                          setBusyUserId(null);
                        }
                      }}
                      className={`px-3 py-1.5 rounded-full text-[12px] font-semibold transition-colors disabled:opacity-50 ${
                        part.is_paid
                          ? "bg-success-tint text-success-text"
                          : "bg-neutral-tint text-tg-text"
                      }`}
                    >
                      {part.is_paid ? "✓ Paid" : "Mark Paid"}
                    </button>

                    <button
                      type="button"
                      aria-label="Toggle breakdown details"
                      onClick={() => setExpandedUserId(expanded ? null : uid)}
                      className="w-7 h-7 rounded-full inline-flex items-center justify-center text-tg-hint"
                    >
                      {expanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                {expanded && (
                  <div className="px-4 pb-3.5 pt-1 bg-canvas/60 border-t border-divider/60 space-y-1.5 text-[13px]">
                    {itemLines.map((line, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span className="text-tg-text truncate">
                          {line.name}{" "}
                          <span className="text-tg-hint text-[12px]">({line.detail})</span>
                        </span>
                        <span className="tabular-nums text-tg-text shrink-0">
                          {formatMinor(line.shareMinor, bill.currency_code)}
                        </span>
                      </div>
                    ))}

                    <div className="pt-1.5 mt-1.5 border-t border-divider space-y-1 text-[12px] text-tg-hint">
                      <div className="flex justify-between">
                        <span>Items subtotal</span>
                        <span className="tabular-nums">
                          {formatMinor(part.subtotal_minor, bill.currency_code)}
                        </span>
                      </div>
                      {part.service_charge_minor > 0 && (
                        <div className="flex justify-between">
                          <span>Service charge</span>
                          <span className="tabular-nums">
                            +{formatMinor(part.service_charge_minor, bill.currency_code)}
                          </span>
                        </div>
                      )}
                      {part.tax_minor > 0 && (
                        <div className="flex justify-between">
                          <span>Tax / VAT</span>
                          <span className="tabular-nums">
                            +{formatMinor(part.tax_minor, bill.currency_code)}
                          </span>
                        </div>
                      )}
                      {part.discount_minor > 0 && (
                        <div className="flex justify-between text-success-text">
                          <span>Discount</span>
                          <span className="tabular-nums">
                            -{formatMinor(part.discount_minor, bill.currency_code)}
                          </span>
                        </div>
                      )}
                      {part.rounding_adjustment_minor !== 0 && (
                        <div className="flex justify-between text-tg-hint">
                          <span>Rounding balance</span>
                          <span className="tabular-nums">
                            {part.rounding_adjustment_minor > 0 ? "+" : ""}
                            {formatMinor(part.rounding_adjustment_minor, bill.currency_code)}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Automatic Rounding Note */}
      {bill.settlement.rounding_adjustment_minor > 0 && (
        <div className="rounded-card bg-neutral-tint px-3.5 py-2.5 flex items-center gap-2 text-[12px] text-tg-hint">
          <Scale className="w-4 h-4 shrink-0" />
          <span>
            <strong className="tabular-nums text-tg-text">
              {formatMinor(bill.settlement.rounding_adjustment_minor, bill.currency_code)}
            </strong>{" "}
            automatically balanced via Largest Remainder Method so shares sum to the exact total.
          </span>
        </div>
      )}

      {/* Finish & Exit Mini App Card */}
      <section className="bg-card rounded-card border border-divider p-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-tg-text">
            {allPaid ? "Everyone has paid!" : "Finished with this bill?"}
          </p>
          <p className="text-[12px] text-tg-hint">
            {allPaid && isHost && bill.status !== "settled"
              ? "Mark bill settled and return to Telegram chat"
              : "Close JekLuy and return to your Telegram chat"}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            triggerNotificationHaptic("success");
            void onCompleteAndExit();
          }}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-btn text-[13px] font-semibold shrink-0 active:opacity-85 ${
            allPaid
              ? "bg-success-tint text-success-text"
              : "bg-neutral-tint text-tg-text"
          }`}
        >
          <LogOut className="w-4 h-4" />
          <span>{allPaid ? "Done & Exit" : "Close"}</span>
        </button>
      </section>

      <StickyActionDock
        label={
          allPaid && bill.status === "settled"
            ? "All Settled · Close JekLuy"
            : "Post Breakdown to Group Chat"
        }
        loading={postingSummary}
        onClick={() =>
          allPaid && bill.status === "settled"
            ? void onCompleteAndExit()
            : void onPostSummary()
        }
      />
    </div>
  );
}
