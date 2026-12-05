from __future__ import annotations

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api.bills import router as bills_router
from app.api.users import router as users_router
from app.api.ws import router as ws_router
from app.bot.instance import close_bot
from app.bot.webhook import router as telegram_webhook_router
from app.services.storage import get_storage


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage application startup and graceful Telegram bot session shutdown."""
    yield
    await close_bot()


app = FastAPI(
    title="SplitSnap API",
    version="0.3.0",
    description=(
        "Backend API & Telegram Bot webhook for SplitSnap — "
        "inline group bill-splitting with Vision OCR and real-time multiplayer sync"
    ),
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

storage = get_storage()
app.mount("/uploads", StaticFiles(directory=str(storage.base_dir)), name="uploads")

app.include_router(users_router)
app.include_router(bills_router)
app.include_router(ws_router)
app.include_router(telegram_webhook_router)


@app.get("/health", tags=["health"])
async def health_check() -> dict[str, str]:
    """Simple liveness endpoint."""
    return {"status": "ok"}
