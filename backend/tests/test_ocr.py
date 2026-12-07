from __future__ import annotations

import io
from unittest.mock import AsyncMock, patch

import pytest
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.models.user import User
from app.services.ocr import (
    DailyScanQuotaExceededError,
    InvalidImageError,
    OCRLineItem,
    OCRReceiptResult,
    OCRService,
    preprocess_receipt_image,
)


def make_test_image_bytes(
    width: int = 800,
    height: int = 600,
    fmt: str = "PNG",
    color: tuple[int, int, int] = (240, 240, 240),
) -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (width, height), color=color)
    img.save(buf, format=fmt)
    return buf.getvalue()


SAMPLE_OCR_RESULT = OCRReceiptResult(
    merchant_name="Tube Coffee",
    receipt_date="2026-12-05",
    currency_code="USD",
    items=[
        OCRLineItem(name="Iced Americano", quantity=2, unit_price_minor=250, total_price_minor=500),
        OCRLineItem(name="Croissant", quantity=1, unit_price_minor=350, total_price_minor=350),
    ],
    subtotal_minor=850,
    tax_minor=85,
    service_charge_minor=0,
    discount_minor=100,
    grand_total_minor=835,
    confidence_score=0.96,
)


def test_preprocess_resizes_wide_image_and_compresses_to_jpeg() -> None:
    raw_png = make_test_image_bytes(width=2400, height=1200, fmt="PNG")
    compressed, mime_type, sha256_hex = preprocess_receipt_image(raw_png)

    assert mime_type == "image/jpeg"
    assert len(sha256_hex) == 64

    with Image.open(io.BytesIO(compressed)) as out_img:
        assert out_img.format == "JPEG"
        assert out_img.width == 2048
        assert out_img.height <= 1200


def test_preprocess_rejects_corrupt_bytes() -> None:
    with pytest.raises(InvalidImageError):
        preprocess_receipt_image(b"not-an-image-at-all")


@pytest.mark.asyncio
async def test_ocr_sha256_cache_avoids_duplicate_ai_call_and_quota(
    db_session: AsyncSession,
) -> None:
    user = User(telegram_id=5001, first_name="CacheTester")
    db_session.add(user)
    await db_session.commit()

    settings = Settings(GEMINI_API_KEY="fake-gemini", DAILY_SCAN_LIMIT=5)
    service = OCRService(settings=settings)
    raw_img = make_test_image_bytes(600, 400, fmt="JPEG")

    with patch.object(
        service,
        "_call_gemini",
        new=AsyncMock(return_value=SAMPLE_OCR_RESULT),
    ) as mock_gemini:
        result1, from_cache1 = await service.extract_receipt(raw_img, db=db_session, user=user)
        result2, from_cache2 = await service.extract_receipt(raw_img, db=db_session, user=user)

    assert from_cache1 is False
    assert from_cache2 is True
    assert result1.grand_total_minor == 835
    assert result2.merchant_name == "Tube Coffee"
    assert mock_gemini.await_count == 1
    assert user.daily_scan_count == 1


@pytest.mark.asyncio
async def test_ocr_automatic_failover_to_openrouter_on_429() -> None:
    settings = Settings(
        GEMINI_API_KEY="fake-gemini",
        OPENROUTER_API_KEY="fake-openrouter",
        OPENROUTER_MODEL="openrouter/free",
    )
    service = OCRService(settings=settings)
    raw_img = make_test_image_bytes(500, 500, fmt="WEBP")

    with (
        patch.object(
            service,
            "_call_gemini",
            new=AsyncMock(side_effect=RuntimeError("429 RESOURCE_EXHAUSTED")),
        ) as mock_gemini,
        patch.object(
            service,
            "_call_openrouter",
            new=AsyncMock(return_value=SAMPLE_OCR_RESULT),
        ) as mock_openrouter,
    ):
        result, from_cache = await service.extract_receipt(raw_img)

    assert from_cache is False
    assert result.merchant_name == "Tube Coffee"
    assert mock_gemini.await_count == 1
    assert mock_openrouter.await_count == 1


@pytest.mark.asyncio
async def test_ocr_automatic_failover_to_zai_when_gemini_and_openrouter_fail() -> None:
    settings = Settings(
        GEMINI_API_KEY="fake-gemini",
        OPENROUTER_API_KEY="fake-openrouter",
        OPENROUTER_MODEL="openrouter/free",
        ZAI_API_KEY="fake-zai",
        ZAI_MODEL="glm-4.6v-flash",
    )
    service = OCRService(settings=settings)
    raw_img = make_test_image_bytes(500, 500, fmt="JPEG")

    with (
        patch.object(
            service,
            "_call_gemini",
            new=AsyncMock(side_effect=RuntimeError("429 RESOURCE_EXHAUSTED")),
        ) as mock_gemini,
        patch.object(
            service,
            "_call_openrouter",
            new=AsyncMock(side_effect=RuntimeError("503 OpenRouter unavailable")),
        ) as mock_openrouter,
        patch.object(
            service,
            "_call_zai",
            new=AsyncMock(return_value=SAMPLE_OCR_RESULT),
        ) as mock_zai,
    ):
        result, from_cache = await service.extract_receipt(raw_img)

    assert from_cache is False
    assert result.merchant_name == "Tube Coffee"
    assert mock_gemini.await_count == 1
    assert mock_openrouter.await_count == 1
    assert mock_zai.await_count == 1


@pytest.mark.asyncio
async def test_ocr_enforces_daily_live_scan_quota(db_session: AsyncSession) -> None:
    user = User(telegram_id=5002, first_name="QuotaTester")
    db_session.add(user)
    await db_session.commit()

    settings = Settings(GEMINI_API_KEY="fake-gemini", DAILY_SCAN_LIMIT=2)
    service = OCRService(settings=settings)

    img1 = make_test_image_bytes(400, 300, color=(10, 10, 10))
    img2 = make_test_image_bytes(400, 300, color=(20, 20, 20))
    img3 = make_test_image_bytes(400, 300, color=(30, 30, 30))

    with patch.object(service, "_call_gemini", new=AsyncMock(return_value=SAMPLE_OCR_RESULT)):
        await service.extract_receipt(img1, db=db_session, user=user)
        await service.extract_receipt(img2, db=db_session, user=user)

        with pytest.raises(DailyScanQuotaExceededError, match="Daily live scan limit reached"):
            await service.extract_receipt(img3, db=db_session, user=user)
