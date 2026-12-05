from __future__ import annotations

import time

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.core.telegram_auth import (
    MAX_AUTH_AGE_SECONDS,
    TelegramAuthError,
    verify_telegram_init_data,
)
from app.main import app
from app.models.user import User
from tests.conftest import build_signed_init_data

TEST_BOT_TOKEN = "987654321:AAFakeTestTokenForUnitTestsOnly"


def test_verify_init_data_valid() -> None:
    now = 1_750_000_000
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {
            "id": 10001,
            "first_name": "Sokha",
            "username": "sokha_dev",
            "photo_url": "https://t.me/i/userpic/sokha.jpg",
        },
        auth_date=now - 60,
    )

    user = verify_telegram_init_data(init_data, TEST_BOT_TOKEN, now=now)
    assert user.id == 10001
    assert user.first_name == "Sokha"
    assert user.username == "sokha_dev"
    assert user.photo_url == "https://t.me/i/userpic/sokha.jpg"


def test_verify_init_data_rejects_tampered_payload() -> None:
    now = 1_750_000_000
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 10001, "first_name": "Sokha", "username": "sokha_dev"},
        auth_date=now - 30,
    )
    tampered = init_data.replace("10001", "99999")

    with pytest.raises(TelegramAuthError, match="Invalid initData signature"):
        verify_telegram_init_data(tampered, TEST_BOT_TOKEN, now=now)


def test_verify_init_data_rejects_wrong_bot_token() -> None:
    now = 1_750_000_000
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 10001, "first_name": "Sokha"},
        auth_date=now - 30,
    )

    with pytest.raises(TelegramAuthError, match="Invalid initData signature"):
        verify_telegram_init_data(init_data, "111111111:WrongToken", now=now)


def test_verify_init_data_rejects_expired_auth_date() -> None:
    now = 1_750_000_000
    expired_auth_date = now - MAX_AUTH_AGE_SECONDS - 1
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 10001, "first_name": "Sokha"},
        auth_date=expired_auth_date,
    )

    with pytest.raises(TelegramAuthError, match="Expired initData auth_date"):
        verify_telegram_init_data(init_data, TEST_BOT_TOKEN, now=now)


def test_verify_init_data_rejects_future_auth_date() -> None:
    now = 1_750_000_000
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": 10001, "first_name": "Sokha"},
        auth_date=now + 300,
    )

    with pytest.raises(TelegramAuthError, match="future"):
        verify_telegram_init_data(init_data, TEST_BOT_TOKEN, now=now)


def test_verify_init_data_rejects_missing_hash() -> None:
    with pytest.raises(TelegramAuthError, match="Missing hash"):
        verify_telegram_init_data("auth_date=1750000000&user=%7B%22id%22%3A1%7D", TEST_BOT_TOKEN)


@pytest.mark.asyncio
async def test_get_current_user_upserts_and_returns_user(db_session: AsyncSession) -> None:
    test_settings = Settings(BOT_TOKEN=TEST_BOT_TOKEN, DEV_BYPASS_AUTH=False)

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # First request creates user
            init_data_1 = build_signed_init_data(
                TEST_BOT_TOKEN,
                {"id": 424242, "first_name": "Alex", "username": "alex_old"},
                auth_date=int(time.time()) - 10,
            )
            resp1 = await client.get("/api/me", headers={"Authorization": f"tma {init_data_1}"})
            assert resp1.status_code == 200
            assert resp1.json()["telegram_id"] == 424242
            assert resp1.json()["username"] == "alex_old"

            # Second request updates existing user (upsert)
            init_data_2 = build_signed_init_data(
                TEST_BOT_TOKEN,
                {"id": 424242, "first_name": "Alexander", "username": "alex_new"},
                auth_date=int(time.time()) - 5,
            )
            resp2 = await client.get("/api/me", headers={"Authorization": f"tma {init_data_2}"})
            assert resp2.status_code == 200
            assert resp2.json()["username"] == "alex_new"
            assert resp2.json()["first_name"] == "Alexander"

            db_user = await db_session.get(User, 424242)
            assert db_user is not None
            assert db_user.username == "alex_new"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_dev_bypass_auth_strictly_enforced(db_session: AsyncSession) -> None:
    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db

    try:
        transport = ASGITransport(app=app)

        # Disabled by default -> X-Dev-User-Id must NOT authenticate
        app.dependency_overrides[get_settings] = lambda: Settings(
            BOT_TOKEN=TEST_BOT_TOKEN,
            DEV_BYPASS_AUTH=False,
        )
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp_denied = await client.get("/api/me", headers={"X-Dev-User-Id": "777"})
            assert resp_denied.status_code == 401

        # Explicitly enabled -> X-Dev-User-Id authenticates and upserts dev user
        app.dependency_overrides[get_settings] = lambda: Settings(
            BOT_TOKEN=TEST_BOT_TOKEN,
            DEV_BYPASS_AUTH=True,
        )
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp_allowed = await client.get(
                "/api/me",
                headers={"X-Dev-User-Id": "777", "X-Dev-Username": "local_tester"},
            )
            assert resp_allowed.status_code == 200
            assert resp_allowed.json()["telegram_id"] == 777
            assert resp_allowed.json()["username"] == "local_tester"
    finally:
        app.dependency_overrides.clear()
