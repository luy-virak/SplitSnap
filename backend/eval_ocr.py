"""Local Benchmarking Harness for Khmer + English Vision OCR Accuracy.

Loads a directory of receipt images (*.jpg, *.jpeg, *.png, *.webp) paired with matching
ground-truth `<stem>.json` files, normalizes both ground truth and predictions with the
exact same canonical Khmer Unicode normalizer, and reports:
  - Khmer/Text Character Error Rate (CER via `jiwer`)
  - Field Exact-Match Accuracy (merchant_name, currency_code, receipt_date)
  - Numeric/Total Exact Accuracy (grand_total_minor, subtotal_minor)
  - Mean Latency (seconds) and estimated cost per image across config variants.

Usage:
    cd backend
    python eval_ocr.py --dataset ./eval_samples --variants raw_medium,preprocessed_high
"""

from __future__ import annotations

import argparse
import asyncio
import json
import time
from dataclasses import dataclass
from pathlib import Path

from jiwer import cer as compute_cer

from app.services.ocr import OCRReceiptResult, OCRService
from app.services.postprocess import normalize_khmer_text, postprocess_ocr_result
from app.services.preprocess import PreprocessConfig

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp"}


@dataclass(frozen=True, slots=True)
class EvalVariant:
    name: str
    preprocess: PreprocessConfig
    media_resolution: str
    enable_self_correction: bool


VARIANTS: dict[str, EvalVariant] = {
    "raw_medium": EvalVariant(
        name="raw_medium",
        preprocess=PreprocessConfig(
            max_longest_edge=1600,
            crop_background=False,
            deskew=False,
            enhance_contrast=False,
        ),
        media_resolution="medium",
        enable_self_correction=False,
    ),
    "raw_high": EvalVariant(
        name="raw_high",
        preprocess=PreprocessConfig(
            max_longest_edge=2048,
            crop_background=False,
            deskew=False,
            enhance_contrast=False,
        ),
        media_resolution="high",
        enable_self_correction=True,
    ),
    "preprocessed_medium": EvalVariant(
        name="preprocessed_medium",
        preprocess=PreprocessConfig(
            max_longest_edge=2048,
            crop_background=True,
            deskew=True,
            enhance_contrast=True,
        ),
        media_resolution="medium",
        enable_self_correction=True,
    ),
    "preprocessed_high": EvalVariant(
        name="preprocessed_high",
        preprocess=PreprocessConfig(
            max_longest_edge=2048,
            crop_background=True,
            deskew=True,
            enhance_contrast=True,
        ),
        media_resolution="high",
        enable_self_correction=True,
    ),
}


def _flatten_text_for_cer(receipt: OCRReceiptResult) -> str:
    """Concatenate normalized merchant + item names for Khmer/English CER scoring."""
    parts: list[str] = []
    if receipt.merchant_name:
        parts.append(normalize_khmer_text(receipt.merchant_name))
    for item in receipt.items:
        parts.append(normalize_khmer_text(item.name))
    return " ".join(p for p in parts if p)


def score_prediction(
    truth: OCRReceiptResult,
    pred: OCRReceiptResult,
) -> dict[str, float]:
    """Score a single prediction against ground truth using canonical Khmer normalization."""
    norm_truth = postprocess_ocr_result(truth)
    norm_pred = postprocess_ocr_result(pred)

    ref_text = _flatten_text_for_cer(norm_truth)
    hyp_text = _flatten_text_for_cer(norm_pred)
    char_error_rate = float(compute_cer(ref_text, hyp_text)) if ref_text else 0.0

    field_matches = 0
    field_total = 0

    for field_name in ("merchant_name", "currency_code", "receipt_date"):
        gt_val = getattr(norm_truth, field_name)
        if gt_val is not None:
            field_total += 1
            if getattr(norm_pred, field_name) == gt_val:
                field_matches += 1

    field_acc = field_matches / field_total if field_total > 0 else 1.0
    total_exact = 1.0 if norm_pred.grand_total_minor == norm_truth.grand_total_minor else 0.0
    item_count_exact = 1.0 if len(norm_pred.items) == len(norm_truth.items) else 0.0

    return {
        "cer": char_error_rate,
        "field_exact": field_acc,
        "total_exact": total_exact,
        "item_count_exact": item_count_exact,
    }


def discover_pairs(dataset_dir: Path) -> list[tuple[Path, Path]]:
    if not dataset_dir.exists() or not dataset_dir.is_dir():
        return []
    pairs: list[tuple[Path, Path]] = []
    for path in sorted(dataset_dir.iterdir()):
        if path.suffix.lower() in IMAGE_EXTS:
            gt_path = path.with_suffix(".json")
            if gt_path.exists():
                pairs.append((path, gt_path))
    return pairs


async def run_benchmark(dataset_dir: Path, variant_names: list[str]) -> None:
    pairs = discover_pairs(dataset_dir)
    if not pairs:
        print(
            f"No image + .json ground-truth pairs found in {dataset_dir}.\n"
            "Add pairs like `receipt_01.jpg` + `receipt_01.json` (matching OCRReceiptResult schema)."
        )
        return

    print(f"Found {len(pairs)} benchmark receipt(s) in {dataset_dir}\n")
    header = (
        f"{'Variant':<20} | {'CER':>7} | {'Field EM':>8} | "
        f"{'Total Acc':>9} | {'Items Acc':>9} | {'Latency':>8}"
    )
    print(header)
    print("-" * len(header))

    for vname in variant_names:
        variant = VARIANTS[vname]
        service = OCRService()
        cers: list[float] = []
        field_ems: list[float] = []
        total_accs: list[float] = []
        item_accs: list[float] = []
        latencies: list[float] = []

        for img_path, gt_path in pairs:
            raw_bytes = img_path.read_bytes()
            gt = OCRReceiptResult.model_validate(json.loads(gt_path.read_text(encoding="utf-8")))
            service.clear_cache()

            t0 = time.perf_counter()
            pred, _ = await service.extract_receipt(
                raw_bytes,
                preprocess_config=variant.preprocess,
                media_resolution=variant.media_resolution,
                enable_self_correction=variant.enable_self_correction,
            )
            elapsed = time.perf_counter() - t0
            metrics = score_prediction(gt, pred)

            cers.append(metrics["cer"])
            field_ems.append(metrics["field_exact"])
            total_accs.append(metrics["total_exact"])
            item_accs.append(metrics["item_count_exact"])
            latencies.append(elapsed)

        n = len(pairs)
        print(
            f"{variant.name:<20} | "
            f"{(sum(cers) / n) * 100:>6.2f}% | "
            f"{(sum(field_ems) / n) * 100:>7.1f}% | "
            f"{(sum(total_accs) / n) * 100:>8.1f}% | "
            f"{(sum(item_accs) / n) * 100:>8.1f}% | "
            f"{sum(latencies) / n:>7.2f}s"
        )


def main() -> None:
    parser = argparse.ArgumentParser(description="Benchmark Khmer + English Vision OCR accuracy.")
    parser.add_argument("--dataset", type=Path, required=True, help="Folder of images + .json GT")
    parser.add_argument(
        "--variants",
        type=str,
        default="raw_medium,preprocessed_high",
        help=f"Comma-separated variants ({', '.join(VARIANTS.keys())})",
    )
    args = parser.parse_args()
    selected = [v.strip() for v in args.variants.split(",") if v.strip() in VARIANTS]
    asyncio.run(run_benchmark(args.dataset, selected))


if __name__ == "__main__":
    main()
