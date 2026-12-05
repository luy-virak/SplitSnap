from __future__ import annotations

from decimal import Decimal

from app.services.settlement import (
    BillCalculationInput,
    BillItemInput,
    ItemClaimInput,
    calculate_settlement,
)


def test_three_way_ten_dollar_split_largest_remainder() -> None:
    """$10.00 (1000 cents) split 3 ways -> 334, 333, 333 with $0.01 rounding adjustment."""
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Shared Nachos",
                quantity=1,
                unit_price_minor=1000,
                total_price_minor=1000,
                claims=[
                    ItemClaimInput(user_telegram_id=101, share_weight=Decimal(1)),
                    ItemClaimInput(user_telegram_id=102, share_weight=Decimal(1)),
                    ItemClaimInput(user_telegram_id=103, share_weight=Decimal(1)),
                ],
            )
        ],
        grand_total_minor=1000,
    )

    result = calculate_settlement(bill)

    assert not result.has_math_mismatch
    assert result.math_mismatch_minor == 0
    assert result.claimed_total_minor == 1000
    assert result.unclaimed_items_minor == 0
    assert result.unclaimed_total_minor == 0
    assert result.rounding_adjustment_minor == 1

    totals_by_user = {p.user_telegram_id: p.total_minor for p in result.participants}
    assert totals_by_user == {101: 334, 102: 333, 103: 333}
    assert sum(totals_by_user.values()) == result.claimed_total_minor

    adjustments = {p.user_telegram_id: p.rounding_adjustment_minor for p in result.participants}
    assert adjustments == {101: 1, 102: 0, 103: 0}


def test_multi_quantity_partial_and_full_claims() -> None:
    """2x Craft Beer ($20.00): partial claim (Alex x1 of x2) leaves $10.00 unclaimed;
    full claim (You x1 / Alex x1) allocates $10.00 each with $0 unclaimed.
    """
    # Partial claim: only user 201 claims 1 of 2 beers
    partial_bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=10,
                name="Craft Beer",
                quantity=2,
                unit_price_minor=1000,
                total_price_minor=2000,
                claims=[ItemClaimInput(user_telegram_id=201, share_weight=1)],
            )
        ],
        grand_total_minor=2000,
    )
    partial_res = calculate_settlement(partial_bill)

    assert partial_res.claimed_subtotal_minor == 1000
    assert partial_res.claimed_total_minor == 1000
    assert partial_res.unclaimed_items_minor == 1000
    assert partial_res.unclaimed_total_minor == 1000
    assert partial_res.partially_claimed_item_ids == (10,)
    assert partial_res.unclaimed_item_ids == ()
    assert len(partial_res.participants) == 1
    assert partial_res.participants[0].total_minor == 1000

    # Full claim: user 201 claims 1 and user 202 claims 1
    full_bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=10,
                name="Craft Beer",
                quantity=2,
                unit_price_minor=1000,
                total_price_minor=2000,
                claims=[
                    ItemClaimInput(user_telegram_id=201, share_weight=1),
                    ItemClaimInput(user_telegram_id=202, share_weight=1),
                ],
            )
        ],
        grand_total_minor=2000,
    )
    full_res = calculate_settlement(full_bill)

    assert full_res.claimed_total_minor == 2000
    assert full_res.unclaimed_items_minor == 0
    assert full_res.partially_claimed_item_ids == ()
    assert {p.user_telegram_id: p.total_minor for p in full_res.participants} == {
        201: 1000,
        202: 1000,
    }


def test_proportional_tax_service_and_discount() -> None:
    """User A orders $30.00 (75%), User B orders $10.00 (25%).
    Tax $4.00, Service $4.00, Discount $2.00 -> Grand Total $46.00.
    Proportional split:
      User A: 3000 + 300 + 300 - 150 = 3450
      User B: 1000 + 100 + 100 - 50  = 1150
    """
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Steak",
                quantity=1,
                unit_price_minor=3000,
                total_price_minor=3000,
                claims=[ItemClaimInput(user_telegram_id=1, share_weight=1)],
            ),
            BillItemInput(
                id=2,
                name="Salad",
                quantity=1,
                unit_price_minor=1000,
                total_price_minor=1000,
                claims=[ItemClaimInput(user_telegram_id=2, share_weight=1)],
            ),
        ],
        tax_minor=400,
        service_charge_minor=400,
        discount_minor=200,
        grand_total_minor=4600,
        proportional_tax=True,
    )

    result = calculate_settlement(bill)

    assert not result.has_math_mismatch
    assert result.claimed_total_minor == 4600
    assert result.rounding_adjustment_minor == 0

    by_user = {p.user_telegram_id: p for p in result.participants}
    assert by_user[1].subtotal_minor == 3000
    assert by_user[1].tax_minor == 300
    assert by_user[1].service_charge_minor == 300
    assert by_user[1].discount_minor == 150
    assert by_user[1].total_minor == 3450

    assert by_user[2].subtotal_minor == 1000
    assert by_user[2].tax_minor == 100
    assert by_user[2].service_charge_minor == 100
    assert by_user[2].discount_minor == 50
    assert by_user[2].total_minor == 1150

    assert sum(p.total_minor for p in result.participants) == 4600


