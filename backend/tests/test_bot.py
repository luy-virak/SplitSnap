from __future__ import annotations

import time
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.bot.formatters import (
    build_inline_article_for_bill,
    build_tme_deep_link,
    format_minor_amount,
    format_settlement_summary_html,
)
from app.bot.instance import get_bot, get_dispatcher
from app.bot.webhook import verify_webhook_secret
from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.main import app
from app.models.bill import Bill, BillItem, BillStatus
from app.schemas.api import (
    BillDetailResponse,
    ParticipantSettlementResponse,
    SettlementSummaryResponse,
    UserPublic,
)
from tests.conftest import build_signed_init_data

TEST_BOT_TOKEN = "987654321:AAFakeTestTokenForBotTests"


def test_format_minor_amount_currencies() -> None:
    assert format_minor_amount(9540, "USD") == "$95.40"
    assert format_minor_amount(45000, "KHR") == "45,000៛"
    assert format_minor_amount(1250, "EUR") == "€12.50"
    assert format_minor_amount(500, "SGD") == "SGD 5.00"


def test_build_tme_deep_link_strips_at_prefix() -> None:
    url = build_tme_deep_link("@SplitSnapBot", "app", "abc123XYZ")
    assert url == "https://t.me/SplitSnapBot/app?startapp=bill_abc123XYZ"


def test_build_inline_article_for_bill() -> None:
    bill = Bill(
        id="demo12345678",
        host_telegram_id=1001,
        merchant_name="Sora Kitchen & Grill",
        currency_code="USD",
        grand_total_minor=9540,
        status=BillStatus.CLAIMING,
    )
    bill.items = [
        BillItem(id=1, bill_id=bill.id, name="Tataki", quantity=1, unit_price_minor=1850, total_price_minor=1850),
        BillItem(id=2, bill_id=bill.id, name="Edamame", quantity=1, unit_price_minor=800, total_price_minor=800),
    ]

    article = build_inline_article_for_bill(
        bill,
        bot_username="SplitSnapBot",
        miniapp_short_name="app",
    )

    assert article.id == "bill_demo12345678"
    assert "Sora Kitchen & Grill" in article.title
    assert "$95.40" in article.title
    assert "2 items" in (article.description or "")
    assert article.reply_markup is not None
    btn = article.reply_markup.inline_keyboard[0][0]
    assert btn.text == "Open & Claim Items"
    assert btn.url == "https://t.me/SplitSnapBot/app?startapp=bill_demo12345678"


def test_format_settlement_summary_html() -> None:
    host = UserPublic(telegram_id=1, username="host_u", first_name="Host")
    alex = UserPublic(telegram_id=2, username="alex", first_name="Alex")
    maya = UserPublic(telegram_id=3, username=None, first_name="Maya")

    detail = BillDetailResponse(
        id="bill001",
        host_telegram_id=1,
        host=host,
        merchant_name="Sora Kitchen & Grill",
        currency_code="USD",
        subtotal_minor=2000,
        tax_minor=200,
        service_charge_minor=0,
        discount_minor=0,
        grand_total_minor=2200,
        proportional_tax=True,
        status=BillStatus.CLAIMING,
        created_at=datetime.now(UTC),
        items=[],
        participants=[
            ParticipantSettlementResponse(
                user=alex,
                subtotal_minor=1000,
                tax_minor=100,
                service_charge_minor=0,
                discount_minor=0,
                total_minor=1100,
                rounding_adjustment_minor=0,
                is_paid=True,
            ),
            ParticipantSettlementResponse(
                user=maya,
                subtotal_minor=1000,
                tax_minor=100,
                service_charge_minor=0,
                discount_minor=0,
                total_minor=1100,
                rounding_adjustment_minor=1,
                is_paid=False,
            ),
        ],
        settlement=SettlementSummaryResponse(
            items_sum_minor=2000,
            computed_grand_total_minor=2200,
            grand_total_minor=2200,
            math_mismatch_minor=0,
            has_math_mismatch=False,
            claimed_subtotal_minor=2000,
            claimed_tax_minor=200,
            claimed_service_charge_minor=0,
            claimed_discount_minor=0,
            claimed_total_minor=2200,
            unclaimed_items_minor=0,
            unclaimed_total_minor=0,
            unclaimed_item_ids=[],
            partially_claimed_item_ids=[],
            rounding_adjustment_minor=1,
        ),
        math_mismatch_minor=0,
    )

    html = format_settlement_summary_html(detail)
    assert "Sora Kitchen &amp; Grill" in html
    assert "✅ @alex: <b>$11.00</b> (Paid)" in html
    assert "⏳ Maya: <b>$11.00</b> (Pending)" in html
    assert "Proportional to each person's subtotal" in html
    assert "$0.01 automatically balanced" in html


