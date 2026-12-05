from __future__ import annotations

import enum
from datetime import UTC, datetime
from decimal import Decimal
from typing import TYPE_CHECKING

from nanoid import generate as generate_nanoid
from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy import (
    Enum as SAEnum,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.user import User

_BILL_ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_"
_BILL_ID_SIZE = 12


def generate_bill_id() -> str:
    """Generate a short URL-safe nanoid for bill links."""
    return generate_nanoid(_BILL_ID_ALPHABET, _BILL_ID_SIZE)


class BillStatus(str, enum.Enum):
    """Lifecycle status of a SplitSnap bill."""

    DRAFT = "draft"
    CLAIMING = "claiming"
    SETTLED = "settled"


class Bill(Base):
    """A scanned receipt / group bill using integer minor units for all monetary values."""

    __tablename__ = "bills"

    id: Mapped[str] = mapped_column(
        String(32),
        primary_key=True,
        default=generate_bill_id,
    )
    host_telegram_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.telegram_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    merchant_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    currency_code: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    receipt_image_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)

    # All monetary fields are stored as integer minor units (e.g., cents or riel)
    subtotal_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    tax_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    service_charge_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    discount_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    grand_total_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)

    proportional_tax: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    status: Mapped[BillStatus] = mapped_column(
        SAEnum(
            BillStatus,
            name="bill_status",
            values_callable=lambda enum_cls: [member.value for member in enum_cls],
        ),
        nullable=False,
        default=BillStatus.DRAFT,
    )
    inline_message_id: Mapped[str | None] = mapped_column(String(128), nullable=True, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC),
        server_default=func.now(),
    )

    host: Mapped[User] = relationship(back_populates="hosted_bills")
    items: Mapped[list[BillItem]] = relationship(
        back_populates="bill",
        cascade="all, delete-orphan",
        order_by="BillItem.sort_order",
    )
    settlements: Mapped[list[BillSettlement]] = relationship(
        back_populates="bill",
        cascade="all, delete-orphan",
    )


class BillItem(Base):
    """Individual line item on a bill."""

    __tablename__ = "bill_items"
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_bill_items_quantity_positive"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bill_id: Mapped[str] = mapped_column(
        String(32),
        ForeignKey("bills.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    unit_price_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    total_price_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    bill: Mapped[Bill] = relationship(back_populates="items")
    claims: Mapped[list[ItemClaim]] = relationship(
        back_populates="bill_item",
        cascade="all, delete-orphan",
    )


class ItemClaim(Base):
    """A user's claim on a bill item with a Decimal share weight."""

    __tablename__ = "item_claims"
    __table_args__ = (
        UniqueConstraint("bill_item_id", "user_telegram_id", name="uq_item_claims_item_user"),
        CheckConstraint("share_weight > 0", name="ck_item_claims_share_weight_positive"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bill_item_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("bill_items.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_telegram_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.telegram_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    share_weight: Mapped[Decimal] = mapped_column(
        Numeric(10, 4),
        nullable=False,
        default=Decimal(1),
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC),
        server_default=func.now(),
    )

    bill_item: Mapped[BillItem] = relationship(back_populates="claims")
    user: Mapped[User] = relationship(back_populates="claims")


class BillSettlement(Base):
    """Per-user settlement obligation and payment status for a bill."""

    __tablename__ = "bill_settlements"

    bill_id: Mapped[str] = mapped_column(
        String(32),
        ForeignKey("bills.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_telegram_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey("users.telegram_id", ondelete="CASCADE"),
        primary_key=True,
    )
    amount_minor: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    is_paid: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    bill: Mapped[Bill] = relationship(back_populates="settlements")
    user: Mapped[User] = relationship(back_populates="settlements")
