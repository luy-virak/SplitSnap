from __future__ import annotations

from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bill import Bill, BillItem, BillStatus, ItemClaim
from app.models.user import User

# Deterministic synthetic IDs for zero-cost Demo Mode simulated friends
DEMO_FRIENDS: tuple[dict[str, object], ...] = (
    {"telegram_id": 9_000_000_001, "username": "alex_demo", "first_name": "Alex"},
    {"telegram_id": 9_000_000_002, "username": "maya_demo", "first_name": "Maya"},
    {"telegram_id": 9_000_000_003, "username": "dara_demo", "first_name": "Dara"},
)

# Sora Kitchen & Grill:
# Subtotal = $79.50 (7950)
# 10% Service Charge = $7.95 (795)
# 10% Tax = $7.95 (795)
# Grand Total = $95.40 (9540)
DEMO_ITEMS: tuple[dict[str, object], ...] = (
    {
        "name": "Wagyu Beef Tataki",
        "quantity": 1,
        "unit_price_minor": 1850,
        "total_price_minor": 1850,
        "claims": [(9_000_000_001, Decimal(1)), (9_000_000_002, Decimal(1))],
    },
    {
        "name": "Truffle Edamame",
        "quantity": 1,
        "unit_price_minor": 800,
        "total_price_minor": 800,
        "claims": [
            (9_000_000_001, Decimal(1)),
            (9_000_000_002, Decimal(1)),
            (9_000_000_003, Decimal(1)),
        ],
    },
    {
        "name": "Sapporo Draft Beer",
        "quantity": 3,
        "unit_price_minor": 600,
        "total_price_minor": 1800,
        "claims": [(9_000_000_001, Decimal(1)), (9_000_000_003, Decimal(1))],
    },
    {
        "name": "Salmon Sashimi Platter",
        "quantity": 1,
        "unit_price_minor": 1600,
        "total_price_minor": 1600,
        "claims": [(9_000_000_002, Decimal(1))],
    },
    {
        "name": "Spicy Tuna Roll",
        "quantity": 2,
        "unit_price_minor": 550,
        "total_price_minor": 1100,
        "claims": [],
    },
    {
        "name": "Matcha Tiramisu",
        "quantity": 1,
        "unit_price_minor": 800,
        "total_price_minor": 800,
        "claims": [],
    },
)


async def _ensure_demo_friends(db: AsyncSession) -> None:
    """Upsert the 3 simulated demo friends so FK constraints are satisfied."""
    for friend_data in DEMO_FRIENDS:
        tg_id = int(friend_data["telegram_id"])
        existing = await db.get(User, tg_id)
        if existing is None:
            db.add(
                User(
                    telegram_id=tg_id,
                    username=str(friend_data["username"]),
                    first_name=str(friend_data["first_name"]),
                )
            )
    await db.flush()


async def create_demo_bill(db: AsyncSession, host: User) -> Bill:
    """Create a fresh interactive 'Sora Kitchen & Grill' ($95.40) demo bill at $0 AI cost."""
    await _ensure_demo_friends(db)

    bill = Bill(
        host_telegram_id=host.telegram_id,
        merchant_name="Sora Kitchen & Grill",
        currency_code="USD",
        receipt_image_url=None,
        subtotal_minor=7950,
        tax_minor=795,
        service_charge_minor=795,
        discount_minor=0,
        grand_total_minor=9540,
        proportional_tax=True,
        status=BillStatus.CLAIMING,
    )
    db.add(bill)
    await db.flush()

    for idx, item_spec in enumerate(DEMO_ITEMS):
        item = BillItem(
            bill_id=bill.id,
            name=str(item_spec["name"]),
            quantity=int(item_spec["quantity"]),
            unit_price_minor=int(item_spec["unit_price_minor"]),
            total_price_minor=int(item_spec["total_price_minor"]),
            sort_order=idx,
        )
        db.add(item)
        await db.flush()

        for user_id, weight in item_spec["claims"]:  # type: ignore[union-attr]
            db.add(
                ItemClaim(
                    bill_item_id=item.id,
                    user_telegram_id=int(user_id),
                    share_weight=weight,
                )
            )

    await db.commit()
    await db.refresh(bill)
    return bill
