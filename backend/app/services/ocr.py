from __future__ import annotations

import asyncio
import base64
import hashlib
import io
import json
import logging
from datetime import UTC, datetime

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.models.user import User

logger = logging.getLogger(__name__)

MAX_IMAGE_WIDTH = 1600
SUPPORTED_PIL_FORMATS = {"JPEG", "PNG", "WEBP"}
OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"

RECEIPT_OCR_SYSTEM_PROMPT = """You are a precision receipt OCR and structured data extraction engine specialized in Southeast Asian, Cambodian (Khmer), and English POS thermal receipts.
Carefully inspect the receipt image, even if it is angled, crumpled, faded, dimly lit, or contains Khmer (ភាសាខ្មែរ), English, or mixed Khmer/English text.

KHMER & CAMBODIAN RECEIPT RULES:
1. Khmer Numerals: Convert all Khmer digits (០=0, ១=1, ២=2, ៣=3, ៤=4, ៥=5, ៦=6, ៧=7, ៨=8, ៩=9) accurately into standard integer minor units.
2. Khmer Receipt Vocabulary (DO NOT list totals, fees, cash tendered, or change as line items):
   - Subtotal: សរុបរង / សរុបបឋម / Sub Total
   - Grand Total: សរុប / សរុបទាំងអស់ / ទឹកប្រាក់ត្រូវបង់ / តម្លៃសរុប / Grand Total / Total
   - Tax / VAT: ពន្ធ / អាករ / អាករលើតម្លៃបន្ថែម / VAT / Tax
   - Service Charge: ថ្លៃសេវា / សេវាកម្ម / Service Charge / S.C.
   - Discount: បញ្ចុះតម្លៃ / កាត់បន្ថយ / ប្រូម៉ូសិន / Discount / Promo
   - ALWAYS IGNORE: ប្រាក់ទទួល (Cash Received), ប្រាក់អាប់ (Change), អត្រាប្តូរប្រាក់ (Exchange Rate, e.g. 1$ = 4,100៛).
3. Dual Currency (USD + KHR on the same receipt):
   - Pick the PRIMARY currency used on the line items (USD if items have decimals like 3.50, or KHR if items are whole thousands like 15,000៛).
   - Express ALL fields strictly in that SAME primary currency. NEVER mix USD and KHR. Ignore the secondary converted total line.
4. Minor Units (INTEGER ONLY — NEVER FLOATS):
   - For 2-decimal currencies (USD, EUR, GBP, SGD, THB): multiply by 100 (e.g., $12.50 -> 1250).
   - For 0-decimal currencies (KHR, VND, JPY, KRW, IDR): use the exact integer amount (e.g., 45,000៛ -> 45000).
5. Preserve exact Khmer Unicode dish names cleanly (or Khmer / English if both are printed).
6. Negative discount lines MUST NOT be listed as negative line items; sum them into `discount_minor` as a POSITIVE integer.
7. Verify sum(items) + tax_minor + service_charge_minor - discount_minor == grand_total_minor and set `confidence_score` between 0.0 and 1.0.
8. Return ONLY valid JSON matching the required schema."""


class InvalidImageError(Exception):
    """Raised when uploaded file bytes are not a supported JPEG/PNG/WebP image."""


class DailyScanQuotaExceededError(Exception):
    """Raised when a user exceeds their configured daily live OCR scan limit."""


class OCRProviderError(Exception):
    """Raised when all configured OCR providers fail."""


class OCRLineItem(BaseModel):
    """Single extracted receipt line item in integer minor units."""

    name: str = Field(..., min_length=1, description="Dish or product name")
    quantity: int = Field(default=1, ge=1, description="Item quantity")
    unit_price_minor: int = Field(..., ge=0, description="Unit price in integer minor units")
    total_price_minor: int = Field(..., ge=0, description="Line total in integer minor units")


