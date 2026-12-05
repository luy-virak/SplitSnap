from __future__ import annotations

import hashlib
import hmac
import json
import time
from typing import Annotated
from urllib.parse import parse_qsl

from fastapi import Depends, Header, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.models.user import User

MAX_AUTH_AGE_SECONDS = 86_400  # 24 hours
MAX_FUTURE_SKEW_SECONDS = 60  # Allow small clock skew


class TelegramAuthError(Exception):
    """Raised when Telegram WebApp initData validation fails."""


class TelegramUserData(BaseModel):
    """Verified Telegram user payload extracted from initData."""

    id: int = Field(..., description="Telegram user ID")
    first_name: str = ""
    last_name: str | None = None
    username: str | None = None
    photo_url: str | None = None


def verify_telegram_init_data(
    init_data: str,
    bot_token: str,
    *,
    max_age_seconds: int = MAX_AUTH_AGE_SECONDS,
    now: int | None = None,
) -> TelegramUserData:
    """Verify Telegram Mini App `initData` using Telegram's official WebAppData HMAC-SHA-256 spec.

    Algorithm:
    1. Parse query-string key/value pairs and extract `hash`.
    2. Sort remaining pairs alphabetically by key and join with `\\n` as `key=value`.
    3. Compute `secret_key = HMAC_SHA256(key=b"WebAppData", msg=bot_token)`.
    4. Compute `expected_hash = HMAC_SHA256(key=secret_key, msg=data_check_string).hexdigest()`.
    5. Constant-time compare `expected_hash` with received `hash`.
    6. Enforce `auth_date` freshness (<= 24 hours old by default).
    7. Parse and validate the `user` JSON object.
    """
    if not bot_token:
        raise TelegramAuthError("BOT_TOKEN is not configured")
    if not init_data or not init_data.strip():
        raise TelegramAuthError("Missing Telegram initData")

    pairs = parse_qsl(init_data, keep_blank_values=True)
    if not pairs:
        raise TelegramAuthError("Malformed Telegram initData")

    data_map: dict[str, str] = {}
    received_hash: str | None = None
    for key, value in pairs:
        if key == "hash":
            received_hash = value
        else:
            data_map[key] = value

    if not received_hash:
        raise TelegramAuthError("Missing hash in initData")

    data_check_string = "\n".join(f"{k}={v}" for k, v in sorted(data_map.items()))
    secret_key = hmac.new(
        b"WebAppData",
        bot_token.encode("utf-8"),
        hashlib.sha256,
    ).digest()
    expected_hash = hmac.new(
        secret_key,
        data_check_string.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(expected_hash, received_hash):
        raise TelegramAuthError("Invalid initData signature")

    raw_auth_date = data_map.get("auth_date")
    if not raw_auth_date:
        raise TelegramAuthError("Missing auth_date in initData")

    try:
        auth_date = int(raw_auth_date)
    except ValueError as exc:
        raise TelegramAuthError("Invalid auth_date in initData") from exc

    current_ts = int(time.time()) if now is None else now
    if current_ts - auth_date > max_age_seconds:
        raise TelegramAuthError("Expired initData auth_date")
    if auth_date - current_ts > MAX_FUTURE_SKEW_SECONDS:
        raise TelegramAuthError("auth_date is in the future")

    raw_user = data_map.get("user")
    if not raw_user:
        raise TelegramAuthError("Missing user payload in initData")

    try:
        user_payload = json.loads(raw_user)
        return TelegramUserData.model_validate(user_payload)
    except Exception as exc:
        raise TelegramAuthError("Invalid user JSON in initData") from exc


async def upsert_telegram_user(db: AsyncSession, tg_user: TelegramUserData) -> User:
    """Insert or update a Telegram user record and return the persisted User."""
    user = await db.get(User, tg_user.id)
    if user is None:
        user = User(
            telegram_id=tg_user.id,
            username=tg_user.username,
            first_name=tg_user.first_name or "",
            avatar_url=tg_user.photo_url,
        )
        db.add(user)
    else:
        user.username = tg_user.username
        user.first_name = tg_user.first_name or user.first_name
        if tg_user.photo_url is not None:
            user.avatar_url = tg_user.photo_url

    await db.commit()
    await db.refresh(user)
    return user


async def get_current_user(
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: Annotated[str | None, Header()] = None,
    x_dev_user_id: Annotated[int | None, Header(alias="X-Dev-User-Id")] = None,
    x_dev_username: Annotated[str | None, Header(alias="X-Dev-Username")] = None,
    x_dev_first_name: Annotated[str | None, Header(alias="X-Dev-First-Name")] = None,
) -> User:
    """FastAPI dependency that authenticates a Telegram Mini App user via `Authorization: tma <initData>`.

    When `DEV_BYPASS_AUTH=true` is explicitly enabled in settings, accepts an `X-Dev-User-Id`
    header for local development and automated tests.
    """
    if settings.DEV_BYPASS_AUTH and x_dev_user_id is not None:
        dev_user = TelegramUserData(
            id=x_dev_user_id,
            username=x_dev_username,
            first_name=x_dev_first_name or f"DevUser{x_dev_user_id}",
        )
        return await upsert_telegram_user(db, dev_user)

    if not authorization:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Authorization header",
        )

    scheme, _, credentials = authorization.partition(" ")
    if scheme.lower() != "tma" or not credentials.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authorization header must use format: tma <initData>",
        )

    try:
        tg_user = verify_telegram_init_data(
            credentials.strip(),
            settings.BOT_TOKEN,
        )
    except TelegramAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
        ) from exc

    return await upsert_telegram_user(db, tg_user)
