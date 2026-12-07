from __future__ import annotations

import hashlib
import io
from dataclasses import dataclass

from PIL import (
    Image,
    ImageChops,
    ImageEnhance,
    ImageFilter,
    ImageOps,
    ImageStat,
    UnidentifiedImageError,
)

DEFAULT_MAX_LONGEST_EDGE = 2048
SUPPORTED_PIL_FORMATS = {"JPEG", "PNG", "WEBP"}


class InvalidImageError(Exception):
    """Raised when uploaded file bytes are not a supported JPEG/PNG/WebP image."""


@dataclass(frozen=True, slots=True)
class PreprocessConfig:
    """Toggleable preprocessing options for A/B testing raw vs. vision-safe preprocessing."""

    max_longest_edge: int = DEFAULT_MAX_LONGEST_EDGE
    crop_background: bool = True
    deskew: bool = True
    enhance_contrast: bool = True
    jpeg_quality: int = 90


def _crop_uniform_border(img: Image.Image, *, margin_ratio: float = 0.03) -> Image.Image:
    """Trim excessive uniform/dark table borders around a receipt while keeping a safe margin.

    Preserves natural RGB color — never binarizes or clips receipt text.
    """
    w, h = img.size
    if w < 120 or h < 120:
        return img

    # Estimate border color from the 4 corners (median brightness/color)
    corners = [
        img.getpixel((2, 2)),
        img.getpixel((w - 3, 2)),
        img.getpixel((2, h - 3)),
        img.getpixel((w - 3, h - 3)),
    ]
    avg_bg = tuple(round(sum(c[i] for c in corners) / 4) for i in range(3))
    bg = Image.new("RGB", (w, h), avg_bg)
    diff = ImageChops.difference(img, bg).convert("L")

    # Mask pixels that differ noticeably from the background border
    mask = diff.point(lambda p: 255 if p > 28 else 0)
    bbox = mask.getbbox()
    if bbox is None:
        return img

    left, top, right, bottom = bbox
    crop_w = right - left
    crop_h = bottom - top

    # Only crop if we retain a meaningful document region (>= 35% of frame)
    # and actually remove noticeable border clutter (< 96% of frame).
    area_ratio = (crop_w * crop_h) / (w * h)
    if area_ratio < 0.35 or area_ratio > 0.96:
        return img

    pad_x = max(8, round(crop_w * margin_ratio))
    pad_y = max(8, round(crop_h * margin_ratio))
    safe_box = (
        max(0, left - pad_x),
        max(0, top - pad_y),
        min(w, right + pad_x),
        min(h, bottom + pad_y),
    )
    return img.crop(safe_box)


def _estimate_skew_angle(img: Image.Image) -> float:
    """Estimate small receipt tilt (-6° to +6°) via horizontal projection variance.

    Fast pure-Pillow projection profile on a downscaled grayscale copy (never modifies colors).
    """
    thumb = img.convert("L")
    thumb.thumbnail((360, 360), Image.Resampling.BILINEAR)
    # Emphasize horizontal text edges via simple row variance
    best_angle = 0.0
    best_score = -1.0

    for step in range(-12, 13):  # -6.0° to +6.0° in 0.5° increments
        angle = step * 0.5
        rotated = thumb.rotate(angle, resample=Image.Resampling.BILINEAR, fillcolor=255)
        rw, rh = rotated.size
        pixels = list(rotated.getdata())
        row_means: list[float] = []
        for y in range(0, rh, 2):
            row = pixels[y * rw : (y + 1) * rw]
            row_means.append(sum(row) / rw)
        if not row_means:
            continue
        mean_all = sum(row_means) / len(row_means)
        variance = sum((m - mean_all) ** 2 for m in row_means) / len(row_means)
        if variance > best_score:
            best_score = variance
            best_angle = angle

    # Ignore negligible angles (< 1°) to avoid unnecessary resampling
    return best_angle if abs(best_angle) >= 1.0 else 0.0


