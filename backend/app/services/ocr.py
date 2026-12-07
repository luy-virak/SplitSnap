from __future__ import annotations

import asyncio
import base64
import json
import logging
from datetime import UTC, datetime

import httpx
from google import genai
from google.genai import errors as genai_errors
from google.genai import types as genai_types
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.models.user import User
from app.services.postprocess import (
    ValidationReport,
    postprocess_ocr_result,
    validate_ocr_receipt,
)
from app.services.preprocess import (
    DEFAULT_MAX_LONGEST_EDGE,
    InvalidImageError,
    PreprocessConfig,
    preprocess_receipt_image,
)

logger = logging.getLogger(__name__)

MAX_IMAGE_WIDTH = DEFAULT_MAX_LONGEST_EDGE
OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"
ZAI_CHAT_URL = "https://api.z.ai/api/paas/v4/chat/completions"

RECEIPT_OCR_SYSTEM_PROMPT = """You are a precision receipt OCR engine specialized in Cambodian (Khmer ភាសាខ្មែរ) and English POS receipts.

STEP 1 — TRANSCRIBE FIRST (raw_lines):
- Transcribe every visible receipt line verbatim into `raw_lines` in reading order BEFORE parsing structured fields.
- Preserve exact Khmer script (including stacked Coeng subscripts and vowels) and English characters faithfully. NEVER translate Khmer dish names into English, and NEVER invent or guess blurred digits.

STEP 2 — PARSE STRICT INTEGER MINOR UNITS:
1. Khmer numerals (០=0, ១=1, ២=2, ៣=3, ៤=4, ៥=5, ៦=6, ៧=7, ៨=8, ៩=9) -> integer minor units.
2. Khmer receipt vocabulary (do NOT put these in items):
   - Subtotal: សរុបរង / សរុបបឋម
   - Grand Total: សរុប / សរុបទាំងអស់ / ទឹកប្រាក់ត្រូវបង់ / តម្លៃសរុប
   - Tax/VAT: ពន្ធ / អាករ / អាករលើតម្លៃបន្ថែម
   - Service Charge: ថ្លៃសេវា / សេវាកម្ម
   - Discount: បញ្ចុះតម្លៃ / កាត់បន្ថយ / ប្រូម៉ូសិន (sum negative discounts into positive `discount_minor`)
   - IGNORE completely: ប្រាក់ទទួល (Cash Received), ប្រាក់អាប់ (Change), អត្រាប្តូរប្រាក់ (Exchange Rate).
3. Dual currency (USD + KHR): pick the PRIMARY currency of line items (USD cents * 100, or KHR whole riel). Never mix USD and KHR; ignore the secondary converted total.
4. 3-Column POS Receipts (Item | Qty | Amount): if a receipt prints only ONE price column (Amount), that number is the LINE TOTAL (`total_price_minor`), so `unit_price_minor = total_price_minor / quantity`. Do NOT multiply it by quantity again.
5. Flag any smudged, cut-off, or uncertain Khmer text/numbers in `low_confidence_fields` (e.g. "grand_total_minor", "items[0].name") instead of guessing."""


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
    """Flat transcribe-before-parse structured output schema for Vision OCR."""

    raw_lines: list[str] = Field(
        default_factory=list,
        description="Verbatim Khmer and English receipt lines in reading order",
    )
    merchant_name: str | None = Field(default=None, description="Store or restaurant name")
    receipt_date: str | None = Field(default=None, description="Receipt date in ISO YYYY-MM-DD")
    currency_code: str = Field(default="USD", min_length=1, max_length=8)
    items: list[OCRLineItem] = Field(default_factory=list)
    subtotal_minor: int = Field(default=0, ge=0)
    tax_minor: int = Field(default=0, ge=0)
    service_charge_minor: int = Field(default=0, ge=0)
    discount_minor: int = Field(default=0, ge=0)
    grand_total_minor: int = Field(default=0, ge=0)
    confidence_score: float = Field(default=0.8, ge=0.0, le=1.0)
    low_confidence_fields: list[str] = Field(
        default_factory=list,
        description="Field paths that appear blurred or ambiguous",
    )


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


