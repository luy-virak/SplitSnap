from __future__ import annotations

import time
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.database import get_db
from app.main import app
from app.services.ocr import OCRLineItem, OCRReceiptResult, OCRService, get_ocr_service
from app.services.storage import LocalStorageBackend, get_storage
from tests.conftest import build_signed_init_data
from tests.test_ocr import make_test_image_bytes

TEST_BOT_TOKEN = "987654321:AAFakeTestTokenForApiTests"


def _auth_header(user_id: int, first_name: str, username: str) -> dict[str, str]:
    init_data = build_signed_init_data(
        TEST_BOT_TOKEN,
        {"id": user_id, "first_name": first_name, "username": username},
        auth_date=int(time.time()) - 5,
    )
    return {"Authorization": f"tma {init_data}"}


@pytest.fixture
def api_overrides(db_session: AsyncSession, tmp_path: Path):
    test_settings = Settings(
        BOT_TOKEN=TEST_BOT_TOKEN,
        GEMINI_API_KEY="fake-gemini-key",
        DAILY_SCAN_LIMIT=2,
        DEV_BYPASS_AUTH=False,
    )
    test_storage = LocalStorageBackend(base_dir=tmp_path / "uploads")
    test_ocr = OCRService(settings=test_settings)

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_storage] = lambda: test_storage
    app.dependency_overrides[get_ocr_service] = lambda: test_ocr

    yield test_ocr, test_storage

    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_payment_qr_upload_and_profile(api_overrides) -> None:
    headers = _auth_header(1001, "HostUser", "host_u")
    qr_bytes = make_test_image_bytes(300, 300, fmt="PNG")

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/me/payment-qr",
            headers=headers,
            files={"file": ("khqr.png", qr_bytes, "image/png")},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["payment_qr_url"].startswith("/uploads/payment_qr/")

        me_resp = await client.get("/api/me", headers=headers)
        assert me_resp.status_code == 200
        assert me_resp.json()["payment_qr_url"] == data["payment_qr_url"]


@pytest.mark.asyncio
async def test_demo_bill_flow_claim_edit_and_mark_paid(api_overrides) -> None:
    host_headers = _auth_header(2001, "Recruiter", "recruiter_host")
    guest_headers = _auth_header(2002, "Friend", "friend_guest")

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Create zero-cost demo bill
        demo_resp = await client.post("/api/bills/demo", headers=host_headers)
        assert demo_resp.status_code == 201
        bill = demo_resp.json()
        bill_id = bill["id"]

        assert bill["merchant_name"] == "Sora Kitchen & Grill"
        assert bill["grand_total_minor"] == 9540
        assert bill["math_mismatch_minor"] == 0
        assert len(bill["items"]) == 6
        assert len(bill["participants"]) == 3  # Alex, Maya, Dara
        assert len(bill["settlement"]["unclaimed_item_ids"]) == 2

        # 2. List bills as host
        list_resp = await client.get("/api/bills", headers=host_headers)
        assert list_resp.status_code == 200
        assert len(list_resp.json()) == 1
        assert list_resp.json()[0]["id"] == bill_id
        assert list_resp.json()[0]["is_host"] is True

        # 3. Non-host cannot edit bill
        forbidden_patch = await client.patch(
            f"/api/bills/{bill_id}",
            headers=guest_headers,
            json={"merchant_name": "Hacked"},
        )
        assert forbidden_patch.status_code == 403

        # 4. Guest claims an unclaimed item (Matcha Tiramisu)
        tiramisu = next(i for i in bill["items"] if i["name"] == "Matcha Tiramisu")
        claim_resp = await client.post(
            f"/api/bills/{bill_id}/items/{tiramisu['id']}/claim",
            headers=guest_headers,
            json={},
        )
        assert claim_resp.status_code == 200
        claimed_bill = claim_resp.json()
        assert len(claimed_bill["participants"]) == 4

        # 5. Guest sets multi-quantity claim on Spicy Tuna Roll (x2)
        tuna_roll = next(i for i in bill["items"] if i["name"] == "Spicy Tuna Roll")
        multi_resp = await client.post(
            f"/api/bills/{bill_id}/items/{tuna_roll['id']}/claim",
            headers=guest_headers,
            json={"share_weight": "2"},
        )
        assert multi_resp.status_code == 200
        assert multi_resp.json()["settlement"]["unclaimed_item_ids"] == []

        # 6. Guest marks their own share as paid
        paid_resp = await client.post(
            f"/api/bills/{bill_id}/settlements/mark-paid",
            headers=guest_headers,
            json={"is_paid": True},
        )
        assert paid_resp.status_code == 200
        guest_part = next(
            p for p in paid_resp.json()["participants"] if p["user"]["telegram_id"] == 2002
        )
        assert guest_part["is_paid"] is True
        assert guest_part["paid_at"] is not None

        # 7. Host adds, edits, and deletes a line item
        add_resp = await client.post(
            f"/api/bills/{bill_id}/items",
            headers=host_headers,
            json={"name": "Sparkling Water", "quantity": 1, "unit_price_minor": 300},
        )
        assert add_resp.status_code == 201
        water = next(i for i in add_resp.json()["items"] if i["name"] == "Sparkling Water")

        edit_resp = await client.patch(
            f"/api/bills/{bill_id}/items/{water['id']}",
            headers=host_headers,
            json={"quantity": 2, "unit_price_minor": 350},
        )
        assert edit_resp.status_code == 200
        edited_water = next(i for i in edit_resp.json()["items"] if i["id"] == water["id"])
        assert edited_water["total_price_minor"] == 700

        del_resp = await client.delete(
            f"/api/bills/{bill_id}/items/{water['id']}",
            headers=host_headers,
        )
        assert del_resp.status_code == 200
        assert all(i["id"] != water["id"] for i in del_resp.json()["items"])

        # 8. Host transitions bill to settled
        settle_resp = await client.patch(
            f"/api/bills/{bill_id}",
            headers=host_headers,
            json={"status": "settled"},
        )
        assert settle_resp.status_code == 200
        assert settle_resp.json()["status"] == "settled"


