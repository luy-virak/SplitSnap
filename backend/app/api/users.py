from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.telegram_auth import get_current_user
from app.models.user import User
from app.schemas.api import UserPublic
from app.services.storage import ALLOWED_IMAGE_CONTENT_TYPES, StorageBackend, get_storage

router = APIRouter(prefix="/api", tags=["users"])

MAX_QR_BYTES = 5 * 1024 * 1024  # 5 MB


@router.get("/me", response_model=UserPublic)
async def get_me(
    current_user: Annotated[User, Depends(get_current_user)],
) -> UserPublic:
    """Return the authenticated Telegram user profile."""
    return UserPublic.model_validate(current_user)


@router.post("/me/payment-qr", response_model=UserPublic)
async def upload_payment_qr(
    file: Annotated[UploadFile, File(...)],
    current_user: Annotated[User, Depends(get_current_user)],
    db: Annotated[AsyncSession, Depends(get_db)],
    storage: Annotated[StorageBackend, Depends(get_storage)],
) -> UserPublic:
    """Upload and save the host's bank / KHQR payment image."""
    content_type = (file.content_type or "").lower()
    if content_type not in ALLOWED_IMAGE_CONTENT_TYPES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported image type. Upload JPEG, PNG, or WebP.",
        )

    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )
    if len(raw_bytes) > MAX_QR_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Payment QR image exceeds 5 MB limit.",
        )

    qr_url = await storage.save_image(
        raw_bytes,
        folder="payment_qr",
        content_type=content_type,
    )
    current_user.payment_qr_url = qr_url
    await db.commit()
    await db.refresh(current_user)
    return UserPublic.model_validate(current_user)
