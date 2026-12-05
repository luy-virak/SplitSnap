from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.bot.formatters import build_tme_deep_link
from app.core.config import get_settings
from app.models.bill import Bill, BillItem, BillSettlement, ItemClaim
from app.models.user import User
from app.schemas.api import (
    BillDetailResponse,
    BillItemResponse,
    ItemClaimResponse,
    ParticipantSettlementResponse,
    SettlementSummaryResponse,
    UserPublic,
)
from app.services.settlement import (
    BillCalculationInput,
    BillItemInput,
    ItemClaimInput,
    SettlementResult,
    calculate_settlement,
)


async def load_bill_with_relations(db: AsyncSession, bill_id: str) -> Bill | None:
    """Load a bill with its host, items, claims, and settlement rows."""
    stmt = (
        select(Bill)
        .where(Bill.id == bill_id)
        .options(
            selectinload(Bill.host),
            selectinload(Bill.items).selectinload(BillItem.claims).selectinload(ItemClaim.user),
            selectinload(Bill.settlements).selectinload(BillSettlement.user),
        )
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


def compute_bill_settlement(bill: Bill) -> SettlementResult:
    """Run the deterministic settlement math engine on a loaded Bill ORM instance."""
    calc_items = [
        BillItemInput(
            id=item.id,
            name=item.name,
            quantity=item.quantity,
            unit_price_minor=item.unit_price_minor,
            total_price_minor=item.total_price_minor,
            claims=[
                ItemClaimInput(
                    user_telegram_id=claim.user_telegram_id,
                    share_weight=claim.share_weight,
                )
                for claim in item.claims
            ],
        )
        for item in bill.items
    ]
    return calculate_settlement(
        BillCalculationInput(
            items=calc_items,
            tax_minor=bill.tax_minor,
            service_charge_minor=bill.service_charge_minor,
            discount_minor=bill.discount_minor,
            grand_total_minor=bill.grand_total_minor,
            proportional_tax=bill.proportional_tax,
        )
    )


async def build_bill_detail_response(
    db: AsyncSession,
    bill_id: str,
    *,
    active_users: list[UserPublic] | None = None,
    ocr_from_cache: bool | None = None,
    ocr_confidence_score: float | None = None,
) -> BillDetailResponse | None:
    """Build the full `BillDetailResponse` including live settlement math and presence."""
    bill = await load_bill_with_relations(db, bill_id)
    if bill is None:
        return None

    settlement_res = compute_bill_settlement(bill)

    # Index known users and existing payment statuses
    users_by_id: dict[int, User] = {bill.host.telegram_id: bill.host}
    for item in bill.items:
        for claim in item.claims:
            if claim.user is not None:
                users_by_id[claim.user.telegram_id] = claim.user
    settlement_rows_by_uid: dict[int, BillSettlement] = {}
    for row in bill.settlements:
        settlement_rows_by_uid[row.user_telegram_id] = row
        if row.user is not None:
            users_by_id[row.user.telegram_id] = row.user

    # Fetch any participant users not yet in memory
    missing_ids = [
        p.user_telegram_id
        for p in settlement_res.participants
        if p.user_telegram_id not in users_by_id
    ]
    if missing_ids:
        result = await db.execute(select(User).where(User.telegram_id.in_(missing_ids)))
        for user in result.scalars():
            users_by_id[user.telegram_id] = user

    participants: list[ParticipantSettlementResponse] = []
    for part in settlement_res.participants:
        user_obj = users_by_id.get(part.user_telegram_id)
        user_public = (
            UserPublic.model_validate(user_obj)
            if user_obj is not None
            else UserPublic(telegram_id=part.user_telegram_id)
        )
        paid_row = settlement_rows_by_uid.get(part.user_telegram_id)
        participants.append(
            ParticipantSettlementResponse(
                user=user_public,
                subtotal_minor=part.subtotal_minor,
                tax_minor=part.tax_minor,
                service_charge_minor=part.service_charge_minor,
                discount_minor=part.discount_minor,
                total_minor=part.total_minor,
                rounding_adjustment_minor=part.rounding_adjustment_minor,
                is_paid=paid_row.is_paid if paid_row is not None else False,
                paid_at=paid_row.paid_at if paid_row is not None else None,
            )
        )

    items_response = [
        BillItemResponse(
            id=item.id,
            bill_id=item.bill_id,
            name=item.name,
            quantity=item.quantity,
            unit_price_minor=item.unit_price_minor,
            total_price_minor=item.total_price_minor,
            sort_order=item.sort_order,
            claims=[ItemClaimResponse.model_validate(c) for c in item.claims],
        )
        for item in sorted(bill.items, key=lambda x: (x.sort_order, x.id))
    ]

    summary = SettlementSummaryResponse(
        items_sum_minor=settlement_res.items_sum_minor,
        computed_grand_total_minor=settlement_res.computed_grand_total_minor,
        grand_total_minor=settlement_res.grand_total_minor,
        math_mismatch_minor=settlement_res.math_mismatch_minor,
        has_math_mismatch=settlement_res.has_math_mismatch,
        claimed_subtotal_minor=settlement_res.claimed_subtotal_minor,
        claimed_tax_minor=settlement_res.claimed_tax_minor,
        claimed_service_charge_minor=settlement_res.claimed_service_charge_minor,
        claimed_discount_minor=settlement_res.claimed_discount_minor,
        claimed_total_minor=settlement_res.claimed_total_minor,
        unclaimed_items_minor=settlement_res.unclaimed_items_minor,
        unclaimed_total_minor=settlement_res.unclaimed_total_minor,
        unclaimed_item_ids=list(settlement_res.unclaimed_item_ids),
        partially_claimed_item_ids=list(settlement_res.partially_claimed_item_ids),
        rounding_adjustment_minor=settlement_res.rounding_adjustment_minor,
    )

    settings = get_settings()
    share_url = (
        build_tme_deep_link(settings.BOT_USERNAME, settings.MINIAPP_SHORT_NAME, bill.id)
        if settings.BOT_USERNAME.strip()
        else None
    )

    presence_list = active_users or []
    return BillDetailResponse(
        id=bill.id,
        host_telegram_id=bill.host_telegram_id,
        host=UserPublic.model_validate(bill.host),
        merchant_name=bill.merchant_name,
        currency_code=bill.currency_code,
        receipt_image_url=bill.receipt_image_url,
        subtotal_minor=bill.subtotal_minor,
        tax_minor=bill.tax_minor,
        service_charge_minor=bill.service_charge_minor,
        discount_minor=bill.discount_minor,
        grand_total_minor=bill.grand_total_minor,
        proportional_tax=bill.proportional_tax,
        status=bill.status,
        inline_message_id=bill.inline_message_id,
        share_url=share_url,
        created_at=bill.created_at,
        items=items_response,
        participants=participants,
        settlement=summary,
        math_mismatch_minor=settlement_res.math_mismatch_minor,
        active_users=presence_list,
        active_count=len(presence_list),
        ocr_from_cache=ocr_from_cache,
        ocr_confidence_score=ocr_confidence_score,
    )
