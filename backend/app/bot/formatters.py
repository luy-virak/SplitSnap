from __future__ import annotations

from html import escape
from urllib.parse import urlencode

from aiogram.types import (
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    InlineQueryResultArticle,
    InputTextMessageContent,
)

from app.models.bill import Bill
from app.schemas.api import BillDetailResponse

ZERO_DECIMAL_CURRENCIES = {"KHR", "VND", "JPY", "KRW", "IDR", "LAK"}
CURRENCY_SYMBOLS = {
    "USD": "$",
    "EUR": "€",
    "GBP": "£",
    "THB": "฿",
    "JPY": "¥",
    "KRW": "₩",
    "KHR": "៛",
    "VND": "₫",
}


def format_minor_amount(amount_minor: int, currency_code: str = "USD") -> str:
    """Format an integer minor-unit amount into a human-readable currency string."""
    code = (currency_code or "USD").upper()
    sign = "-" if amount_minor < 0 else ""
    abs_val = abs(amount_minor)

    if code in ZERO_DECIMAL_CURRENCIES:
        symbol = CURRENCY_SYMBOLS.get(code)
        if code in ("KHR", "VND"):
            return f"{sign}{abs_val:,}{symbol}"
        if symbol:
            return f"{sign}{symbol}{abs_val:,}"
        return f"{sign}{abs_val:,} {code}"

    major = abs_val // 100
    minor = abs_val % 100
    symbol = CURRENCY_SYMBOLS.get(code)
    if symbol:
        return f"{sign}{symbol}{major:,}.{minor:02d}"
    return f"{sign}{code} {major:,}.{minor:02d}"


def build_miniapp_url(base_url: str, startapp: str | None = None) -> str:
    """Build a direct Mini App URL with an optional `startapp` query parameter."""
    cleaned = base_url.rstrip("/")
    if not startapp:
        return cleaned
    sep = "&" if "?" in cleaned else "?"
    return f"{cleaned}{sep}{urlencode({'startapp': startapp})}"


def build_tme_deep_link(
    bot_username: str,
    miniapp_short_name: str,
    bill_id: str,
) -> str:
    """Build a Telegram Mini App deep link for group inline buttons."""
    clean_username = bot_username.lstrip("@").strip()
    clean_short = miniapp_short_name.strip("/") or "app"
    return f"https://t.me/{clean_username}/{clean_short}?startapp=bill_{bill_id}"


def build_claim_button_markup(
    bot_username: str,
    miniapp_short_name: str,
    bill_id: str,
    *,
    button_text: str = "Open & Claim Items",
) -> InlineKeyboardMarkup:
    """Create the inline URL button that launches the Mini App directly into a bill."""
    url = build_tme_deep_link(bot_username, miniapp_short_name, bill_id)
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text=button_text, url=url)]]
    )


def format_inline_bill_card(bill: Bill) -> tuple[str, str, str]:
    """Return `(title, description, html_message)` for an inline query bill card."""
    merchant = bill.merchant_name or "Untitled Receipt"
    total_str = format_minor_amount(bill.grand_total_minor, bill.currency_code)
    item_count = len(bill.items) if bill.items is not None else 0
    item_label = "item" if item_count == 1 else "items"

    title = f"🧾 {merchant} — {total_str}"
    description = f"{item_count} {item_label} · Tap to share & split in chat"

    safe_merchant = escape(merchant)
    message_html = (
        f"🧾 <b>{safe_merchant}</b>\n"
        f"💰 Total: <b>{escape(total_str)}</b> ({item_count} {item_label})\n\n"
        f"Tap below to claim your dishes and see your exact share!"
    )
    return title, description, message_html


def build_inline_article_for_bill(
    bill: Bill,
    *,
    bot_username: str,
    miniapp_short_name: str,
) -> InlineQueryResultArticle:
    """Build an aiogram `InlineQueryResultArticle` for sharing a bill to a group chat."""
    title, description, message_html = format_inline_bill_card(bill)
    reply_markup = build_claim_button_markup(bot_username, miniapp_short_name, bill.id)

    return InlineQueryResultArticle(
        id=f"bill_{bill.id}",
        title=title,
        description=description,
        input_message_content=InputTextMessageContent(
            message_text=message_html,
            parse_mode="HTML",
        ),
        reply_markup=reply_markup,
    )


def format_settlement_summary_html(detail: BillDetailResponse) -> str:
    """Format the final per-person settlement breakdown for posting back to a group chat."""
    merchant = escape(detail.merchant_name or "SplitSnap Bill")
    total_str = escape(format_minor_amount(detail.grand_total_minor, detail.currency_code))
    status_label = detail.status.value.capitalize()

    lines: list[str] = [
        f"🧾 <b>{merchant}</b> — <b>{total_str}</b>",
        f"Status: <i>{escape(status_label)}</i>",
        "",
    ]

    if detail.participants:
        lines.append("<b>Per-Person Breakdown:</b>")
        for part in detail.participants:
            display_name = (
                f"@{part.user.username}"
                if part.user.username
                else (part.user.first_name or f"User {part.user.telegram_id}")
            )
            owed_str = format_minor_amount(part.total_minor, detail.currency_code)
            emoji = "✅" if part.is_paid else "⏳"
            state = "Paid" if part.is_paid else "Pending"
            lines.append(f"{emoji} {escape(display_name)}: <b>{escape(owed_str)}</b> ({state})")
    else:
        lines.append("<i>No items claimed yet.</i>")

    if detail.settlement.unclaimed_total_minor > 0:
        unclaimed_str = format_minor_amount(
            detail.settlement.unclaimed_total_minor,
            detail.currency_code,
        )
        lines.append(f"\n⚠️ Unclaimed remaining: <b>{escape(unclaimed_str)}</b>")

    tax_mode = "Proportional to each person's subtotal" if detail.proportional_tax else "Split evenly"
    lines.append(f"\n📊 Tax/Fees/Discount: <i>{tax_mode}</i>")

    if detail.settlement.rounding_adjustment_minor > 0:
        adj_str = format_minor_amount(
            detail.settlement.rounding_adjustment_minor,
            detail.currency_code,
        )
        lines.append(f"⚖️ <i>{escape(adj_str)} automatically balanced</i>")

    return "\n".join(lines)
