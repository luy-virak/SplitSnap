/**
 * Deterministic Bill-Split Math Engine (Exact BigInt Rational Arithmetic — ZERO Floats).
 * Mirrors `/backend/app/services/settlement.py` 1:1.
 */

export interface ItemClaimInput {
  user_telegram_id: number;
  share_weight: string | number;
}

export interface BillItemInput {
  id: number;
  name: string;
  quantity: number;
  unit_price_minor: number;
  total_price_minor: number;
  claims: ItemClaimInput[];
}

export interface BillCalculationInput {
  items: BillItemInput[];
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  grand_total_minor: number;
  proportional_tax: boolean;
}

export interface ParticipantSettlement {
  user_telegram_id: number;
  subtotal_minor: number;
  tax_minor: number;
  service_charge_minor: number;
  discount_minor: number;
  total_minor: number;
  rounding_adjustment_minor: number;
}

export interface SettlementResult {
  participants: ParticipantSettlement[];
  items_sum_minor: number;
  computed_grand_total_minor: number;
  grand_total_minor: number;
  math_mismatch_minor: number;
  has_math_mismatch: boolean;
  claimed_subtotal_minor: number;
  claimed_tax_minor: number;
  claimed_service_charge_minor: number;
  claimed_discount_minor: number;
  claimed_total_minor: number;
  unclaimed_items_minor: number;
  unclaimed_total_minor: number;
  unclaimed_item_ids: number[];
  partially_claimed_item_ids: number[];
  rounding_adjustment_minor: number;
}

interface Frac {
  n: bigint;
  d: bigint;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function frac(n: bigint, d: bigint = 1n): Frac {
  if (d === 0n) throw new Error("Division by zero in exact math");
  if (n === 0n) return { n: 0n, d: 1n };
  const sign = d < 0n ? -1n : 1n;
  const g = gcd(n, d);
  return { n: (sign * n) / g, d: (sign * d) / g };
}

const SHARE_WEIGHT_RE = /^\d{1,4}(\.\d{1,4})?$/;

export function isValidShareWeight(weight: string | number): boolean {
  if (typeof weight === "number" && !Number.isFinite(weight)) return false;
  const s = String(weight).trim();
  if (!SHARE_WEIGHT_RE.test(s)) return false;
  const n = Number(s);
  return Number.isFinite(n) && n > 0;
}

function parseWeightToFrac(weight: string | number): Frac {
  const s = String(weight).trim();
  if (!SHARE_WEIGHT_RE.test(s)) return frac(0n);
  const [intPart, decPart = ""] = s.split(".");
  const scale = 10n ** BigInt(decPart.length);
  const combined = BigInt(intPart + decPart);
  return frac(combined, scale);
}

const ZERO: Frac = { n: 0n, d: 1n };
const ONE: Frac = { n: 1n, d: 1n };

const add = (a: Frac, b: Frac): Frac => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Frac, b: Frac): Frac => frac(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a: Frac, b: Frac): Frac => frac(a.n * b.n, a.d * b.d);
const div = (a: Frac, b: Frac): Frac => frac(a.n * b.d, a.d * b.n);
const cmp = (a: Frac, b: Frac): number => {
  const lhs = a.n * b.d;
  const rhs = b.n * a.d;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
};

function floorFrac(a: Frac): bigint {
  const q = a.n / a.d;
  const r = a.n % a.d;
  return r < 0n ? q - 1n : q;
}

function roundHalfUp(a: Frac): number {
  const half = { n: 1n, d: 2n };
  if (a.n >= 0n) {
    return Number(floorFrac(add(a, half)));
  }
  return -Number(floorFrac(add({ n: -a.n, d: a.d }, half)));
}

