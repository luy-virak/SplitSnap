from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated

from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.ws import ws_manager
from app.bot.formatters import build_claim_button_markup, format_settlement_summary_html
from app.bot.instance import get_bot
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.telegram_auth import get_current_user
from app.models.bill import Bill, BillItem, BillSettlement, BillStatus, ItemClaim
from app.models.user import User
from app.schemas.api import (
    BillDetailResponse,
    BillItemCreateRequest,
    BillItemUpdateRequest,
    BillSummaryResponse,
    BillUpdateRequest,
    ClaimItemRequest,
    MarkPaidRequest,
    PostSummaryResponse,
)
from app.services.bill_service import build_bill_detail_response, compute_bill_settlement
from app.services.demo import create_demo_bill
from app.services.ocr import (
    DailyScanQuotaExceededError,
    InvalidImageError,
    OCRProviderError,
    OCRService,
    get_ocr_service,
    preprocess_receipt_image,
)
from app.services.storage import ALLOWED_IMAGE_CONTENT_TYPES, StorageBackend, get_storage

router = APIRouter(prefix="/api/bills", tags=["bills"])

MAX_RECEIPT_BYTES = 8 * 1024 * 1024  # 8 MB


async def _get_bill_or_404(db: AsyncSession, bill_id: str) -> Bill:
    bill = await db.get(Bill, bill_id)
    if bill is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill not found")
    return bill


def _require_host(bill: Bill, user: User) -> None:
    if bill.host_telegram_id != user.telegram_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the bill host can modify bill details or items",
        )


async def _snapshot_and_broadcast(
    db: AsyncSession,
    bill_id: str,
    *,
    event: str = "bill_update",
) -> BillDetailResponse:
    active_users = ws_manager.get_active_users(bill_id)
    snapshot = await build_bill_detail_response(db, bill_id, active_users=active_users)
    if snapshot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill not found")
    await ws_manager.broadcast_bill_snapshot(bill_id, snapshot, event=event)
    return snapshot


@router.get("", response_model=list[BillSummaryResponse])
async def list_bills(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> list[BillSummaryResponse]:
    """List recent bills where the authenticated user is host or participant."""
    uid = current_user.telegram_id
    stmt = (
        select(Bill)
        .outerjoin(BillItem, BillItem.bill_id == Bill.id)
        .outerjoin(ItemClaim, ItemClaim.bill_item_id == BillItem.id)
        .outerjoin(BillSettlement, BillSettlement.bill_id == Bill.id)
        .where(
            or_(
                Bill.host_telegram_id == uid,
                ItemClaim.user_telegram_id == uid,
                BillSettlement.user_telegram_id == uid,
            )
        )
        .distinct()
        .order_by(Bill.created_at.desc())
        .limit(50)
        .options(
            selectinload(Bill.items).selectinload(BillItem.claims),
        )
    )
    bills = (await db.execute(stmt)).scalars().all()

    summaries: list[BillSummaryResponse] = []
    for bill in bills:
        settlement = compute_bill_settlement(bill)
        denom = settlement.computed_grand_total_minor or bill.grand_total_minor
        if denom > 0:
            pct = min(100, max(0, round((settlement.claimed_total_minor * 100) / denom)))
        else:
            pct = 100 if settlement.participants else 0

        summaries.append(
            BillSummaryResponse(
                id=bill.id,
                host_telegram_id=bill.host_telegram_id,
                merchant_name=bill.merchant_name,
                currency_code=bill.currency_code,
                grand_total_minor=bill.grand_total_minor,
                status=bill.status,
                created_at=bill.created_at,
                claimed_total_minor=settlement.claimed_total_minor,
                claimed_percentage=pct,
                participant_count=len(settlement.participants),
                is_host=bill.host_telegram_id == uid,
            )
        )
    return summaries


@router.post("/scan", response_model=BillDetailResponse, status_code=status.HTTP_201_CREATED)
async def scan_receipt_bill(
    file: Annotated[UploadFile, File(...)],
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    ocr_service: Annotated[OCRService, Depends(get_ocr_service)],
    storage: Annotated[StorageBackend, Depends(get_storage)],
) -> BillDetailResponse:
    """Upload a receipt photo, run Vision OCR (with SHA-256 cache & failover), and create a draft bill."""
    content_type = (file.content_type or "").lower()
    if (
        content_type
        and content_type != "application/octet-stream"
        and content_type not in ALLOWED_IMAGE_CONTENT_TYPES
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported image format. Upload JPEG, PNG, or WebP.",
        )

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded receipt image is empty.",
        )
    if len(raw_bytes) > MAX_RECEIPT_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Receipt image exceeds 8 MB limit.",
        )

    try:
        ocr_result, from_cache = await ocr_service.extract_receipt(
            raw_bytes,
            db=db,
            user=current_user,
        )
    except InvalidImageError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except DailyScanQuotaExceededError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    except OCRProviderError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc

    compressed_bytes, compressed_mime, _ = preprocess_receipt_image(raw_bytes)
    receipt_url = await storage.save_image(
        compressed_bytes,
        folder="receipts",
        content_type=compressed_mime,
    )

    bill = Bill(
        host_telegram_id=current_user.telegram_id,
        merchant_name=ocr_result.merchant_name,
        currency_code=ocr_result.currency_code.upper(),
        receipt_image_url=receipt_url,
        subtotal_minor=ocr_result.subtotal_minor,
        tax_minor=ocr_result.tax_minor,
        service_charge_minor=ocr_result.service_charge_minor,
        discount_minor=ocr_result.discount_minor,
        grand_total_minor=ocr_result.grand_total_minor,
        proportional_tax=True,
        status=BillStatus.DRAFT,
    )
    db.add(bill)
    await db.flush()

    for idx, ocr_item in enumerate(ocr_result.items):
        db.add(
            BillItem(
                bill_id=bill.id,
                name=ocr_item.name,
                quantity=ocr_item.quantity,
                unit_price_minor=ocr_item.unit_price_minor,
                total_price_minor=ocr_item.total_price_minor,
                sort_order=idx,
            )
        )

    await db.commit()

    snapshot = await build_bill_detail_response(
        db,
        bill.id,
        ocr_from_cache=from_cache,
        ocr_confidence_score=ocr_result.confidence_score,
    )
    assert snapshot is not None
    return snapshot