@pytest.mark.asyncio
async def test_scan_endpoint_with_mocked_ocr_cache_and_quota(api_overrides) -> None:
    test_ocr, _ = api_overrides
    headers = _auth_header(3001, "Scanner", "scanner_u")

    mock_result = OCRReceiptResult(
        merchant_name="Malis Restaurant",
        currency_code="USD",
        items=[
            OCRLineItem(name="Fish Amok", quantity=1, unit_price_minor=1200, total_price_minor=1200),
            OCRLineItem(name="Beef Lok Lak", quantity=1, unit_price_minor=1400, total_price_minor=1400),
        ],
        subtotal_minor=2600,
        tax_minor=260,
        service_charge_minor=0,
        discount_minor=0,
        grand_total_minor=2860,
        confidence_score=0.94,
    )

    img1 = make_test_image_bytes(600, 800, fmt="JPEG", color=(100, 100, 100))
    img2 = make_test_image_bytes(600, 800, fmt="JPEG", color=(150, 150, 150))
    img3 = make_test_image_bytes(600, 800, fmt="JPEG", color=(200, 200, 200))

    transport = ASGITransport(app=app)
    with patch.object(test_ocr, "_call_gemini", new=AsyncMock(return_value=mock_result)):
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # First upload -> live OCR
            r1 = await client.post(
                "/api/bills/scan",
                headers=headers,
                files={"file": ("receipt1.jpg", img1, "image/jpeg")},
            )
            assert r1.status_code == 201
            assert r1.json()["merchant_name"] == "Malis Restaurant"
            assert r1.json()["status"] == "draft"
            assert r1.json()["ocr_from_cache"] is False
            assert r1.json()["receipt_image_url"].startswith("/uploads/receipts/")

            # Duplicate upload -> cache hit (does not consume quota)
            r1_dup = await client.post(
                "/api/bills/scan",
                headers=headers,
                files={"file": ("receipt1_copy.jpg", img1, "image/jpeg")},
            )
            assert r1_dup.status_code == 201
            assert r1_dup.json()["ocr_from_cache"] is True

            # Second unique upload -> hits daily limit (2)
            r2 = await client.post(
                "/api/bills/scan",
                headers=headers,
                files={"file": ("receipt2.jpg", img2, "image/jpeg")},
            )
            assert r2.status_code == 201

            # Third unique upload -> 429 Too Many Requests
            r3 = await client.post(
                "/api/bills/scan",
                headers=headers,
                files={"file": ("receipt3.jpg", img3, "image/jpeg")},
            )
            assert r3.status_code == 429
            assert "Daily live scan limit" in r3.json()["detail"]