function largestRemainderAllocate(
  exactShares: Map<number, Frac>,
  targetTotal: number,
): Map<number, number> {
  const result = new Map<number, number>();
  if (exactShares.size === 0) return result;

  const floors = new Map<number, number>();
  const remainders = new Map<number, Frac>();
  let sumFloors = 0;

  for (const [uid, share] of exactShares.entries()) {
    const fl = Number(floorFrac(share));
    floors.set(uid, fl);
    remainders.set(uid, sub(share, frac(BigInt(fl))));
    sumFloors += fl;
    result.set(uid, fl);
  }

  const deficit = targetTotal - sumFloors;
  const uids = Array.from(exactShares.keys());

  if (deficit > 0) {
    uids.sort((a, b) => {
      const remDiff = cmp(remainders.get(b)!, remainders.get(a)!);
      return remDiff !== 0 ? remDiff : a - b;
    });
    for (let i = 0; i < deficit; i++) {
      const uid = uids[i % uids.length];
      result.set(uid, (result.get(uid) ?? 0) + 1);
    }
  } else if (deficit < 0) {
    uids.sort((a, b) => {
      const remDiff = cmp(remainders.get(a)!, remainders.get(b)!);
      return remDiff !== 0 ? remDiff : b - a;
    });
    for (let i = 0; i < -deficit; i++) {
      const uid = uids[i % uids.length];
      result.set(uid, (result.get(uid) ?? 0) - 1);
    }
  }

  return result;
}

