from __future__ import annotations

from decimal import Decimal

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models import Bill, BillItem, BillSettlement, BillStatus, ItemClaim, User


@pytest.mark.asyncio
async def test_models_roundtrip_and_relationships(db_session: AsyncSession) -> None:
    host = User(telegram_id=1001, username="host_user", first_name="Host")
    guest = User(telegram_id=1002, username="guest_user", first_name="Guest")
    db_session.add_all([host, guest])
    await db_session.flush()

    bill = Bill(
        host_telegram_id=host.telegram_id,
        merchant_name="Brown Coffee",
        currency_code="USD",
        subtotal_minor=1000,
        tax_minor=100,
        service_charge_minor=0,
        discount_minor=50,
        grand_total_minor=1050,
        proportional_tax=True,
        status=BillStatus.CLAIMING,
    )
    db_session.add(bill)
    await db_session.flush()

    assert len(bill.id) == 12

    item = BillItem(
        bill_id=bill.id,
        name="Iced Latte",
        quantity=2,
        unit_price_minor=500,
        total_price_minor=1000,
        sort_order=0,
    )
    db_session.add(item)
    await db_session.flush()

    claim = ItemClaim(
        bill_item_id=item.id,
        user_telegram_id=guest.telegram_id,
        share_weight=Decimal(1),
    )
    settlement = BillSettlement(
        bill_id=bill.id,
        user_telegram_id=guest.telegram_id,
        amount_minor=525,
        is_paid=False,
    )
    db_session.add_all([claim, settlement])
    await db_session.commit()

    stmt = (
        select(Bill)
        .where(Bill.id == bill.id)
        .options(
            selectinload(Bill.items).selectinload(BillItem.claims),
            selectinload(Bill.settlements),
        )
    )
    loaded = (await db_session.execute(stmt)).scalar_one()

    assert loaded.merchant_name == "Brown Coffee"
    assert loaded.status == BillStatus.CLAIMING
    assert loaded.grand_total_minor == 1050
    assert len(loaded.items) == 1
    assert loaded.items[0].claims[0].share_weight == Decimal("1.0000")
    assert loaded.settlements[0].amount_minor == 525
    assert loaded.settlements[0].is_paid is False


def test_normalize_async_database_url_for_cloud_providers() -> None:
    from app.core.database import normalize_async_database_url

    assert (
        normalize_async_database_url("postgres://u:p@host:5432/db?sslmode=require&pgbouncer=true")
        == "postgresql+asyncpg://u:p@host:5432/db?ssl=require"
    )
    assert (
        normalize_async_database_url("postgresql://u:p@host:5432/db")
        == "postgresql+asyncpg://u:p@host:5432/db"
    )
    assert (
        normalize_async_database_url("sqlite+aiosqlite:///:memory:")
        == "sqlite+aiosqlite:///:memory:"
    )