def test_even_tax_and_discount_when_proportional_tax_false() -> None:
    """Same $30 / $10 order, but with proportional_tax=False -> extras split 50/50."""
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Steak",
                quantity=1,
                unit_price_minor=3000,
                total_price_minor=3000,
                claims=[ItemClaimInput(user_telegram_id=1, share_weight=1)],
            ),
            BillItemInput(
                id=2,
                name="Salad",
                quantity=1,
                unit_price_minor=1000,
                total_price_minor=1000,
                claims=[ItemClaimInput(user_telegram_id=2, share_weight=1)],
            ),
        ],
        tax_minor=400,
        service_charge_minor=400,
        discount_minor=200,
        grand_total_minor=4600,
        proportional_tax=False,
    )

    result = calculate_settlement(bill)
    by_user = {p.user_telegram_id: p for p in result.participants}

    assert by_user[1].tax_minor == 200
    assert by_user[1].service_charge_minor == 200
    assert by_user[1].discount_minor == 100
    assert by_user[1].total_minor == 3300

    assert by_user[2].tax_minor == 200
    assert by_user[2].service_charge_minor == 200
    assert by_user[2].discount_minor == 100
    assert by_user[2].total_minor == 1300
    assert sum(p.total_minor for p in result.participants) == 4600


def test_unclaimed_items_and_proportional_tax() -> None:
    """Two $20.00 items + $4.00 tax ($44.00 total). Only item 1 is claimed.
    Claimed total = $22.00; Unclaimed total = $22.00.
    """
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Pad Thai",
                quantity=1,
                unit_price_minor=2000,
                total_price_minor=2000,
                claims=[ItemClaimInput(user_telegram_id=501, share_weight=1)],
            ),
            BillItemInput(
                id=2,
                name="Green Curry",
                quantity=1,
                unit_price_minor=2000,
                total_price_minor=2000,
                claims=[],
            ),
        ],
        tax_minor=400,
        grand_total_minor=4400,
        proportional_tax=True,
    )

    result = calculate_settlement(bill)

    assert not result.has_math_mismatch
    assert result.unclaimed_item_ids == (2,)
    assert result.unclaimed_items_minor == 2000
    assert result.claimed_subtotal_minor == 2000
    assert result.claimed_tax_minor == 200
    assert result.claimed_total_minor == 2200
    assert result.unclaimed_total_minor == 2200
    assert result.claimed_total_minor + result.unclaimed_total_minor == result.grand_total_minor
    assert len(result.participants) == 1
    assert result.participants[0].total_minor == 2200


def test_completely_unclaimed_bill() -> None:
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Coffee",
                quantity=1,
                unit_price_minor=500,
                total_price_minor=500,
                claims=[],
            )
        ],
        tax_minor=50,
        grand_total_minor=550,
    )

    result = calculate_settlement(bill)

    assert result.participants == ()
    assert result.claimed_total_minor == 0
    assert result.unclaimed_items_minor == 500
    assert result.unclaimed_total_minor == 550
    assert result.unclaimed_item_ids == (1,)


def test_math_mismatch_flagging() -> None:
    """Receipt grand_total says $25.50, but items ($20.00) + tax ($2.00) = $22.00 -> +$3.50 mismatch."""
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Ramen",
                quantity=1,
                unit_price_minor=2000,
                total_price_minor=2000,
                claims=[ItemClaimInput(user_telegram_id=1, share_weight=1)],
            )
        ],
        tax_minor=200,
        grand_total_minor=2550,
    )

    result = calculate_settlement(bill)

    assert result.has_math_mismatch is True
    assert result.computed_grand_total_minor == 2200
    assert result.grand_total_minor == 2550
    assert result.math_mismatch_minor == 350


def test_khr_integer_minor_units_exact_split() -> None:
    """Cambodian Riel (KHR) integer minor units without floats."""
    bill = BillCalculationInput(
        items=[
            BillItemInput(
                id=1,
                name="Lok Lak",
                quantity=1,
                unit_price_minor=45000,
                total_price_minor=45000,
                claims=[
                    ItemClaimInput(user_telegram_id=10, share_weight=1),
                    ItemClaimInput(user_telegram_id=20, share_weight=1),
                    ItemClaimInput(user_telegram_id=30, share_weight=1),
                ],
            )
        ],
        grand_total_minor=45000,
    )

    result = calculate_settlement(bill)
    assert result.rounding_adjustment_minor == 0
    assert {p.user_telegram_id: p.total_minor for p in result.participants} == {
        10: 15000,
        20: 15000,
        30: 15000,
    }
