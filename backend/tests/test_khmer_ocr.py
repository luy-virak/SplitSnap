from __future__ import annotations

import io
from unittest.mock import AsyncMock, patch

import pytest
from PIL import Image, ImageDraw

from app.core.config import Settings
from app.services.ocr import OCRLineItem, OCRReceiptResult, OCRService
from app.services.postprocess import (
    khmer_digits_to_arabic,
    normalize_currency_code,
    normalize_khmer_text,
    postprocess_ocr_result,
    validate_ocr_receipt,
)
from app.services.preprocess import PreprocessConfig, preprocess_receipt_image
from eval_ocr import score_prediction


def test_khmer_normalizer_strips_zero_width_and_composes_vowels() -> None:
    # Split vowel េ + ា (\u17C1 + \u17B6) should compose to ោ (\u17C4),
    # and zero-width spaces (\u200B) should be removed.
    split_word = "គ\u17C1\u17B6\u200Bល"  # គ + េ + ា + ZWSP + ល
    canonical_word = "គ\u17C4ល"  # គោល
    assert normalize_khmer_text(split_word) == normalize_khmer_text(canonical_word)
    assert "\u200B" not in normalize_khmer_text(split_word)


def test_khmer_normalizer_reorders_inverted_coeng_before_vowel() -> None:
    # Visually identical syllable with vowel ុ (\u17BB) typed before Coeng ្ក (\u17D2\u1780)
    inverted = "ស\u17BB\u17D2\u1780"
    canonical = "ស\u17D2\u1780\u17BB"
    assert normalize_khmer_text(inverted) == normalize_khmer_text(canonical)


def test_khmer_digits_and_currency_normalization() -> None:
    assert khmer_digits_to_arabic("២០២៦-១២-០៧") == "2026-12-07"
    assert khmer_digits_to_arabic("៤៥,០០០៛") == "45,000៛"
    assert normalize_currency_code("៛") == "KHR"
    assert normalize_currency_code("$") == "USD"
    assert normalize_currency_code("฿") == "THB"


def test_preprocess_preserves_rgb_color_and_trims_dark_border() -> None:
    # Create a 2600x1800 dark table background with a bright colored receipt in the center
    canvas = Image.new("RGB", (2600, 1800), (20, 20, 20))
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((450, 250, 2150, 1550), fill=(245, 242, 235))
    draw.rectangle((600, 400, 1200, 500), fill=(200, 40, 40))  # Colored logo to ensure RGB preserved
    buf = io.BytesIO()
    canvas.save(buf, format="PNG")

    processed, mime, sha = preprocess_receipt_image(
        buf.getvalue(),
        config=PreprocessConfig(
            max_longest_edge=2048,
            crop_background=True,
            deskew=False,
            enhance_contrast=True,
        ),
    )

    assert mime == "image/jpeg"
    assert len(sha) == 64
    with Image.open(io.BytesIO(processed)) as out:
        assert out.mode == "RGB"  # Natural color preserved (NOT binarized '1' or 'L')
        assert max(out.width, out.height) <= 2048
        # Dark border was trimmed so width is noticeably smaller than original 2600
        assert out.width < 2048


def test_validate_ocr_receipt_catches_line_and_grand_total_mismatch() -> None:
    bad = OCRReceiptResult(
        raw_lines=["បាយឆា x2 10000", "សរុប 25000"],
        merchant_name="ភោជនីយដ្ឋាន ខ្មែរ",
        receipt_date="២០២៦-១២-០៧",
        currency_code="៛",
        items=[
            OCRLineItem(
                name="បាយឆា",
                quantity=2,
                unit_price_minor=10000,
                total_price_minor=18000,  # Should be 20000!
            )
        ],
        subtotal_minor=18000,
        grand_total_minor=25000,  # Mismatch!
        confidence_score=0.9,
        low_confidence_fields=["grand_total_minor"],
    )
    normalized = postprocess_ocr_result(bad)
    assert normalized.currency_code == "KHR"
    assert normalized.receipt_date == "2026-12-07"

    report = validate_ocr_receipt(normalized)
    assert report.is_valid is False
    assert report.needs_retry is True
    assert report.math_mismatch_minor == 7000
    assert any("Item #1" in issue for issue in report.issues)
    assert "grand_total_minor" in report.critical_low_confidence


@pytest.mark.asyncio
async def test_ocr_self_correction_loop_picks_fixed_pass_2() -> None:
    bad_pass1 = OCRReceiptResult(
        raw_lines=["Fish Amok $12.00", "Total $14.00"],
        merchant_name="Malis",
        currency_code="USD",
        items=[OCRLineItem(name="Fish Amok", quantity=1, unit_price_minor=1200, total_price_minor=1200)],
        subtotal_minor=1200,
        grand_total_minor=1400,  # +200 mismatch triggers Pass 2
        confidence_score=0.85,
    )
    fixed_pass2 = OCRReceiptResult(
        raw_lines=["Fish Amok $12.00", "Water $2.00", "Total $14.00"],
        merchant_name="Malis",
        currency_code="USD",
        items=[
            OCRLineItem(name="Fish Amok", quantity=1, unit_price_minor=1200, total_price_minor=1200),
            OCRLineItem(name="Water", quantity=1, unit_price_minor=200, total_price_minor=200),
        ],
        subtotal_minor=1400,
        grand_total_minor=1400,
        confidence_score=0.95,
    )

    buf = io.BytesIO()
    Image.new("RGB", (600, 800), (240, 240, 240)).save(buf, format="JPEG")

    service = OCRService(settings=Settings(GEMINI_API_KEY="fake-key"))
    with patch.object(
        service,
        "_call_gemini",
        new=AsyncMock(side_effect=[bad_pass1, fixed_pass2]),
    ) as mock_gemini:
        result, from_cache = await service.extract_receipt(buf.getvalue())

    assert from_cache is False
    assert mock_gemini.await_count == 2
    assert len(result.items) == 2
    assert validate_ocr_receipt(result).is_valid is True


def test_eval_scorer_treats_visually_identical_khmer_as_zero_cer() -> None:
    gt = OCRReceiptResult(
        merchant_name="គ\u17C4ល",  # Canonical គោល
        currency_code="KHR",
        items=[OCRLineItem(name="បាយឆា", quantity=1, unit_price_minor=12000, total_price_minor=12000)],
        grand_total_minor=12000,
    )
    pred = OCRReceiptResult(
        merchant_name="គ\u17C1\u17B6\u200Bល",  # Split េ + ា + ZWSP
        currency_code="៛",
        items=[OCRLineItem(name="បាយ\u200Bឆា", quantity=1, unit_price_minor=12000, total_price_minor=12000)],
        grand_total_minor=12000,
    )

    metrics = score_prediction(gt, pred)
    assert metrics["cer"] == 0.0
    assert metrics["field_exact"] == 1.0
    assert metrics["total_exact"] == 1.0