def test_verify_webhook_secret_helper() -> None:
    assert verify_webhook_secret("my-secret", "my-secret") is True
    assert verify_webhook_secret("wrong", "my-secret") is False
    assert verify_webhook_secret(None, "my-secret") is False
    assert verify_webhook_secret("my-secret", "") is False


@pytest.mark.asyncio
async def test_webhook_secret_header_enforcement() -> None:
    test_settings = Settings(
        BOT_TOKEN=TEST_BOT_TOKEN,
        WEBHOOK_SECRET="super-secret-token-123",
    )
    mock_bot = MagicMock()
    mock_dispatcher = MagicMock()
    mock_dispatcher.feed_update = AsyncMock()

    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_bot] = lambda: mock_bot
    app.dependency_overrides[get_dispatcher] = lambda: mock_dispatcher

    sample_update = {"update_id": 123456}

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Missing header -> 403
            r_missing = await client.post("/webhook/telegram", json=sample_update)
            assert r_missing.status_code == 403

            # Wrong secret -> 403
            r_wrong = await client.post(
                "/webhook/telegram",
                json=sample_update,
                headers={"X-Telegram-Bot-Api-Secret-Token": "wrong-secret"},
            )
            assert r_wrong.status_code == 403
            assert mock_dispatcher.feed_update.await_count == 0

            # Valid secret -> 200 and feeds update
            r_ok = await client.post(
                "/webhook/telegram",
                json=sample_update,
                headers={"X-Telegram-Bot-Api-Secret-Token": "super-secret-token-123"},
            )
            assert r_ok.status_code == 200
            assert r_ok.json() == {"ok": True}
            assert mock_dispatcher.feed_update.await_count == 1
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_post_summary_inline_edit_and_direct_message(db_session: AsyncSession) -> None:
    test_settings = Settings(
        BOT_TOKEN=TEST_BOT_TOKEN,
        BOT_USERNAME="SplitSnapBot",
        MINIAPP_SHORT_NAME="app",
    )
    mock_bot = MagicMock()
    mock_bot.send_message = AsyncMock()
    mock_bot.edit_message_text = AsyncMock()

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_bot] = lambda: mock_bot

    init_host = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 9001, "first_name": "HostSummary", "username": "host_sum"},
        auth_date=int(time.time()) - 5,
    )
    headers = {"Authorization": f"tma {init_host}"}

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            demo_resp = await client.post("/api/bills/demo", headers=headers)
            assert demo_resp.status_code == 201
            bill_id = demo_resp.json()["id"]

            # 1. Without inline_message_id -> sends direct message to host
            r_dm = await client.post(f"/api/bills/{bill_id}/post-summary", headers=headers)
            assert r_dm.status_code == 200
            assert r_dm.json()["mode"] == "direct_message"
            assert r_dm.json()["chat_id"] == 9001
            assert mock_bot.send_message.await_count == 1
            assert mock_bot.edit_message_text.await_count == 0

            # 2. Set inline_message_id -> edits group inline message
            patch_resp = await client.patch(
                f"/api/bills/{bill_id}",
                headers=headers,
                json={"inline_message_id": "AgAAinlineMsgXYZ"},
            )
            assert patch_resp.status_code == 200

            r_inline = await client.post(f"/api/bills/{bill_id}/post-summary", headers=headers)
            assert r_inline.status_code == 200
            assert r_inline.json()["mode"] == "inline_edit"
            assert r_inline.json()["inline_message_id"] == "AgAAinlineMsgXYZ"
            assert mock_bot.edit_message_text.await_count == 1
    finally:
        app.dependency_overrides.clear()
