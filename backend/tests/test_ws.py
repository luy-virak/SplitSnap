from __future__ import annotations

import asyncio
import time
from pathlib import Path
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from starlette.websockets import WebSocketDisconnect

import app.models
from app.core.config import Settings, get_settings
from app.core.database import Base, get_db
from app.main import app
from tests.conftest import build_signed_init_data

TEST_BOT_TOKEN = "987654321:AAFakeTestTokenForWsTests"


def test_websocket_auth_presence_and_realtime_claim_broadcast(tmp_path: Path) -> None:
    db_file = tmp_path / "ws_test.sqlite3"
    db_url = f"sqlite+aiosqlite:///{db_file.as_posix()}"

    async def _init_schema() -> None:
        init_engine = create_async_engine(db_url, echo=False)
        async with init_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await init_engine.dispose()

    asyncio.run(_init_schema())

    test_settings = Settings(BOT_TOKEN=TEST_BOT_TOKEN, DEV_BYPASS_AUTH=False)

    async def override_get_db():
        engine = create_async_engine(db_url, echo=False)
        session_factory = async_sessionmaker(
            bind=engine,
            class_=AsyncSession,
            expire_on_commit=False,
            autoflush=False,
        )
        try:
            async with session_factory() as session:
                yield session
        finally:
            await engine.dispose()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    init_host = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 8001, "first_name": "HostWS", "username": "host_ws"},
        auth_date=int(time.time()) - 5,
    )
    init_guest = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 8002, "first_name": "GuestWS", "username": "guest_ws"},
        auth_date=int(time.time()) - 5,
    )

    try:
        with TestClient(app) as client:
            # Create a demo bill first
            demo_resp = client.post(
                "/api/bills/demo",
                headers={"Authorization": f"tma {init_host}"},
            )
            assert demo_resp.status_code == 201
            bill = demo_resp.json()
            bill_id = bill["id"]
            tiramisu = next(i for i in bill["items"] if i["name"] == "Matcha Tiramisu")

            # Invalid initData must be rejected with 4401
            with (
                pytest.raises(WebSocketDisconnect) as exc_info,
                client.websocket_connect(f"/ws/bills/{bill_id}?initData=bad_signature"),
            ):
                pass
            assert exc_info.value.code == 4401

            # Connect host and guest to the bill room
            with client.websocket_connect(
                f"/ws/bills/{bill_id}?initData={quote(init_host, safe='')}"
            ) as ws_host:
                msg_host_join = ws_host.receive_json()
                assert msg_host_join["event"] == "presence"
                assert msg_host_join["bill"]["active_count"] == 1

                with client.websocket_connect(
                    f"/ws/bills/{bill_id}?initData={quote(init_guest, safe='')}"
                ) as ws_guest:
                    msg_host_2 = ws_host.receive_json()
                    msg_guest_join = ws_guest.receive_json()
                    assert msg_host_2["event"] == "presence"
                    assert msg_host_2["bill"]["active_count"] == 2
                    assert msg_guest_join["bill"]["active_count"] == 2

                    # Guest claims Matcha Tiramisu via REST -> both sockets receive live update
                    claim_resp = client.post(
                        f"/api/bills/{bill_id}/items/{tiramisu['id']}/claim",
                        headers={"Authorization": f"tma {init_guest}"},
                        json={},
                    )
                    assert claim_resp.status_code == 200

                    update_host = ws_host.receive_json()
                    update_guest = ws_guest.receive_json()
                    assert update_host["event"] == "bill_update"
                    assert update_guest["event"] == "bill_update"
                    assert update_host["bill"]["active_count"] == 2
                    participant_ids = {
                        p["user"]["telegram_id"] for p in update_host["bill"]["participants"]
                    }
                    assert 8002 in participant_ids
    finally:
        app.dependency_overrides.clear()
