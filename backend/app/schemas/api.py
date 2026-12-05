from __future__ import annotations

from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.models.bill import BillStatus


class UserPublic(BaseModel):
    """Public profile of a Telegram user."""

    model_config = ConfigDict(from_attributes=True)

    telegram_id: int
    username: str | None = None
    first_name: str = ""
    avatar_url: str | None = None
    payment_qr_url: str | None = None


class ItemClaimResponse(BaseModel):
    """Claim entry on a bill line item."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    bill_item_id: int
    user_telegram_id: int
    share_weight: Decimal


class BillItemResponse(BaseModel):
    """Bill line item with active claims."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    bill_id: str
    name: str
    quantity: int
    unit_price_minor: int
    total_price_minor: int
    sort_order: int
    claims: list[ItemClaimResponse] = Field(default_factory=list)


class ParticipantSettlementResponse(BaseModel):
    """Computed settlement obligation and payment status for one participant."""

    user: UserPublic
    subtotal_minor: int
    tax_minor: int
    service_charge_minor: int
    discount_minor: int
    total_minor: int
    rounding_adjustment_minor: int
    is_paid: bool = False
    paid_at: datetime | None = None


class SettlementSummaryResponse(BaseModel):
    """Bill-wide settlement math totals and mismatch/unclaimed diagnostics."""

    items_sum_minor: int
    computed_grand_total_minor: int
    grand_total_minor: int
    math_mismatch_minor: int
    has_math_mismatch: bool
    claimed_subtotal_minor: int
    claimed_tax_minor: int
    claimed_service_charge_minor: int
    claimed_discount_minor: int
    claimed_total_minor: int
    unclaimed_items_minor: int
    unclaimed_total_minor: int
    unclaimed_item_ids: list[int]
    partially_claimed_item_ids: list[int]
    rounding_adjustment_minor: int


class BillDetailResponse(BaseModel):
    """Complete live bill snapshot returned by REST and WebSocket updates."""

    id: str
    host_telegram_id: int
    host: UserPublic
    merchant_name: str | None = None
    currency_code: str
    receipt_image_url: str | None = None
    subtotal_minor: int
    tax_minor: int
    service_charge_minor: int
    discount_minor: int
    grand_total_minor: int
    proportional_tax: bool
    status: BillStatus
    inline_message_id: str | None = None
    share_url: str | None = None
    created_at: datetime
    items: list[BillItemResponse]
    participants: list[ParticipantSettlementResponse]
    settlement: SettlementSummaryResponse
    math_mismatch_minor: int
    active_users: list[UserPublic] = Field(default_factory=list)
    active_count: int = 0
    ocr_from_cache: bool | None = None
    ocr_confidence_score: float | None = None


class BillSummaryResponse(BaseModel):
    """Compact bill card summary for GET /api/bills."""

    id: str
    host_telegram_id: int
    merchant_name: str | None = None
    currency_code: str
    grand_total_minor: int
    status: BillStatus
    created_at: datetime
    claimed_total_minor: int
    claimed_percentage: int
    participant_count: int
    is_host: bool


class BillUpdateRequest(BaseModel):
    """Host-only partial update payload for a bill."""

    merchant_name: str | None = None
    currency_code: str | None = Field(default=None, min_length=3, max_length=8)
    subtotal_minor: int | None = Field(default=None, ge=0)
    tax_minor: int | None = Field(default=None, ge=0)
    service_charge_minor: int | None = Field(default=None, ge=0)
    discount_minor: int | None = Field(default=None, ge=0)
    grand_total_minor: int | None = Field(default=None, ge=0)
    proportional_tax: bool | None = None
    status: BillStatus | None = None
    inline_message_id: str | None = None


class BillItemCreateRequest(BaseModel):
    """Host-only request to add a line item."""

    name: str = Field(..., min_length=1, max_length=255)
    quantity: int = Field(default=1, ge=1)
    unit_price_minor: int = Field(..., ge=0)
    total_price_minor: int | None = Field(default=None, ge=0)
    sort_order: int | None = Field(default=None, ge=0)


class BillItemUpdateRequest(BaseModel):
    """Host-only request to update a line item."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    quantity: int | None = Field(default=None, ge=1)
    unit_price_minor: int | None = Field(default=None, ge=0)
    total_price_minor: int | None = Field(default=None, ge=0)
    sort_order: int | None = Field(default=None, ge=0)


class ClaimItemRequest(BaseModel):
    """Claim toggle or explicit share_weight update.

    - `share_weight=None`: toggle claim (remove if already claimed, otherwise claim with weight 1).
    - `share_weight=0`: explicitly unclaim.
    - `share_weight>0`: set claim weight (e.g., 1 for single share or 2 for 'x2 of x3').
    """

    share_weight: Decimal | None = Field(default=None, ge=Decimal(0))


class MarkPaidRequest(BaseModel):
    """Mark a participant's settlement share as paid or unpaid."""

    user_telegram_id: int | None = None
    is_paid: bool = True


class PostSummaryResponse(BaseModel):
    """Result of posting a settlement summary back to Telegram."""

    ok: bool = True
    mode: str  # "inline_edit" | "direct_message"
    inline_message_id: str | None = None
    chat_id: int | None = None
    summary_html: str
