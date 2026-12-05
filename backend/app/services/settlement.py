from __future__ import annotations

import math
from dataclasses import dataclass, field
from decimal import Decimal
from fractions import Fraction


@dataclass(frozen=True, slots=True)
class ItemClaimInput:
    """A single participant's claim on a bill item."""

    user_telegram_id: int
    share_weight: Decimal | int = Decimal(1)


@dataclass(frozen=True, slots=True)
class BillItemInput:
    """Line item input for settlement calculation (all prices in integer minor units)."""

    id: int
    name: str
    quantity: int
    unit_price_minor: int
    total_price_minor: int
    claims: tuple[ItemClaimInput, ...] | list[ItemClaimInput] = field(default_factory=tuple)


@dataclass(frozen=True, slots=True)
class BillCalculationInput:
    """Complete bill input for deterministic settlement calculation."""

    items: tuple[BillItemInput, ...] | list[BillItemInput]
    tax_minor: int = 0
    service_charge_minor: int = 0
    discount_minor: int = 0
    grand_total_minor: int = 0
    proportional_tax: bool = True


@dataclass(frozen=True, slots=True)
class ParticipantSettlement:
    """Exact integer minor-unit breakdown for a single participant."""

    user_telegram_id: int
    subtotal_minor: int
    tax_minor: int
    service_charge_minor: int
    discount_minor: int
    total_minor: int
    rounding_adjustment_minor: int


@dataclass(frozen=True, slots=True)
class SettlementResult:
    """Full deterministic bill-split settlement result."""

    participants: tuple[ParticipantSettlement, ...]
    items_sum_minor: int
    computed_grand_total_minor: int
    grand_total_minor: int
    math_mismatch_minor: int
    claimed_subtotal_minor: int
    claimed_tax_minor: int
    claimed_service_charge_minor: int
    claimed_discount_minor: int
    claimed_total_minor: int
    unclaimed_items_minor: int
    unclaimed_total_minor: int
    unclaimed_item_ids: tuple[int, ...]
    partially_claimed_item_ids: tuple[int, ...]
    rounding_adjustment_minor: int

    @property
    def has_math_mismatch(self) -> bool:
        """True when sum(items) + tax + service - discount != grand_total."""
        return self.math_mismatch_minor != 0


def _to_fraction(value: Decimal | int) -> Fraction:
    """Convert Decimal or int to an exact Fraction without using floats."""
    if isinstance(value, int):
        return Fraction(value, 1)
    if isinstance(value, Decimal):
        return Fraction(value)
    raise TypeError(f"Unsupported numeric type for exact math: {type(value).__name__}")


def _round_half_up(value: Fraction) -> int:
    """Round an exact Fraction to the nearest integer (half away from zero)."""
    if value >= 0:
        return math.floor(value + Fraction(1, 2))
    return -math.floor(-value + Fraction(1, 2))


def _largest_remainder_allocate(
    exact_shares: dict[int, Fraction],
    target_total: int,
) -> dict[int, int]:
    """Allocate `target_total` integer minor units across participants via Largest Remainder Method.

    Guarantees:
    - `sum(result.values()) == target_total`
    - Deterministic tie-breaking by ascending `user_telegram_id`
    """
    if not exact_shares:
        return {}

    floors = {uid: math.floor(share) for uid, share in exact_shares.items()}
    remainders = {uid: share - floors[uid] for uid, share in exact_shares.items()}
    allocated = dict(floors)
    deficit = target_total - sum(allocated.values())

    if deficit > 0:
        ranked = sorted(exact_shares.keys(), key=lambda uid: (-remainders[uid], uid))
        n = len(ranked)
        for idx in range(deficit):
            allocated[ranked[idx % n]] += 1
    elif deficit < 0:
        ranked = sorted(exact_shares.keys(), key=lambda uid: (remainders[uid], -uid))
        n = len(ranked)
        for idx in range(-deficit):
            allocated[ranked[idx % n]] -= 1

    return allocated