@router.post("/demo", response_model=BillDetailResponse, status_code=status.HTTP_201_CREATED)
async def create_demo_receipt_bill(
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Create a fresh interactive 'Sora Kitchen & Grill' ($95.40) sample bill at $0 AI cost."""
    bill = await create_demo_bill(db, current_user)
    snapshot = await build_bill_detail_response(db, bill.id)
    assert snapshot is not None
    return snapshot


@router.get("/{bill_id}", response_model=BillDetailResponse)
async def get_bill_detail(
    bill_id: str,
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Fetch a bill with items, claims, live settlement math, math_mismatch_minor, and presence."""
    active_users = ws_manager.get_active_users(bill_id)
    snapshot = await build_bill_detail_response(db, bill_id, active_users=active_users)
    if snapshot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill not found")
    return snapshot


@router.patch("/{bill_id}", response_model=BillDetailResponse)
async def update_bill(
    bill_id: str,
    payload: BillUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Host edits bill metadata, fees, discount, proportional_tax, or status."""
    bill = await _get_bill_or_404(db, bill_id)
    _require_host(bill, current_user)

    updates = payload.model_dump(exclude_unset=True)
    for field_name, value in updates.items():
        if field_name == "currency_code" and isinstance(value, str):
            value = value.upper()
        setattr(bill, field_name, value)

    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.post(
    "/{bill_id}/items",
    response_model=BillDetailResponse,
    status_code=status.HTTP_201_CREATED,
)
async def add_bill_item(
    bill_id: str,
    payload: BillItemCreateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Host adds a new line item to the bill."""
    bill = await _get_bill_or_404(db, bill_id)
    _require_host(bill, current_user)

    existing_count = len(
        (await db.execute(select(BillItem.id).where(BillItem.bill_id == bill_id))).all()
    )
    total_price = (
        payload.total_price_minor
        if payload.total_price_minor is not None
        else payload.unit_price_minor * payload.quantity
    )
    item = BillItem(
        bill_id=bill.id,
        name=payload.name.strip(),
        quantity=payload.quantity,
        unit_price_minor=payload.unit_price_minor,
        total_price_minor=total_price,
        sort_order=payload.sort_order if payload.sort_order is not None else existing_count,
    )
    db.add(item)
    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.patch("/{bill_id}/items/{item_id}", response_model=BillDetailResponse)
async def update_bill_item(
    bill_id: str,
    item_id: int,
    payload: BillItemUpdateRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Host edits an existing line item."""
    bill = await _get_bill_or_404(db, bill_id)
    _require_host(bill, current_user)

    item = await db.get(BillItem, item_id)
    if item is None or item.bill_id != bill.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill item not found")

    updates = payload.model_dump(exclude_unset=True)
    for field_name, value in updates.items():
        if field_name == "name" and isinstance(value, str):
            value = value.strip()
        setattr(item, field_name, value)

    if "total_price_minor" not in updates and (
        "quantity" in updates or "unit_price_minor" in updates
    ):
        item.total_price_minor = item.unit_price_minor * item.quantity

    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.delete("/{bill_id}/items/{item_id}", response_model=BillDetailResponse)
async def delete_bill_item(
    bill_id: str,
    item_id: int,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Host removes a line item from the bill."""
    bill = await _get_bill_or_404(db, bill_id)
    _require_host(bill, current_user)

    item = await db.get(BillItem, item_id)
    if item is None or item.bill_id != bill.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill item not found")

    await db.delete(item)
    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.post("/{bill_id}/items/{item_id}/claim", response_model=BillDetailResponse)
async def claim_bill_item(
    bill_id: str,
    item_id: int,
    payload: ClaimItemRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Toggle a claim, set a multi-quantity count, or join/leave a shared split."""
    bill = await _get_bill_or_404(db, bill_id)
    if bill.status == BillStatus.SETTLED:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Cannot modify claims on a settled bill",
        )

    item = await db.get(BillItem, item_id)
    if item is None or item.bill_id != bill.id:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill item not found")

    stmt = select(ItemClaim).where(
        ItemClaim.bill_item_id == item.id,
        ItemClaim.user_telegram_id == current_user.telegram_id,
    )
    existing_claim = (await db.execute(stmt)).scalar_one_or_none()

    if payload.share_weight is None:
        # Toggle mode
        if existing_claim is not None:
            await db.delete(existing_claim)
        else:
            db.add(
                ItemClaim(
                    bill_item_id=item.id,
                    user_telegram_id=current_user.telegram_id,
                    share_weight=Decimal(1),
                )
            )
    elif payload.share_weight == 0:
        if existing_claim is not None:
            await db.delete(existing_claim)
    else:
        if existing_claim is not None:
            existing_claim.share_weight = payload.share_weight
        else:
            db.add(
                ItemClaim(
                    bill_item_id=item.id,
                    user_telegram_id=current_user.telegram_id,
                    share_weight=payload.share_weight,
                )
            )

    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.post("/{bill_id}/settlements/mark-paid", response_model=BillDetailResponse)
async def mark_settlement_paid(
    bill_id: str,
    payload: MarkPaidRequest,
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
) -> BillDetailResponse:
    """Participant marks their own share as paid, or host marks any participant's share."""
    bill = await _get_bill_or_404(db, bill_id)
    target_uid = payload.user_telegram_id or current_user.telegram_id

    if target_uid != current_user.telegram_id and bill.host_telegram_id != current_user.telegram_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the host can mark another participant's share as paid",
        )

    # Compute current owed amount for target_uid
    snapshot = await build_bill_detail_response(db, bill_id)
    assert snapshot is not None
    matching_participant = next(
        (p for p in snapshot.participants if p.user.telegram_id == target_uid),
        None,
    )
    if matching_participant is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Participant has no claimed items on this bill",
        )

    settlement_row = await db.get(BillSettlement, (bill.id, target_uid))
    paid_at = datetime.now(UTC) if payload.is_paid else None
    if settlement_row is None:
        db.add(
            BillSettlement(
                bill_id=bill.id,
                user_telegram_id=target_uid,
                amount_minor=matching_participant.total_minor,
                is_paid=payload.is_paid,
                paid_at=paid_at,
            )
        )
    else:
        settlement_row.amount_minor = matching_participant.total_minor
        settlement_row.is_paid = payload.is_paid
        settlement_row.paid_at = paid_at

    await db.commit()
    return await _snapshot_and_broadcast(db, bill_id)



@router.post("/{bill_id}/post-summary", response_model=PostSummaryResponse)
async def post_bill_summary_to_telegram(
    bill_id: str,
    _current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    bot: Annotated[Bot, Depends(get_bot)],
) -> PostSummaryResponse:
    """Post or update the exact per-person settlement breakdown in Telegram.

    Updates the group's `inline_message_id` when shared via inline mode, or sends a
    shareable summary card to the host's private chat otherwise.
    """
    snapshot = await build_bill_detail_response(db, bill_id)
    if snapshot is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Bill not found")

    summary_html = format_settlement_summary_html(snapshot)
    reply_markup = (
        build_claim_button_markup(
            settings.BOT_USERNAME,
            settings.MINIAPP_SHORT_NAME,
            bill_id,
            button_text="Open Bill in SplitSnap",
        )
        if settings.BOT_USERNAME.strip()
        else None
    )

    if snapshot.inline_message_id:
        try:
            await bot.edit_message_text(
                inline_message_id=snapshot.inline_message_id,
                text=summary_html,
                parse_mode="HTML",
                reply_markup=reply_markup,
            )
        except TelegramBadRequest as exc:
            if "message is not modified" not in str(exc).lower():
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Telegram could not update group message: {exc}",
                ) from exc
        return PostSummaryResponse(
            ok=True,
            mode="inline_edit",
            inline_message_id=snapshot.inline_message_id,
            summary_html=summary_html,
        )

    await bot.send_message(
        chat_id=snapshot.host_telegram_id,
        text=summary_html,
        parse_mode="HTML",
        reply_markup=reply_markup,
    )
    return PostSummaryResponse(
        ok=True,
        mode="direct_message",
        chat_id=snapshot.host_telegram_id,
        summary_html=summary_html,
    )
