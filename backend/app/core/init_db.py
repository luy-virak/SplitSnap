"""Initialize database tables idempotently (used on first container boot)."""

from __future__ import annotations

import asyncio

import app.models  # noqa: F401
from app.core.database import Base, get_engine


async def init_db() -> None:
    engine = get_engine()
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(init_db())
