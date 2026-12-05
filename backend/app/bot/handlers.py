from __future__ import annotations

import io
import logging
from html import escape

from aiogram import Bot, F, Router
from aiogram.enums import ChatType
from aiogram.filters import CommandStart
from aiogram.types import (
    ChosenInlineResult,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    InlineQuery,
    Message,
    WebAppInfo,
)
from sqlalchemy import or_, select
from sqlalchemy.orm import selectinload

from app.bot.formatters import (
    build_inline_article_for_bill,
    build_miniapp_url,
    format_minor_amount,
)
from app.core.config import get_settings
from app.core.database import get_session_factory
from app.core.telegram_auth import TelegramUserData, upsert_telegram_user
from app.models.bill import Bill, BillItem, BillSettlement, BillStatus, ItemClaim
from app.services.bill_service import load_bill_with_relations
from app.services.ocr import (
    DailyScanQuotaExceededError,
    InvalidImageError,
    OCRProviderError,
    get_ocr_service,
    preprocess_receipt_image,
)
from app.services.storage import get_storage

logger = logging.getLogger(__name__)

router = Router(name="splitsnap_bot")


@router.message(CommandStart())
async def handle_start(message: Message) -> None:
    """Welcome message with Open SplitSnap and Try Demo Bill Mini App buttons."""
    settings = get_settings()
    base_url = settings.MINIAPP_URL.strip()

    welcome_text = (
        "👋 <b>Welcome to SplitSnap!</b>\n\n"
        "Snap a photo of any receipt, let AI extract every dish and fee, "
        "and share it right into your Telegram group chat so everyone can "
        "tap to claim what they ordered.\n\n"
        "📸 <i>Tip: You can also send a receipt photo directly in this chat!</i>"
    )

    reply_markup: InlineKeyboardMarkup | None = None
    if base_url:
        open_url = build_miniapp_url(base_url)
        demo_url = build_miniapp_url(base_url, startapp="demo")
        reply_markup = InlineKeyboardMarkup(
            inline_keyboard=[
                [InlineKeyboardButton(text="🚀 Open SplitSnap", web_app=WebAppInfo(url=open_url))],
                [InlineKeyboardButton(text="✨ Try Demo Bill", web_app=WebAppInfo(url=demo_url))],
            ]
        )

    await message.answer(welcome_text, parse_mode="HTML", reply_markup=reply_markup)


