from __future__ import annotations

from datetime import date
from typing import TYPE_CHECKING

from sqlalchemy import BigInteger, Date, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base

if TYPE_CHECKING:
    from app.models.bill import Bill, BillSettlement, ItemClaim


class User(Base):
    """Telegram user participating in SplitSnap bills."""

    __tablename__ = "users"

    telegram_id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    username: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    first_name: Mapped[str] = mapped_column(String(128), nullable=False, default="")
    avatar_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    payment_qr_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    daily_scan_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_scan_date: Mapped[date | None] = mapped_column(Date, nullable=True)

    hosted_bills: Mapped[list[Bill]] = relationship(
        back_populates="host",
        cascade="all, delete-orphan",
    )
    claims: Mapped[list[ItemClaim]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
    settlements: Mapped[list[BillSettlement]] = relationship(
        back_populates="user",
        cascade="all, delete-orphan",
    )