class OCRReceiptResult(BaseModel):
    """Strict structured output schema for Vision OCR receipt extraction."""

    merchant_name: str | None = Field(default=None, description="Store or restaurant name")
    receipt_date: str | None = Field(default=None, description="Receipt date in ISO format if visible")
    currency_code: str = Field(default="USD", min_length=3, max_length=8)
    items: list[OCRLineItem] = Field(default_factory=list)
    subtotal_minor: int = Field(default=0, ge=0)
    tax_minor: int = Field(default=0, ge=0)
    service_charge_minor: int = Field(default=0, ge=0)
    discount_minor: int = Field(default=0, ge=0)
    grand_total_minor: int = Field(default=0, ge=0)
    confidence_score: float = Field(default=0.8, ge=0.0, le=1.0)


def preprocess_receipt_image(
    raw_bytes: bytes,
    *,
    max_width: int = MAX_IMAGE_WIDTH,
) -> tuple[bytes, str, str]:
    """Validate, EXIF-orient, resize (max 1600px wide), and JPEG-compress a receipt image in memory.

    Returns `(compressed_bytes, mime_type, sha256_hex)`.
    The SHA-256 hash is computed on the raw uploaded bytes so identical re-uploads hit the cache
    immediately without recomputing AI calls.
    """
    if not raw_bytes:
        raise InvalidImageError("Uploaded image is empty")

    sha256_hex = hashlib.sha256(raw_bytes).hexdigest()

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img_format = (img.format or "").upper()
            if img_format not in SUPPORTED_PIL_FORMATS:
                raise InvalidImageError(
                    f"Unsupported image format '{img_format or 'unknown'}'. Use JPEG, PNG, or WebP."
                )

            oriented = ImageOps.exif_transpose(img)
            if oriented.width > max_width:
                ratio = max_width / oriented.width
                new_height = max(1, round(oriented.height * ratio))
                oriented = oriented.resize((max_width, new_height), Image.Resampling.LANCZOS)

            if oriented.mode not in ("RGB", "L") or oriented.mode == "L":
                oriented = oriented.convert("RGB")

            output = io.BytesIO()
            oriented.save(output, format="JPEG", quality=85, optimize=True)
            return output.getvalue(), "image/jpeg", sha256_hex
    except InvalidImageError:
        raise
    except (UnidentifiedImageError, OSError) as exc:
        raise InvalidImageError("File is not a valid JPEG, PNG, or WebP image") from exc


def _is_retryable_gemini_error(exc: Exception) -> bool:
    """Return True when Gemini failed due to HTTP 429 rate-limit or timeout."""
    if isinstance(exc, (TimeoutError, asyncio.TimeoutError, httpx.TimeoutException)):
        return True
    if isinstance(exc, genai_errors.APIError):
        code = getattr(exc, "code", None)
        status_str = str(getattr(exc, "status", "") or "").upper()
        if code in (429, 408, 504) or "RESOURCE_EXHAUSTED" in status_str:
            return True
    msg = str(exc).lower()
    return "429" in msg or "resource_exhausted" in msg or "rate limit" in msg or "timeout" in msg