export function calculateSettlement(bill: BillCalculationInput): SettlementResult {
  const itemsSumMinor = bill.items.reduce((acc, i) => acc + i.total_price_minor, 0);
  const computedGrandTotalMinor =
    itemsSumMinor + bill.tax_minor + bill.service_charge_minor - bill.discount_minor;
  const mathMismatchMinor = bill.grand_total_minor - computedGrandTotalMinor;

  const exactSubtotals = new Map<number, Frac>();
  const unclaimedItemIds: number[] = [];
  const partiallyClaimedItemIds: number[] = [];

  for (const item of bill.items) {
    if (item.quantity <= 0) {
      throw new Error(`Bill item ${item.id} must have positive quantity`);
    }

    const positiveClaims: Array<{ uid: number; weight: Frac }> = [];
    for (const c of item.claims) {
      const w = parseWeightToFrac(c.share_weight);
      if (w.n > 0n) positiveClaims.push({ uid: c.user_telegram_id, weight: w });
    }

    if (positiveClaims.length === 0) {
      unclaimedItemIds.push(item.id);
      continue;
    }

    let totalWeight = ZERO;
    for (const c of positiveClaims) totalWeight = add(totalWeight, c.weight);
    const qty = frac(BigInt(item.quantity));

    let denom = totalWeight;
    if (item.quantity > 1 && cmp(totalWeight, qty) < 0) {
      partiallyClaimedItemIds.push(item.id);
      denom = qty;
    }

    const itemPrice = frac(BigInt(item.total_price_minor));
    for (const { uid, weight } of positiveClaims) {
      const share = mul(itemPrice, div(weight, denom));
      exactSubtotals.set(uid, add(exactSubtotals.get(uid) ?? ZERO, share));
    }
  }

  if (exactSubtotals.size === 0) {
    return {
      participants: [],
      items_sum_minor: itemsSumMinor,
      computed_grand_total_minor: computedGrandTotalMinor,
      grand_total_minor: bill.grand_total_minor,
      math_mismatch_minor: mathMismatchMinor,
      has_math_mismatch: mathMismatchMinor !== 0,
      claimed_subtotal_minor: 0,
      claimed_tax_minor: 0,
      claimed_service_charge_minor: 0,
      claimed_discount_minor: 0,
      claimed_total_minor: 0,
      unclaimed_items_minor: itemsSumMinor,
      unclaimed_total_minor: computedGrandTotalMinor,
      unclaimed_item_ids: unclaimedItemIds,
      partially_claimed_item_ids: partiallyClaimedItemIds,
      rounding_adjustment_minor: 0,
    };
  }

  const participantIds = Array.from(exactSubtotals.keys()).sort((a, b) => a - b);
  let claimedSubtotalExact = ZERO;
  for (const val of exactSubtotals.values()) claimedSubtotalExact = add(claimedSubtotalExact, val);

  const claimedSubtotalMinor = roundHalfUp(claimedSubtotalExact);
  const unclaimedItemsMinor = itemsSumMinor - claimedSubtotalMinor;

  const claimedRatio =
    itemsSumMinor > 0 ? div(claimedSubtotalExact, frac(BigInt(itemsSumMinor))) : ONE;

  const claimedTaxMinor = roundHalfUp(mul(frac(BigInt(bill.tax_minor)), claimedRatio));
  const claimedServiceMinor = roundHalfUp(
    mul(frac(BigInt(bill.service_charge_minor)), claimedRatio),
  );
  const claimedDiscountMinor = roundHalfUp(
    mul(frac(BigInt(bill.discount_minor)), claimedRatio),
  );
  const claimedTotalMinor =
    claimedSubtotalMinor + claimedTaxMinor + claimedServiceMinor - claimedDiscountMinor;
  const unclaimedTotalMinor = computedGrandTotalMinor - claimedTotalMinor;

  const exactTax = new Map<number, Frac>();
  const exactService = new Map<number, Frac>();
  const exactDiscount = new Map<number, Frac>();
  const exactTotal = new Map<number, Frac>();

  for (const uid of participantIds) {
    const subU = exactSubtotals.get(uid)!;
    const extraWeight =
      bill.proportional_tax && claimedSubtotalExact.n > 0n
        ? div(subU, claimedSubtotalExact)
        : frac(1n, BigInt(participantIds.length));

    const tU = mul(frac(BigInt(claimedTaxMinor)), extraWeight);
    const sU = mul(frac(BigInt(claimedServiceMinor)), extraWeight);
    const dU = mul(frac(BigInt(claimedDiscountMinor)), extraWeight);

    exactTax.set(uid, tU);
    exactService.set(uid, sU);
    exactDiscount.set(uid, dU);
    exactTotal.set(uid, sub(add(add(subU, tU), sU), dU));
  }

  const allocSub = largestRemainderAllocate(exactSubtotals, claimedSubtotalMinor);
  const allocTax = largestRemainderAllocate(exactTax, claimedTaxMinor);
  const allocService = largestRemainderAllocate(exactService, claimedServiceMinor);
  const allocDiscount = largestRemainderAllocate(exactDiscount, claimedDiscountMinor);
  const allocTotal = largestRemainderAllocate(exactTotal, claimedTotalMinor);

  const participants: ParticipantSettlement[] = [];
  let totalRoundingAdj = 0;

  for (const uid of participantIds) {
    const total = allocTotal.get(uid) ?? 0;
    const nearest = roundHalfUp(exactTotal.get(uid)!);
    const adj = total - nearest;
    totalRoundingAdj += Math.abs(adj);

    participants.push({
      user_telegram_id: uid,
      subtotal_minor: allocSub.get(uid) ?? 0,
      tax_minor: allocTax.get(uid) ?? 0,
      service_charge_minor: allocService.get(uid) ?? 0,
      discount_minor: allocDiscount.get(uid) ?? 0,
      total_minor: total,
      rounding_adjustment_minor: adj,
    });
  }

  return {
    participants,
    items_sum_minor: itemsSumMinor,
    computed_grand_total_minor: computedGrandTotalMinor,
    grand_total_minor: bill.grand_total_minor,
    math_mismatch_minor: mathMismatchMinor,
    has_math_mismatch: mathMismatchMinor !== 0,
    claimed_subtotal_minor: claimedSubtotalMinor,
    claimed_tax_minor: claimedTaxMinor,
    claimed_service_charge_minor: claimedServiceMinor,
    claimed_discount_minor: claimedDiscountMinor,
    claimed_total_minor: claimedTotalMinor,
    unclaimed_items_minor: unclaimedItemsMinor,
    unclaimed_total_minor: unclaimedTotalMinor,
    unclaimed_item_ids: unclaimedItemIds,
    partially_claimed_item_ids: partiallyClaimedItemIds,
    rounding_adjustment_minor: totalRoundingAdj,
  };
}
