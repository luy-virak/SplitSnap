import { useMemo, useState } from "react";
import { Check, Minus, Plus, ReceiptText, Share2, Users } from "lucide-react";
import { AvatarChip } from "../components/AvatarChip";
import { ReceiptLightboxModal } from "../components/ReceiptLightboxModal";
import { StickyActionDock } from "../components/StickyActionDock";
import { formatMinor, getDisplayName } from "../lib/format";
import { triggerHaptic } from "../lib/telegram";
import type { BillDetail, BillItem, UserPublic } from "../types/api";

type FilterTab = "all" | "unclaimed" | "mine";

interface ClaimItemsViewProps {
  bill: BillDetail;
  currentUser: UserPublic | null;
  onClaimItem: (itemId: number, shareWeight?: number | null) => Promise<void>;
  onGoToBreakdown: () => void;
  onShareBill: () => void;
  onEditReceipt?: () => void;
}

export function ClaimItemsView({
  bill,
  currentUser,
  onClaimItem,
  onGoToBreakdown,
  onShareBill,
  onEditReceipt,
}: ClaimItemsViewProps) {
  const [filter, setFilter] = useState<FilterTab>("all");
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [busyItemId, setBusyItemId] = useState<number | null>(null);

  const myId = currentUser?.telegram_id ?? -1;
  const isHost = currentUser?.telegram_id === bill.host_telegram_id;

  const usersById = useMemo(() => {
    const map = new Map<number, UserPublic>();
    map.set(bill.host.telegram_id, bill.host);
    for (const p of bill.participants) map.set(p.user.telegram_id, p.user);
    for (const u of bill.active_users) map.set(u.telegram_id, u);
    if (currentUser) map.set(currentUser.telegram_id, currentUser);
    return map;
  }, [bill, currentUser]);

  const myParticipant = bill.participants.find((p) => p.user.telegram_id === myId);
  const myTotalMinor = myParticipant?.total_minor ?? 0;

  const unclaimedCount =
    bill.settlement.unclaimed_item_ids.length +
    bill.settlement.partially_claimed_item_ids.length;
  const totalForProgress = bill.settlement.computed_grand_total_minor || bill.grand_total_minor;
  const progressPct =
    totalForProgress > 0
      ? Math.min(100, Math.round((bill.settlement.claimed_total_minor * 100) / totalForProgress))
      : 0;

  const filteredItems = useMemo(() => {
    return bill.items.filter((item) => {
      const myClaim = item.claims.find((c) => c.user_telegram_id === myId);
      const totalWeight = item.claims.reduce((acc, c) => acc + Number(c.share_weight), 0);
      const isUnclaimed = item.claims.length === 0 || (item.quantity > 1 && totalWeight < item.quantity);

      if (filter === "unclaimed") return isUnclaimed;
      if (filter === "mine") return Boolean(myClaim);
      return true;
    });
  }, [bill.items, filter, myId]);

  const runClaim = async (itemId: number, shareWeight?: number | null) => {
    triggerHaptic("light");
    setBusyItemId(itemId);
    try {
      await onClaimItem(itemId, shareWeight);
    } finally {
      setBusyItemId(null);
    }
  };

  const presenceUsers =
    bill.active_users.length > 0
      ? bill.active_users
      : currentUser
        ? [currentUser]
        : [];

  return (
    <div className="px-4 pt-4 pb-36 space-y-3">
      {/* Live Progress & Presence Header Card */}
      <section className="bg-card rounded-card border border-divider p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-[19px] font-bold leading-6 tracking-[-0.3px] text-tg-text truncate">
              {bill.merchant_name || "Claim Your Items"}
            </h1>
            <p className="text-[13px] text-tg-hint mt-0.5 tabular-nums">
              {formatMinor(bill.settlement.claimed_total_minor, bill.currency_code)} of{" "}
              {formatMinor(totalForProgress, bill.currency_code)} claimed ·{" "}
              {unclaimedCount === 0
                ? "All items claimed"
                : `${unclaimedCount} ${unclaimedCount === 1 ? "item" : "items"} left`}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              aria-label="Share bill to group chat"
              onClick={() => {
                triggerHaptic("light");
                onShareBill();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-primary-tint text-primary-text text-[12px] font-semibold active:opacity-80"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
            {isHost && onEditReceipt && (
              <button
                type="button"
                onClick={() => {
                  triggerHaptic("light");
                  onEditReceipt();
                }}
                className="px-2.5 py-1.5 rounded-full bg-neutral-tint text-tg-text text-[12px] font-semibold"
              >
                Edit
              </button>
            )}
            <button
              type="button"
              aria-label="View original receipt photo"
              onClick={() => {
                triggerHaptic("light");
                setLightboxOpen(true);
              }}
              className="w-8 h-8 rounded-full bg-neutral-tint text-tg-text inline-flex items-center justify-center active:scale-95"
            >
              <ReceiptText className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Progress Bar */}
        <div className="h-1.5 w-full rounded-full bg-neutral-tint overflow-hidden">
          <div
            className="h-full bg-primary rounded-full transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Overlapping Active Avatars */}
        <div className="flex items-center justify-between pt-0.5">
          <div className="flex items-center gap-2">
            <div className="flex -space-x-2">
              {presenceUsers.slice(0, 4).map((u) => (
                <AvatarChip key={u.telegram_id} user={u} size="xs" showOnlineDot ring />
              ))}
            </div>
            <span className="text-[12px] font-medium text-tg-hint tabular-nums">
              {Math.max(bill.active_count, presenceUsers.length)} active
            </span>
          </div>
          <span className="text-[12px] text-tg-hint tabular-nums">
            {bill.participants.length} claiming
          </span>
        </div>
      </section>

      {/* Filter Pills */}
      <div className="flex items-center gap-2">
        {(
          [
            { id: "all", label: `All Items (${bill.items.length})` },
            { id: "unclaimed", label: `Unclaimed (${unclaimedCount})` },
            { id: "mine", label: "My Items" },
          ] as const
        ).map((tab) => {
          const active = filter === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                triggerHaptic("light");
                setFilter(tab.id);
              }}
              className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold transition-colors duration-150 ${
                active
                  ? "bg-primary text-primary-fg"
                  : "bg-card text-tg-hint border border-divider"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Interactive Dish Cards */}
      <div className="space-y-2.5">
        {filteredItems.length === 0 ? (
          <div className="bg-card rounded-card border border-divider px-4 py-8 text-center">
            <p className="text-[14px] font-medium text-tg-text">Nothing here</p>
            <p className="text-[12px] text-tg-hint mt-0.5">
              {filter === "unclaimed"
                ? "Every item on this receipt has been claimed!"
                : "Tap any dish in All Items to claim your share."}
            </p>
          </div>
        ) : (
          filteredItems.map((item) => (
            <DishCard
              key={item.id}
              item={item}
              currencyCode={bill.currency_code}
              myId={myId}
              usersById={usersById}
              busy={busyItemId === item.id}
              onClaim={runClaim}
            />
          ))
        )}
      </div>

      {/* Live Bottom Checkout Dock */}
      <StickyActionDock
        label={myTotalMinor > 0 ? "Lock In My Share" : "View Final Breakdown"}
        onClick={onGoToBreakdown}
        summary={
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[12px] text-tg-hint">
                Your Share · Incl. {bill.proportional_tax ? "proportional" : "even"} tax &amp; service
              </p>
              <p className="text-[18px] font-bold tabular-nums text-tg-text">
                {formatMinor(myTotalMinor, bill.currency_code)}
              </p>
            </div>
            <button
              type="button"
              onClick={onGoToBreakdown}
              className="text-[13px] font-semibold text-primary"
            >
              Breakdown →
            </button>
          </div>
        }
      />

      <ReceiptLightboxModal
        open={lightboxOpen}
        imageUrl={bill.receipt_image_url}
        merchantName={bill.merchant_name}
        onClose={() => setLightboxOpen(false)}
      />
    </div>
  );
}

interface DishCardProps {
  item: BillItem;
  currencyCode: string;
  myId: number;
  usersById: Map<number, UserPublic>;
  busy: boolean;
  onClaim: (itemId: number, shareWeight?: number | null) => Promise<void>;
}

function DishCard({
  item,
  currencyCode,
  myId,
  usersById,
  busy,
  onClaim,
}: DishCardProps) {
  const myClaim = item.claims.find((c) => c.user_telegram_id === myId);
  const myWeight = myClaim ? Number(myClaim.share_weight) : 0;
  const totalWeight = item.claims.reduce((acc, c) => acc + Number(c.share_weight), 0);
  const isMultiQty = item.quantity > 1;
  const remainingQty = Math.max(0, item.quantity - totalWeight);
  const isSelected = Boolean(myClaim);
  const isSharedSingle = !isMultiQty && item.claims.length > 1;

  return (
    <article
      className={`rounded-card border transition-colors duration-150 overflow-hidden ${
        isSelected
          ? "bg-selected-tint border-primary/50"
          : "bg-card border-divider"
      } ${busy ? "opacity-75" : ""}`}
    >
      {/* Main Tappable Row */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (busy) return;
          if (isMultiQty) {
            void onClaim(item.id, myWeight > 0 ? 0 : 1);
          } else {
            void onClaim(item.id, null);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (!busy) void onClaim(item.id, isMultiQty ? (myWeight > 0 ? 0 : 1) : null);
          }
        }}
        className="px-4 py-3.5 flex items-start justify-between gap-3 cursor-pointer"
      >
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <span
            className={`mt-0.5 w-5 h-5 rounded-full border inline-flex items-center justify-center shrink-0 transition-colors ${
              isSelected
                ? "bg-primary border-primary text-primary-fg"
                : "border-divider bg-card"
            }`}
          >
            {isSelected && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[15px] font-semibold text-tg-text">{item.name}</span>
              {isMultiQty && (
                <span className="px-2 py-0.5 rounded-full bg-neutral-tint text-tg-hint text-[11px] font-semibold tabular-nums">
                  x{item.quantity}
                </span>
              )}
            </div>

            {isMultiQty ? (
              <p className="text-[12px] text-tg-hint mt-0.5 tabular-nums">
                {formatMinor(item.unit_price_minor, currencyCode)} each ·{" "}
                {remainingQty > 0 ? `${remainingQty} unclaimed` : "All claimed"}
              </p>
            ) : isSharedSingle ? (
              <p className="text-[12px] text-primary-text font-medium mt-0.5 tabular-nums">
                Split {item.claims.length} ways ·{" "}
                {formatMinor(Math.round(item.total_price_minor / item.claims.length), currencyCode)}{" "}
                each
              </p>
            ) : item.claims.length === 0 ? (
              <p className="text-[12px] text-tg-hint mt-0.5">Tap to claim</p>
            ) : null}
          </div>
        </div>

        <span className="text-[15px] font-semibold tabular-nums text-tg-text shrink-0">
          {formatMinor(item.total_price_minor, currencyCode)}
        </span>
      </div>

      {/* Footer: Claimants + Split / Multi-Qty Stepper */}
      <div className="px-4 pb-3 pt-0 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {item.claims.map((claim) => {
            const u = usersById.get(claim.user_telegram_id) ?? {
              telegram_id: claim.user_telegram_id,
              username: null,
              first_name: `User ${claim.user_telegram_id}`,
              avatar_url: null,
              payment_qr_url: null,
            };
            const label =
              claim.user_telegram_id === myId ? "You" : getDisplayName(u);
            const qtySuffix = isMultiQty ? ` x${Number(claim.share_weight)}` : "";
            return (
              <span
                key={claim.id}
                className="inline-flex items-center gap-1 pr-2 pl-0.5 py-0.5 rounded-full bg-card border border-divider text-[11px] font-medium text-tg-text"
              >
                <AvatarChip user={u} size="xs" />
                <span>
                  {label}
                  {qtySuffix}
                </span>
              </span>
            );
          })}
        </div>

        {isMultiQty ? (
          <div className="inline-flex items-center gap-1.5 bg-card rounded-full border border-divider px-1 py-0.5">
            <button
              type="button"
              disabled={busy || myWeight <= 0}
              aria-label={`Decrease claim for ${item.name}`}
              onClick={() => void onClaim(item.id, Math.max(0, myWeight - 1))}
              className="w-6 h-6 rounded-full bg-neutral-tint inline-flex items-center justify-center text-tg-text disabled:opacity-35"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="text-[12px] font-semibold tabular-nums px-1 text-tg-text">
              {myWeight > 0 ? `You x${myWeight}` : "0"}
            </span>
            <button
              type="button"
              disabled={busy || myWeight >= item.quantity}
              aria-label={`Increase claim for ${item.name}`}
              onClick={() => void onClaim(item.id, Math.min(item.quantity, myWeight + 1))}
              className="w-6 h-6 rounded-full bg-primary text-primary-fg inline-flex items-center justify-center disabled:opacity-35"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void onClaim(item.id, null)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-semibold transition-colors ${
              isSelected
                ? "bg-primary text-primary-fg"
                : "bg-primary-tint text-primary-text"
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>{isSelected ? "Leave Split" : item.claims.length > 0 ? "Split" : "Claim"}</span>
          </button>
        )}
      </div>
    </article>
  );
}
