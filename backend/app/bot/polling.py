"""Standalone Telegram Bot polling runner for local development without a tunnel.

Usage:
    cd backend
    python -m app.bot.polling
"""

from __future__ import annotations

import asyncio
import logging

from app.bot.instance import close_bot, get_bot, get_dispatcher

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)


async def main() -> None:
    bot = get_bot()
    dispatcher = get_dispatcher()
    logger.info("Starting SplitSnap Telegram Bot in polling mode...")
    try:
        await bot.delete_webhook(drop_pending_updates=False)
        await dispatcher.start_polling(bot)
    finally:
        await close_bot()


if __name__ == "__main__":
    asyncio.run(main())
