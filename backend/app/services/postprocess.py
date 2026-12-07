from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

from pydantic import BaseModel

try:
    from khmernormalizer import normalize as _khmer_lib_normalize
except ImportError:  # pragma: no cover
    _khmer_lib_normalize = None

_KHMER_DIGIT_TABLE = str.maketrans("០១២៣៤៥៦៧៨៩", "0123456789")
_ZERO_WIDTH_RE = re.compile(r"[\u200B\u200C\u200D\uFEFF]")
_WHITESPACE_RE = re.compile(r"\s+")
_ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_ISO_CURRENCY_RE = re.compile(r"^[A-Z]{3}$")

_CURRENCY_ALIASES: dict[str, str] = {
    "$": "USD",
    "US$": "USD",
    "USD": "USD",
    "៛": "KHR",
    "RIEL": "KHR",
    "KHR": "KHR",
    "฿": "THB",
    "THB": "THB",
    "€": "EUR",
    "EUR": "EUR",
    "£": "GBP",
    "GBP": "GBP",
    "₫": "VND",
    "VND": "VND",
}

_CRITICAL_FIELDS = {
    "grand_total_minor",
    "subtotal_minor",
    "items",
    "currency_code",
    "tax_minor",
    "service_charge_minor",
    "discount_minor",
}


def khmer_digits_to_arabic(text: str) -> str:
    """Convert Khmer numerals (០-៩) into ASCII digits (0-9)."""
    return text.translate(_KHMER_DIGIT_TABLE)


def normalize_khmer_text(text: str) -> str:
    """Canonical Khmer Unicode normalizer backed by `khmernormalizer` + deterministic ordering.

    Ensures visually identical Khmer syllables, stacked Coeng subscripts, and compound vowels
    (e.g. `េ + ា -> ោ`) always produce a single deterministic Unicode byte sequence and strips
    stray zero-width spaces.
    """
    if not text:
        return ""

    s = _ZERO_WIDTH_RE.sub("", text)
    s = unicodedata.normalize("NFC", s)

    if _khmer_lib_normalize is not None:
        s = _khmer_lib_normalize(s)

    # Enforce canonical Coeng / shifter / vowel / sign ordering
    for _ in range(2):
        s = re.sub(r"([\u17B6-\u17C5]+)(\u17D2[\u1780-\u17A2])", r"\2\1", s)
        s = re.sub(r"([\u17C9\u17CA])(\u17D2[\u1780-\u17A2])", r"\2\1", s)
        s = re.sub(r"([\u17B6-\u17C5])([\u17C9\u17CA])", r"\2\1", s)
        s = re.sub(r"([\u17C6-\u17C8])([\u17B6-\u17C5])", r"\2\1", s)

    # Compose split two-part vowels into canonical single codepoints
    s = (
        s.replace("\u17C1\u17B6", "\u17C4")  # េ + ា -> ោ
        .replace("\u17B6\u17C1", "\u17C4")  # ា + េ -> ោ
        .replace("\u17C1\u17BE", "\u17BE")  # េ + ើ -> ើ
        .replace("\u17C1\u17BF", "\u17BF")  # េ + ឿ -> ឿ
        .replace("\u17C1\u17C0", "\u17C0")  # េ + ៀ -> ៀ
        .replace("\u17C1\u17C5", "\u17C5")  # េ + ៅ -> ៅ
        .replace("\u17C6\u17B6", "\u17B6\u17C6")  # ំ + ា -> ាំ
        .replace("\u17C6\u17BB", "\u17BB\u17C6")  # ំ + ុ -> ុំ
    )

    s = _ZERO_WIDTH_RE.sub("", s)
    s = _WHITESPACE_RE.sub(" ", s).strip()
    return unicodedata.normalize("NFC", s)


def normalize_currency_code(raw: str | None) -> str:
    """Normalize currency symbols/strings (e.g. `$`, `៛`) into 3-letter ISO codes."""
    cleaned = (raw or "USD").strip().upper()
    if cleaned in _CURRENCY_ALIASES:
        return _CURRENCY_ALIASES[cleaned]
    return cleaned[:8] if len(cleaned) >= 3 else "USD"


@dataclass(frozen=True, slots=True)
class ValidationReport:
    """Deterministic validation diagnostics for an OCR receipt extraction."""

    is_valid: bool
    needs_retry: bool
    math_mismatch_minor: int
    issues: tuple[str, ...]
    critical_low_confidence: tuple[str, ...]


