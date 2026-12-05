from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Protocol
from uuid import uuid4

from app.core.config import get_settings

ALLOWED_IMAGE_CONTENT_TYPES: dict[str, str] = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}


class StorageBackend(Protocol):
    """Abstract storage interface so local disk can be swapped for R2/Supabase Storage."""

    async def save_image(
        self,
        data: bytes,
        *,
        folder: str,
        content_type: str,
    ) -> str:
        """Persist image bytes and return a public/relative URL."""
        ...


class LocalStorageBackend:
    """Stores uploaded media files under a local directory served at `/uploads`."""

    def __init__(self, base_dir: Path, url_prefix: str = "/uploads") -> None:
        self.base_dir = base_dir
        self.url_prefix = url_prefix.rstrip("/")
        self.base_dir.mkdir(parents=True, exist_ok=True)

    async def save_image(
        self,
        data: bytes,
        *,
        folder: str,
        content_type: str,
    ) -> str:
        ext = ALLOWED_IMAGE_CONTENT_TYPES.get(content_type.lower())
        if ext is None:
            raise ValueError(f"Unsupported image content type: {content_type}")

        safe_folder = folder.strip("/\\")
        target_dir = self.base_dir / safe_folder
        target_dir.mkdir(parents=True, exist_ok=True)

        filename = f"{uuid4().hex}{ext}"
        file_path = target_dir / filename
        file_path.write_bytes(data)

        return f"{self.url_prefix}/{safe_folder}/{filename}"


@lru_cache
def get_storage() -> LocalStorageBackend:
    """Return the configured media storage backend."""
    settings = get_settings()
    upload_path = Path(settings.UPLOAD_DIR)
    if not upload_path.is_absolute():
        backend_root = Path(__file__).resolve().parents[2]
        upload_path = backend_root / upload_path
    return LocalStorageBackend(base_dir=upload_path)
