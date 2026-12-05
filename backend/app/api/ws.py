from __future__ import annotations

import asyncio
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, Query, WebSocket, WebSocketDisconnect
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.telegram_auth import (
    TelegramAuthError,
    TelegramUserData,
    upsert_telegram_user,
    verify_telegram_init_data,
)
from app.schemas.api import BillDetailResponse, UserPublic
from app.services.bill_service import build_bill_detail_response

logger = logging.getLogger(__name__)

router = APIRouter(tags=["websocket"])


class BillRoomManager:
    """Tracks active WebSocket connections and live user presence per bill room."""

    def __init__(self) -> None:
        self._rooms: dict[str, dict[WebSocket, UserPublic]] = {}

    def get_active_users(self, bill_id: str) -> list[UserPublic]:
        """Return deduplicated list of currently connected users in a bill room."""
        room = self._rooms.get(bill_id)
        if not room:
            return []
        unique: dict[int, UserPublic] = {}
        for user in room.values():
            unique[user.telegram_id] = user
        return list(unique.values())

    async def connect(
        self,
        bill_id: str,
        websocket: WebSocket,
        user: UserPublic,
    ) -> None:
        await websocket.accept()
        self._rooms.setdefault(bill_id, {})[websocket] = user

    def disconnect(self, bill_id: str, websocket: WebSocket) -> None:
        room = self._rooms.get(bill_id)
        if not room:
            return
        room.pop(websocket, None)
        if not room:
            self._rooms.pop(bill_id, None)

    async def broadcast_json(self, bill_id: str, payload: dict[str, object]) -> None:
        """Broadcast a JSON message to all connected sockets in a bill room."""
        room = self._rooms.get(bill_id)
        if not room:
            return
        dead_sockets: list[WebSocket] = []
        for ws in list(room.keys()):
            try:
                await ws.send_json(payload)
            except (WebSocketDisconnect, RuntimeError):
                dead_sockets.append(ws)
        for ws in dead_sockets:
            self.disconnect(bill_id, ws)

    async def broadcast_bill_snapshot(
        self,
        bill_id: str,
        snapshot: BillDetailResponse,
        *,
        event: str = "bill_update",
    ) -> None:
        """Broadcast a full BillDetailResponse snapshot with live presence metadata."""
        active_users = self.get_active_users(bill_id)
        enriched = snapshot.model_copy(
            update={
                "active_users": active_users,
                "active_count": len(active_users),
            }
        )
        await self.broadcast_json(
            bill_id,
            {
                "event": event,
                "bill": enriched.model_dump(mode="json"),
            },
        )


ws_manager = BillRoomManager()


@router.websocket("/ws/bills/{bill_id}")
async def bill_websocket(
    websocket: WebSocket,
    bill_id: str,
    db: Annotated[AsyncSession, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
    init_data: Annotated[str | None, Query(alias="initData")] = None,
    dev_user_id: Annotated[int | None, Query(alias="devUserId")] = None,
) -> None:
    """Real-time multiplayer WebSocket room for a bill.

    Authenticates via `?initData=<raw Telegram initData>` (HMAC-SHA-256) or
    `?devUserId=<id>` strictly when `DEV_BYPASS_AUTH=true`.
    """
    if settings.DEV_BYPASS_AUTH and dev_user_id is not None:
        tg_user = TelegramUserData(
            id=dev_user_id,
            first_name=f"DevUser{dev_user_id}",
        )
    elif init_data:
        try:
            tg_user = verify_telegram_init_data(init_data, settings.BOT_TOKEN)
        except TelegramAuthError as exc:
            await websocket.close(code=4401, reason=str(exc))
            return
    else:
        await websocket.close(code=4401, reason="Missing initData")
        return

    user = await upsert_telegram_user(db, tg_user)
    user_public = UserPublic.model_validate(user)

    snapshot = await build_bill_detail_response(db, bill_id)
    if snapshot is None:
        await websocket.close(code=4404, reason="Bill not found")
        return

    await ws_manager.connect(bill_id, websocket, user_public)
    active_users = ws_manager.get_active_users(bill_id)
    initial_payload = {
        "event": "presence",
        "bill": snapshot.model_copy(
            update={"active_users": active_users, "active_count": len(active_users)}
        ).model_dump(mode="json"),
    }
    await websocket.send_json(initial_payload)

    # Notify other connected peers in the background so a slow peer never blocks handshake
    other_peers = [ws for ws in ws_manager._rooms.get(bill_id, {}) if ws is not websocket]
    if other_peers:
        async def _notify_peers() -> None:
            for peer in other_peers:
                try:
                    await peer.send_json(initial_payload)
                except (WebSocketDisconnect, RuntimeError):
                    ws_manager.disconnect(bill_id, peer)

        asyncio.create_task(_notify_peers())

    try:
        while True:
            message = await websocket.receive_text()
            if message.strip().lower() == "ping":
                await websocket.send_json({"event": "pong"})
    except WebSocketDisconnect:
        ws_manager.disconnect(bill_id, websocket)
        if ws_manager.get_active_users(bill_id):
            remaining_snapshot = await build_bill_detail_response(db, bill_id)
            if remaining_snapshot is not None:
                asyncio.create_task(
                    ws_manager.broadcast_bill_snapshot(
                        bill_id,
                        remaining_snapshot,
                        event="presence",
                    )
                )