def _build_correction_prompt(previous: OCRReceiptResult, report: ValidationReport) -> str:
    details = "\n- ".join(
        [
            *report.issues,
            *(f"Low confidence field flagged: {f}" for f in report.critical_low_confidence),
        ]
    )
    return (
        f"{RECEIPT_OCR_SYSTEM_PROMPT}\n\n"
        f"TARGETED VERIFICATION PASS:\n"
        f"Your previous extraction failed deterministic validation:\n- {details}\n"
        f"Previous JSON: {previous.model_dump_json()}\n"
        f"Re-examine the high-resolution image carefully for the exact discrepancies above "
        f"(especially Khmer digits ០-៩, stacked subscripts, line math quantity*unit_price=total, "
        f"and dual USD/KHR totals). Return the corrected JSON only."
    )


def _is_better_candidate(
    candidate: OCRReceiptResult,
    cand_report: ValidationReport,
    best: OCRReceiptResult,
    best_report: ValidationReport,
) -> bool:
    if abs(cand_report.math_mismatch_minor) < abs(best_report.math_mismatch_minor):
        return True
    if abs(cand_report.math_mismatch_minor) > abs(best_report.math_mismatch_minor):
        return False
    if len(cand_report.issues) < len(best_report.issues):
        return True
    if len(cand_report.issues) > len(best_report.issues):
        return False
    return candidate.confidence_score > best.confidence_score