def _repair_three_column_pos_totals(data: dict[str, object]) -> None:
    """Detect & repair 3-column POS receipts (Item | Qty | LineTotal) where the model
    treated the printed line total as a unit price and multiplied it by quantity.
    """
    items = data.get("items")
    if not isinstance(items, list) or not items:
        return
    grand_total = int(data.get("grand_total_minor", 0))
    if grand_total <= 0 or not any(int(i["quantity"]) > 1 for i in items):
        return

    tax = int(data.get("tax_minor", 0))
    service = int(data.get("service_charge_minor", 0))
    discount = int(data.get("discount_minor", 0))

    current_sum = sum(int(i["total_price_minor"]) for i in items)
    if current_sum + tax + service - discount == grand_total:
        return

    alt_sum = sum(int(i["unit_price_minor"]) for i in items)
    if alt_sum + tax + service - discount != grand_total:
        return

    for item in items:
        qty = int(item["quantity"])
        if qty > 1:
            line_total = int(item["unit_price_minor"])
            item["total_price_minor"] = line_total
            item["unit_price_minor"] = round(line_total / qty)
    data["subtotal_minor"] = alt_sum


def postprocess_ocr_result[T: BaseModel](result: T) -> T:
    """Apply canonical Khmer Unicode normalization, 3-column POS repair & currency/date cleanup."""
    data = result.model_dump()
    if "raw_lines" in data and isinstance(data["raw_lines"], list):
        data["raw_lines"] = [
            norm for line in data["raw_lines"] if (norm := normalize_khmer_text(str(line)))
        ]
    if data.get("merchant_name"):
        data["merchant_name"] = normalize_khmer_text(str(data["merchant_name"])) or None
    if data.get("receipt_date"):
        data["receipt_date"] = khmer_digits_to_arabic(str(data["receipt_date"])).strip() or None
    data["currency_code"] = normalize_currency_code(data.get("currency_code"))

    clean_items = []
    for item in data.get("items", []):
        name = normalize_khmer_text(str(item.get("name", "")))
        if not name:
            continue
        clean_items.append(
            {
                "name": name,
                "quantity": max(1, int(item.get("quantity", 1))),
                "unit_price_minor": max(0, int(item.get("unit_price_minor", 0))),
                "total_price_minor": max(0, int(item.get("total_price_minor", 0))),
            }
        )
    data["items"] = clean_items
    _repair_three_column_pos_totals(data)

    if "low_confidence_fields" in data and isinstance(data["low_confidence_fields"], list):
        data["low_confidence_fields"] = [
            str(f).strip() for f in data["low_confidence_fields"] if str(f).strip()
        ]

    return type(result).model_validate(data)


def validate_ocr_receipt(result: BaseModel) -> ValidationReport:
    """Run deterministic arithmetic, currency, date, and low-confidence checks on OCR output."""
    data = result.model_dump()
    issues: list[str] = []

    currency = str(data.get("currency_code", ""))
    if not _ISO_CURRENCY_RE.match(currency):
        issues.append(f"Unusual currency code '{currency}' (expected 3-letter ISO like USD/KHR)")

    receipt_date = data.get("receipt_date")
    if receipt_date and not _ISO_DATE_RE.match(str(receipt_date)):
        issues.append(f"Receipt date '{receipt_date}' is not ISO YYYY-MM-DD")

    items = data.get("items", [])
    items_sum = 0
    for idx, item in enumerate(items, start=1):
        qty = int(item["quantity"])
        unit = int(item["unit_price_minor"])
        total = int(item["total_price_minor"])
        items_sum += total
        expected = qty * unit
        if expected != total:
            issues.append(
                f"Item #{idx} '{item['name']}': quantity ({qty}) * unit_price ({unit}) = "
                f"{expected}, but total_price_minor = {total}"
            )

    subtotal = int(data.get("subtotal_minor", 0))
    if subtotal > 0 and items_sum != subtotal:
        issues.append(f"Sum of items ({items_sum}) does not equal subtotal_minor ({subtotal})")

    tax = int(data.get("tax_minor", 0))
    service = int(data.get("service_charge_minor", 0))
    discount = int(data.get("discount_minor", 0))
    grand_total = int(data.get("grand_total_minor", 0))
    computed_grand = items_sum + tax + service - discount
    math_mismatch = grand_total - computed_grand

    if math_mismatch != 0:
        issues.append(
            f"Grand total mismatch: sum(items)+tax+service-discount = {computed_grand}, "
            f"but grand_total_minor = {grand_total} (delta={math_mismatch})"
        )

    low_conf = [str(f) for f in data.get("low_confidence_fields", [])]
    critical_low = [
        f for f in low_conf if f in _CRITICAL_FIELDS or f.startswith("items[")
    ]

    has_arith_error = math_mismatch != 0 or any(msg.startswith("Item #") for msg in issues)
    confidence = float(data.get("confidence_score", 1.0))
    needs_retry = bool(items) and (has_arith_error or bool(critical_low) or confidence < 0.75)

    return ValidationReport(
        is_valid=len(issues) == 0 and len(critical_low) == 0,
        needs_retry=needs_retry,
        math_mismatch_minor=math_mismatch,
        issues=tuple(issues),
        critical_low_confidence=tuple(critical_low),
    )