@router.message(F.chat.type == ChatType.PRIVATE, F.photo)
async def handle_private_receipt_photo(message: Message, bot: Bot) -> None:
    """Download a receipt photo sent in private chat, run Vision OCR, and create a draft bill."""
    if message.from_user is None or not message.photo:
        return

    status_msg = await message.answer("🔍 Scanning receipt with AI...")

    settings = get_settings()
    ocr_service = get_ocr_service()
    storage = get_storage()
    session_factory = get_session_factory()

    try:
        largest_photo = message.photo[-1]
        buffer = io.BytesIO()
        await bot.download(largest_photo, destination=buffer)
        raw_bytes = buffer.getvalue()
    except Exception:
        logger.exception("Failed to download photo from Telegram")
        await status_msg.edit_text("❌ Could not download that photo from Telegram. Please try again.")
        return

    async with session_factory() as db:
        tg_user = TelegramUserData(
            id=message.from_user.id,
            first_name=message.from_user.first_name or "",
            last_name=message.from_user.last_name,
            username=message.from_user.username,
        )
        user = await upsert_telegram_user(db, tg_user)

        try:
            ocr_result, from_cache = await ocr_service.extract_receipt(
                raw_bytes,
                db=db,
                user=user,
            )
        except DailyScanQuotaExceededError as exc:
            await status_msg.edit_text(f"⏳ {exc}")
            return
        except InvalidImageError as exc:
            await status_msg.edit_text(f"⚠️ {exc}")
            return
        except OCRProviderError:
            logger.exception("Vision OCR provider error during Telegram photo scan")
            await status_msg.edit_text(
                "⚠️ Couldn't read the receipt right now. Please try again in a moment."
            )
            return

        compressed_bytes, compressed_mime, _ = preprocess_receipt_image(raw_bytes)
        receipt_url = await storage.save_image(
            compressed_bytes,
            folder="receipts",
            content_type=compressed_mime,
        )

        bill = Bill(
            host_telegram_id=user.telegram_id,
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

        for idx, item in enumerate(ocr_result.items):
            db.add(
                BillItem(
                    bill_id=bill.id,
                    name=item.name,
                    quantity=item.quantity,
                    unit_price_minor=item.unit_price_minor,
                    total_price_minor=item.total_price_minor,
                    sort_order=idx,
                )
            )

        await db.commit()
        bill_id = bill.id

    merchant = escape(ocr_result.merchant_name or "Untitled Receipt")
    total_str = escape(format_minor_amount(ocr_result.grand_total_minor, ocr_result.currency_code))
    item_count = len(ocr_result.items)
    cache_note = " (cached)" if from_cache else ""

    reply_markup: InlineKeyboardMarkup | None = None
    if settings.MINIAPP_URL.strip():
        review_url = build_miniapp_url(settings.MINIAPP_URL, startapp=f"bill_{bill_id}")
        reply_markup = InlineKeyboardMarkup(
            inline_keyboard=[
                [
                    InlineKeyboardButton(
                        text="✏️ Review & Edit Receipt",
                        web_app=WebAppInfo(url=review_url),
                    )
                ]
            ]
        )

    await status_msg.edit_text(
        f"✅ <b>Receipt Scanned!</b>{cache_note}\n\n"
        f"🧾 <b>{merchant}</b>\n"
        f"💰 Detected Total: <b>{total_str}</b> ({item_count} items)\n\n"
        f"Tap below to review line items and share to your group chat.",
        parse_mode="HTML",
        reply_markup=reply_markup,
    )


@router.inline_query()
async def handle_inline_query(inline_query: InlineQuery) -> None:
    """Handle inline sharing (`bill_<id>` or user's 5 most recent bills when empty)."""
    settings = get_settings()
    session_factory = get_session_factory()
    query_text = (inline_query.query or "").strip()
    user_id = inline_query.from_user.id

    bills: list[Bill] = []
    async with session_factory() as db:
        if query_text.startswith("bill_"):
            bill_id = query_text.removeprefix("bill_").strip()
            bill = await load_bill_with_relations(db, bill_id)
            if bill is not None:
                bills = [bill]
        else:
            stmt = (
                select(Bill)
                .outerjoin(BillItem, BillItem.bill_id == Bill.id)
                .outerjoin(ItemClaim, ItemClaim.bill_item_id == BillItem.id)
                .outerjoin(BillSettlement, BillSettlement.bill_id == Bill.id)
                .where(
                    or_(
                        Bill.host_telegram_id == user_id,
                        ItemClaim.user_telegram_id == user_id,
                        BillSettlement.user_telegram_id == user_id,
                    )
                )
                .distinct()
                .order_by(Bill.created_at.desc())
                .limit(5)
                .options(selectinload(Bill.items))
            )
            bills = list((await db.execute(stmt)).scalars().all())

    results = [
        build_inline_article_for_bill(
            bill,
            bot_username=settings.BOT_USERNAME,
            miniapp_short_name=settings.MINIAPP_SHORT_NAME,
        )
        for bill in bills
    ]

    await inline_query.answer(results, cache_time=0, is_personal=True)


@router.chosen_inline_result()
async def handle_chosen_inline_result(chosen_result: ChosenInlineResult) -> None:
    """Capture `inline_message_id` when a host shares a bill into a group chat."""
    inline_message_id = chosen_result.inline_message_id
    if not inline_message_id:
        return

    result_id = chosen_result.result_id or ""
    if not result_id.startswith("bill_"):
        return

    bill_id = result_id.removeprefix("bill_").strip()
    if not bill_id:
        return

    session_factory = get_session_factory()
    async with session_factory() as db:
        bill = await db.get(Bill, bill_id)
        if bill is None:
            return
        bill.inline_message_id = inline_message_id
        if bill.status == BillStatus.DRAFT:
            bill.status = BillStatus.CLAIMING
        await db.commit()