class OCRService:
    """Vision OCR service with Khmer preprocessing, high-res API config, post-processing, and failover."""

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
        *,
        prompt: str = RECEIPT_OCR_SYSTEM_PROMPT,
        media_resolution: str = "high",
    ) -> OCRReceiptResult:
        api_key = self.settings.GEMINI_API_KEY
        if not api_key:
            raise OCRProviderError("GEMINI_API_KEY is not configured")

        client = genai.Client(api_key=api_key)
        res_enum = (
            genai_types.MediaResolution.MEDIA_RESOLUTION_HIGH
            if media_resolution.lower() == "high"
            else genai_types.MediaResolution.MEDIA_RESOLUTION_MEDIUM
        )

        def _sync_generate() -> str:
            response = client.models.generate_content(
                model=self.settings.GEMINI_MODEL,
                contents=[
                    genai_types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                    prompt,
                ],
                config=genai_types.GenerateContentConfig(
                    response_mime_type="application/json",
                    response_schema=OCRReceiptResult,
                    media_resolution=res_enum,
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
        return postprocess_ocr_result(OCRReceiptResult.model_validate_json(raw_json))

    async def _call_openrouter(
        self,
        image_bytes: bytes,
        mime_type: str,
        *,
        prompt: str = RECEIPT_OCR_SYSTEM_PROMPT,
        detail: str = "high",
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
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": data_url, "detail": detail}},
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
            parsed = (
                OCRReceiptResult.model_validate(content)
                if isinstance(content, dict)
                else OCRReceiptResult.model_validate_json(json.dumps(json.loads(content)))
            )
            return postprocess_ocr_result(parsed)
        except Exception as exc:
            raise OCRProviderError(f"OpenRouter returned invalid structured JSON: {exc}") from exc

    async def _call_zai(
        self,
        image_bytes: bytes,
        mime_type: str,
        *,
        prompt: str = RECEIPT_OCR_SYSTEM_PROMPT,
    ) -> OCRReceiptResult:
        api_key = self.settings.ZAI_API_KEY
        if not api_key:
            raise OCRProviderError("ZAI_API_KEY is not configured")

        b64_image = base64.b64encode(image_bytes).decode("ascii")
        data_url = f"data:{mime_type};base64,{b64_image}"
        zai_prompt = (
            f"{prompt}\n\nReturn ONLY a single raw JSON object with keys: "
            "raw_lines (list[str]), merchant_name (str|null), receipt_date (YYYY-MM-DD|null), "
            "currency_code (3-letter ISO), items ([{name, quantity, unit_price_minor, total_price_minor}]), "
            "subtotal_minor (int), tax_minor (int), service_charge_minor (int), discount_minor (int), "
            "grand_total_minor (int), confidence_score (0..1), low_confidence_fields (list[str])."
        )

        payload = {
            "model": self.settings.ZAI_MODEL,
            "temperature": 0,
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": zai_prompt},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                }
            ],
        }

        async with httpx.AsyncClient(timeout=self.settings.OCR_TIMEOUT_SECONDS) as client:
            resp = await client.post(
                ZAI_CHAT_URL,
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
                parsed = OCRReceiptResult.model_validate(content)
            else:
                text = str(content).strip()
                if "```" in text:
                    parts = text.split("```")
                    for chunk in parts:
                        cleaned = chunk.removeprefix("json").removeprefix("JSON").strip()
                        if cleaned.startswith("{"):
                            text = cleaned
                            break
                start = text.find("{")
                end = text.rfind("}")
                if start != -1 and end > start:
                    text = text[start : end + 1]
                parsed = OCRReceiptResult.model_validate_json(text)
            return postprocess_ocr_result(parsed)
        except Exception as exc:
            raise OCRProviderError(f"Z.ai returned invalid structured JSON: {exc}") from exc

    async def _run_with_failover(
        self,
        image_bytes: bytes,
        mime_type: str,
        *,
        prompt: str,
        media_resolution: str = "high",
    ) -> OCRReceiptResult:
        errors: list[str] = []

        if self.settings.GEMINI_API_KEY:
            try:
                return await self._call_gemini(
                    image_bytes,
                    mime_type,
                    prompt=prompt,
                    media_resolution=media_resolution,
                )
            except Exception as exc:  # noqa: BLE001
                reason = "retryable error" if _is_retryable_gemini_error(exc) else "provider error"
                logger.warning("Gemini OCR failed with %s (%s).", reason, exc)
                errors.append(f"Gemini: {exc}")

        if self.settings.OPENROUTER_API_KEY:
            try:
                return await self._call_openrouter(
                    image_bytes,
                    mime_type,
                    prompt=prompt,
                    detail=media_resolution,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning("OpenRouter OCR failed (%s).", exc)
                errors.append(f"OpenRouter: {exc}")

        if self.settings.ZAI_API_KEY:
            try:
                return await self._call_zai(image_bytes, mime_type, prompt=prompt)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Z.ai OCR failed (%s).", exc)
                errors.append(f"Z.ai: {exc}")

        raise OCRProviderError(
            f"All configured Vision OCR providers failed ({' | '.join(errors)})"
            if errors
            else "No Vision OCR API keys configured"
        )

    async def extract_receipt(
        self,
        raw_bytes: bytes,
        *,
        db: AsyncSession | None = None,
        user: User | None = None,
        preprocess_config: PreprocessConfig | None = None,
        media_resolution: str = "high",
        enable_self_correction: bool = True,
    ) -> tuple[OCRReceiptResult, bool]:
        """Extract structured receipt data with Khmer preprocessing, canonical normalization, and retry."""
        compressed_bytes, mime_type, sha256_hex = preprocess_receipt_image(
            raw_bytes,
            config=preprocess_config,
        )

        cached = self._cache.get(sha256_hex)
        if cached is not None:
            return cached.model_copy(deep=True), True

        if db is not None and user is not None:
            await self._check_and_increment_quota(db, user)

        async with self._semaphore:
            best = await self._run_with_failover(
                compressed_bytes,
                mime_type,
                prompt=RECEIPT_OCR_SYSTEM_PROMPT,
                media_resolution=media_resolution,
            )
            best_report = validate_ocr_receipt(best)

            if enable_self_correction and best_report.needs_retry:
                correction_prompt = _build_correction_prompt(best, best_report)
                try:
                    retry = await self._run_with_failover(
                        compressed_bytes,
                        mime_type,
                        prompt=correction_prompt,
                        media_resolution=media_resolution,
                    )
                    retry_report = validate_ocr_receipt(retry)
                    if _is_better_candidate(retry, retry_report, best, best_report):
                        best = retry
                except OCRProviderError:
                    logger.warning("Self-correction pass failed; keeping Pass 1 OCR result.")

        self._cache[sha256_hex] = best.model_copy(deep=True)
        return best, False


_default_ocr_service = OCRService()


def get_ocr_service() -> OCRService:
    """FastAPI dependency returning the shared OCR service instance."""
    return _default_ocr_service


__all__ = [
    "DailyScanQuotaExceededError",
    "InvalidImageError",
    "OCRLineItem",
    "OCRProviderError",
    "OCRReceiptResult",
    "OCRService",
    "PreprocessConfig",
    "get_ocr_service",
    "preprocess_receipt_image",
]