def calculate_settlement(bill: BillCalculationInput) -> SettlementResult:
    """Calculate deterministic per-participant bill splits in integer minor units.

    Rules:
    - Shared items are split across claimants proportionally to `share_weight`.
    - For multi-quantity items (`quantity > 1`) where `sum(share_weight) < quantity`,
      only `sum(share_weight) / quantity` of the item is claimed; the remainder is tracked
      as unclaimed.
    - Tax, service charge, and discount are distributed proportionally to each participant's
      item subtotal when `proportional_tax=True`, or evenly across participants otherwise.
    - Largest Remainder Method guarantees that the sum of participant totals equals
      `claimed_total_minor` down to the exact minor unit.
    - `math_mismatch_minor` flags `grand_total_minor - (sum(items) + tax + service - discount)`.
    """
    items_sum_minor = sum(item.total_price_minor for item in bill.items)
    computed_grand_total_minor = (
        items_sum_minor + bill.tax_minor + bill.service_charge_minor - bill.discount_minor
    )
    math_mismatch_minor = bill.grand_total_minor - computed_grand_total_minor

    exact_subtotals: dict[int, Fraction] = {}
    unclaimed_item_ids: list[int] = []
    partially_claimed_item_ids: list[int] = []
    unclaimed_items_exact = Fraction(0)

    for item in bill.items:
        if item.quantity <= 0:
            raise ValueError(f"Bill item {item.id} must have positive quantity, got {item.quantity}")

        positive_claims = [
            (claim.user_telegram_id, _to_fraction(claim.share_weight))
            for claim in item.claims
            if _to_fraction(claim.share_weight) > 0
        ]

        if not positive_claims:
            unclaimed_item_ids.append(item.id)
            unclaimed_items_exact += Fraction(item.total_price_minor)
            continue

        total_weight = sum((weight for _, weight in positive_claims), Fraction(0))
        qty = Fraction(item.quantity)

        if item.quantity > 1 and total_weight < qty:
            # Partial multi-quantity claim (e.g. Alex claimed x1 of x2)
            partially_claimed_item_ids.append(item.id)
            denominator = qty
            claimed_item_exact = Fraction(item.total_price_minor) * (total_weight / qty)
            unclaimed_items_exact += Fraction(item.total_price_minor) - claimed_item_exact
        else:
            # Fully claimed item (either single-qty split N ways, or all quantities claimed)
            denominator = total_weight

        for uid, weight in positive_claims:
            share = Fraction(item.total_price_minor) * (weight / denominator)
            exact_subtotals[uid] = exact_subtotals.get(uid, Fraction(0)) + share

    if not exact_subtotals:
        return SettlementResult(
            participants=(),
            items_sum_minor=items_sum_minor,
            computed_grand_total_minor=computed_grand_total_minor,
            grand_total_minor=bill.grand_total_minor,
            math_mismatch_minor=math_mismatch_minor,
            claimed_subtotal_minor=0,
            claimed_tax_minor=0,
            claimed_service_charge_minor=0,
            claimed_discount_minor=0,
            claimed_total_minor=0,
            unclaimed_items_minor=items_sum_minor,
            unclaimed_total_minor=computed_grand_total_minor,
            unclaimed_item_ids=tuple(unclaimed_item_ids),
            partially_claimed_item_ids=tuple(partially_claimed_item_ids),
            rounding_adjustment_minor=0,
        )

    participant_ids = sorted(exact_subtotals.keys())
    claimed_subtotal_exact = sum(exact_subtotals.values(), Fraction(0))
    claimed_subtotal_minor = _round_half_up(claimed_subtotal_exact)
    unclaimed_items_minor = items_sum_minor - claimed_subtotal_minor

    if items_sum_minor > 0:
        claimed_ratio = claimed_subtotal_exact / Fraction(items_sum_minor)
    else:
        claimed_ratio = Fraction(1)

    claimed_tax_minor = _round_half_up(Fraction(bill.tax_minor) * claimed_ratio)
    claimed_service_charge_minor = _round_half_up(
        Fraction(bill.service_charge_minor) * claimed_ratio
    )
    claimed_discount_minor = _round_half_up(Fraction(bill.discount_minor) * claimed_ratio)
    claimed_total_minor = (
        claimed_subtotal_minor
        + claimed_tax_minor
        + claimed_service_charge_minor
        - claimed_discount_minor
    )
    unclaimed_total_minor = computed_grand_total_minor - claimed_total_minor

    num_participants = len(participant_ids)
    exact_tax: dict[int, Fraction] = {}
    exact_service: dict[int, Fraction] = {}
    exact_discount: dict[int, Fraction] = {}
    exact_total: dict[int, Fraction] = {}

    for uid in participant_ids:
        if bill.proportional_tax and claimed_subtotal_exact > 0:
            extra_weight = exact_subtotals[uid] / claimed_subtotal_exact
        else:
            extra_weight = Fraction(1, num_participants)

        exact_tax[uid] = Fraction(claimed_tax_minor) * extra_weight
        exact_service[uid] = Fraction(claimed_service_charge_minor) * extra_weight
        exact_discount[uid] = Fraction(claimed_discount_minor) * extra_weight
        exact_total[uid] = (
            exact_subtotals[uid] + exact_tax[uid] + exact_service[uid] - exact_discount[uid]
        )

    allocated_subtotals = _largest_remainder_allocate(exact_subtotals, claimed_subtotal_minor)
    allocated_tax = _largest_remainder_allocate(exact_tax, claimed_tax_minor)
    allocated_service = _largest_remainder_allocate(exact_service, claimed_service_charge_minor)
    allocated_discount = _largest_remainder_allocate(exact_discount, claimed_discount_minor)
    allocated_totals = _largest_remainder_allocate(exact_total, claimed_total_minor)

    participants: list[ParticipantSettlement] = []
    total_rounding_adjustment = 0

    for uid in participant_ids:
        nearest_total = _round_half_up(exact_total[uid])
        user_rounding_adj = allocated_totals[uid] - nearest_total
        total_rounding_adjustment += abs(user_rounding_adj)

        participants.append(
            ParticipantSettlement(
                user_telegram_id=uid,
                subtotal_minor=allocated_subtotals[uid],
                tax_minor=allocated_tax[uid],
                service_charge_minor=allocated_service[uid],
                discount_minor=allocated_discount[uid],
                total_minor=allocated_totals[uid],
                rounding_adjustment_minor=user_rounding_adj,
            )
        )

    return SettlementResult(
        participants=tuple(participants),
        items_sum_minor=items_sum_minor,
        computed_grand_total_minor=computed_grand_total_minor,
        grand_total_minor=bill.grand_total_minor,
        math_mismatch_minor=math_mismatch_minor,
        claimed_subtotal_minor=claimed_subtotal_minor,
        claimed_tax_minor=claimed_tax_minor,
        claimed_service_charge_minor=claimed_service_charge_minor,
        claimed_discount_minor=claimed_discount_minor,
        claimed_total_minor=claimed_total_minor,
        unclaimed_items_minor=unclaimed_items_minor,
        unclaimed_total_minor=unclaimed_total_minor,
        unclaimed_item_ids=tuple(unclaimed_item_ids),
        partially_claimed_item_ids=tuple(partially_claimed_item_ids),
        rounding_adjustment_minor=total_rounding_adjustment,
    )