class OCRService:
    """Vision OCR service with SHA-256 caching, Gemini primary, and OpenRouter failover."""

    def __init__(self, settings: Settings | None = None, max_concurrency: int = 2) -> None:
        self._settings = settings
        self._cache: dict[str, OCRReceiptResult] = {}
        self._semaphore = asyncio.Semaphore(max_concurrency)

    @property
    def settings(self) -> Settings:
        return self._settings or get_settings()

    def clear_cache(self) -> None:
        """Clear the in-memory SHA-256 OCR result cache."""
        self._cache.clear()

    async def _check_and_increment_quota(
        self,
        db: AsyncSession,
        user: User,
    ) -> None:
        today = datetime.now(UTC).date()
        limit = self.settings.DAILY_SCAN_LIMIT
        if user.last_scan_date != today:
            user.daily_scan_count = 0
            user.last_scan_date = today

        if user.daily_scan_count >= limit:
            raise DailyScanQuotaExceededError(
                f"Daily live scan limit reached ({limit} scans/day). "
                "Try Demo Mode or scan again tomorrow."
            )

        user.daily_scan_count += 1
        user.last_scan_date = today
        await db.flush()

    async def _call_gemini(
        self,
        image_bytes: bytes,
        mime_type: str,
    ) -> OCRReceiptResult:
        api_key = self.settings.GEMINI_API_KEY
        if not api_key:
            raise OCRProviderError("GEMINI_API_KEY is not configured")

        client = genai.Client(api_key=api_key)

        def _sync_generate() -> str:
            response = client.models.generate_content(
                model=self.settings.GEMINI_MODEL,
                contents=[
                    genai_types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                    RECEIPT_OCR_SYSTEM_PROMPT,
                ],
                config=genai_types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=OCRReceiptResult,
                    temperature=0.0,
                ),
            )
            if not response.text:
                raise OCRProviderError("Gemini returned an empty response")
            return response.text

        raw_json = await asyncio.wait_for(
            asyncio.to_thread(_sync_generate),
            timeout=self.settings.OCR_TIMEOUT_SECONDS,
        )
        return OCRReceiptResult.model_validate_json(raw_json)

    async def _call_openrouter(
        self,
        image_bytes: bytes,
        mime_type: str,
    ) -> OCRReceiptResult:
        api_key = self.settings.OPENROUTER_API_KEY
        if not api_key:
            raise OCRProviderError("OPENROUTER_API_KEY is not configured")

        b64_image = base64.b64encode(image_bytes).decode("ascii")
        data_url = f"data:{mime_type};base64,{b64_image}"
        schema = OCRReceiptResult.model_json_schema()

        payload = {
            "model": self.settings.OPENROUTER_MODEL,
            "temperature": 0,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": RECEIPT_OCR_SYSTEM_PROMPT},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                }
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "receipt_ocr_result",
                    "strict": True,
                    "schema": schema,
                },
            },
        }

        async with httpx.AsyncClient(timeout=self.settings.OCR_TIMEOUT_SECONDS) as client:
            resp = await client.post(
                OPENROUTER_CHAT_URL,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            resp.raise_for_status()
            body = resp.json()

        try:
            content = body["choices"][0]["message"]["content"]
            if isinstance(content, dict):
                return OCRReceiptResult.model_validate(content)
            return OCRReceiptResult.model_validate_json(json.dumps(json.loads(content)))
        except Exception as exc:
            raise OCRProviderError(f"OpenRouter returned invalid structured JSON: {exc}") from exc

    async def extract_receipt(
        self,
        raw_bytes: bytes,
        *,
        db: AsyncSession | None = None,
        user: User | None = None,
    ) -> tuple[OCRReceiptResult, bool]:
        """Extract structured receipt data from raw uploaded image bytes.

        Returns `(result, from_cache)`.
        Duplicate uploads return cached results at zero cost without consuming daily scan quota.
        """
        compressed_bytes, mime_type, sha256_hex = preprocess_receipt_image(raw_bytes)

        cached = self._cache.get(sha256_hex)
        if cached is not None:
            return cached.model_copy(deep=True), True

        if db is not None and user is not None:
            await self._check_and_increment_quota(db, user)

        async with self._semaphore:
            try:
                result = await self._call_gemini(compressed_bytes, mime_type)
            except Exception as exc:
                if self.settings.OPENROUTER_API_KEY:
                    reason = "retryable error" if _is_retryable_gemini_error(exc) else "provider error"
                    logger.warning(
                        "Gemini OCR failed with %s (%s); failing over to OpenRouter (%s).",
                        reason,
                        exc,
                        self.settings.OPENROUTER_MODEL,
                    )
                    try:
                        result = await self._call_openrouter(compressed_bytes, mime_type)
                    except Exception as fallback_exc:
                        raise OCRProviderError(
                            f"Both Gemini and OpenRouter failover failed: {fallback_exc}"
                        ) from fallback_exc
                else:
                    raise OCRProviderError(f"Vision OCR extraction failed: {exc}") from exc

        self._cache[sha256_hex] = result.model_copy(deep=True)
        return result, False


_default_ocr_service = OCRService()


def get_ocr_service() -> OCRService:
    """FastAPI dependency returning the shared OCR service instance."""
    return _default_ocr_service
