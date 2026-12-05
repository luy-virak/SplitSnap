from __future__ import annotations

import hmac
from typing import Annotated, Any

from aiogram import Bot, Dispatcher
from aiogram.types import Update
from fastapi import APIRouter, Depends, Header, HTTPException, status

from app.bot.instance import get_bot, get_dispatcher
from app.core.config import Settings, get_settings

router = APIRouter(tags=["telegram-webhook"])


def verify_webhook_secret(
    provided_secret: str | None,
    expected_secret: str,
) -> bool:
    """Constant-time validation of Telegram's `X-Telegram-Bot-Api-Secret-Token` header."""
    if not expected_secret or not provided_secret:
        return False
    return hmac.compare_digest(provided_secret, expected_secret)


def require_webhook_secret(
    settings: Annotated[Settings, Depends(get_settings)],
    secret_token: Annotated[
        str | None,
        Header(alias="X-Telegram-Bot-Api-Secret-Token"),
    ] = None,
) -> None:
    """FastAPI dependency that rejects invalid webhook secret tokens before bot initialization."""
    if not verify_webhook_secret(secret_token, settings.WEBHOOK_SECRET):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid Telegram webhook secret token",
        )


@router.post("/webhook/telegram", dependencies=[Depends(require_webhook_secret)])
async def telegram_webhook(
    payload: dict[str, Any],
    dispatcher: Annotated[Dispatcher, Depends(get_dispatcher)],
    bot: Annotated[Bot, Depends(get_bot)],
) -> dict[str, bool]:
    """Receive Telegram Bot API updates in Webhook mode."""
    update = Update.model_validate(payload, context={"bot": bot})
    await dispatcher.feed_update(bot, update)
    return {"ok": True}
