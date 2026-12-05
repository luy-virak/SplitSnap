from __future__ import annotations

from aiogram import Bot, Dispatcher
from aiogram.client.default import DefaultBotProperties
from aiogram.enums import ParseMode

from app.bot.handlers import router as bot_router
from app.core.config import get_settings

_bot: Bot | None = None
_dispatcher: Dispatcher | None = None


def get_dispatcher() -> Dispatcher:
    """Return the singleton aiogram Dispatcher with SplitSnap handlers attached."""
    global _dispatcher
    if _dispatcher is None:
        dp = Dispatcher()
        dp.include_router(bot_router)
        _dispatcher = dp
    return _dispatcher


def get_bot() -> Bot:
    """Lazily create and return the singleton aiogram Bot instance."""
    global _bot
    if _bot is None:
        settings = get_settings()
        if not settings.BOT_TOKEN:
            raise RuntimeError("BOT_TOKEN must be configured to initialize the Telegram Bot")
        _bot = Bot(
            token=settings.BOT_TOKEN,
            default=DefaultBotProperties(parse_mode=ParseMode.HTML),
        )
    return _bot


async def close_bot() -> None:
    """Close the Bot's underlying HTTP session gracefully on app shutdown."""
    global _bot
    if _bot is not None:
        await _bot.session.close()
        _bot = None