def _enhance_luminance_only(img: Image.Image) -> Image.Image:
    """Apply subtle contrast + gentle sharpening on the Y (luminance) channel only.

    Keeps chroma (Cb, Cr) completely untouched so Vision LLMs retain natural ink & stain colors.
    """
    ycbcr = img.convert("YCbCr")
    y_chan, cb_chan, cr_chan = ycbcr.split()

    # Check if image is low-contrast (e.g. faded thermal receipt) before boosting
    stddev = ImageStat.Stat(y_chan).stddev[0]
    if stddev < 55:
        y_chan = ImageOps.autocontrast(y_chan, cutoff=1)
        y_chan = ImageEnhance.Contrast(y_chan).enhance(1.12)
    else:
        y_chan = ImageEnhance.Contrast(y_chan).enhance(1.05)

    # Mild unsharp mask to crisp up stacked Khmer Coeng subscripts without halo artifacts
    y_chan = y_chan.filter(ImageFilter.UnsharpMask(radius=1.0, percent=80, threshold=3))
    return Image.merge("YCbCr", (y_chan, cb_chan, cr_chan)).convert("RGB")


def preprocess_receipt_image(
    raw_bytes: bytes,
    *,
    max_width: int | None = None,
    config: PreprocessConfig | None = None,
) -> tuple[bytes, str, str]:
    """Vision-safe preprocessing pipeline (preserves full natural RGB color, NO binarization).

    Steps:
    1. Validate JPEG/PNG/WebP magic bytes and compute SHA-256 on raw bytes for cache deduplication.
    2. EXIF auto-orientation so rotated phone photos are upright.
    3. Optional uniform background border crop with safe margin.
    4. Optional subtle deskew (-6°..+6°) keeping horizontal Khmer lines level.
    5. High-quality Lanczos resize to `max_longest_edge` (~2048px) to prevent server-side blur.
    6. Optional luminance-only (Y channel) gentle contrast & unsharp enhancement.

    Returns `(jpeg_bytes, "image/jpeg", sha256_hex)`.
    """
    if not raw_bytes:
        raise InvalidImageError("Uploaded image is empty")

    cfg = config or PreprocessConfig()
    max_edge = max_width if max_width is not None else cfg.max_longest_edge
    sha256_hex = hashlib.sha256(raw_bytes).hexdigest()

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            img_format = (img.format or "").upper()
            if img_format not in SUPPORTED_PIL_FORMATS:
                raise InvalidImageError(
                    f"Unsupported image format '{img_format or 'unknown'}'. Use JPEG, PNG, or WebP."
                )

            oriented = ImageOps.exif_transpose(img)
            rgb = oriented.convert("RGB")

            if cfg.crop_background:
                rgb = _crop_uniform_border(rgb)

            if cfg.deskew:
                angle = _estimate_skew_angle(rgb)
                if angle != 0.0:
                    fill = rgb.getpixel((2, 2))
                    rgb = rgb.rotate(
                        angle,
                        resample=Image.Resampling.BICUBIC,
                        expand=True,
                        fillcolor=fill,
                    )

            longest = max(rgb.width, rgb.height)
            if longest > max_edge:
                scale = max_edge / longest
                new_size = (
                    max(1, round(rgb.width * scale)),
                    max(1, round(rgb.height * scale)),
                )
                rgb = rgb.resize(new_size, Image.Resampling.LANCZOS)

            if cfg.enhance_contrast:
                rgb = _enhance_luminance_only(rgb)

            output = io.BytesIO()
            rgb.save(output, format="JPEG", quality=cfg.jpeg_quality, optimize=True)
            return output.getvalue(), "image/jpeg", sha256_hex
    except InvalidImageError:
        raise
    except (UnidentifiedImageError, OSError) as exc:
        raise InvalidImageError("File is not a valid JPEG, PNG, or WebP image") from exc


def split_long_receipt_strips(
    raw_bytes: bytes,
    *,
    aspect_threshold: float = 2.4,
    overlap_ratio: float = 0.10,
    jpeg_quality: int = 90,
) -> list[bytes]:
    """Split very tall receipts (e.g. long supermarket slips where height/width > 2.4)
    into 2 overlapping vertical strips so small Khmer/English glyphs keep full pixel density.
    Returns `[raw_bytes]` unchanged when the receipt is normal height.
    """
    with Image.open(io.BytesIO(raw_bytes)) as img:
        oriented = ImageOps.exif_transpose(img).convert("RGB")
        w, h = oriented.size
        if w == 0 or (h / w) <= aspect_threshold:
            return [raw_bytes]

        mid = h // 2
        overlap_px = max(20, round(h * overlap_ratio / 2))
        top_box = (0, 0, w, min(h, mid + overlap_px))
        bot_box = (0, max(0, mid - overlap_px), w, h)

        strips: list[bytes] = []
        for box in (top_box, bot_box):
            buf = io.BytesIO()
            oriented.crop(box).save(buf, format="JPEG", quality=jpeg_quality, optimize=True)
            strips.append(buf.getvalue())
        return strips
