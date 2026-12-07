from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

_ROOT_ENV = Path(__file__).resolve().parents[3] / ".env"
_BACKEND_ENV = Path(__file__).resolve().parents[2] / ".env"


class Settings(BaseSettings):
    """Application settings loaded from environment variables or `.env`."""

    model_config = SettingsConfigDict(
        env_file=(_ROOT_ENV, _BACKEND_ENV),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
    )

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://splitsnap:splitsnap@localhost:5432/splitsnap"

    # Telegram Bot & Mini App
    BOT_TOKEN: str = ""
    BOT_USERNAME: str = ""
    MINIAPP_SHORT_NAME: str = "app"
    WEBHOOK_SECRET: str = ""
    MINIAPP_URL: str = ""

    # Vision OCR / LLM Providers
    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"
    OPENROUTER_API_KEY: str = ""
    OPENROUTER_MODEL: str = "openrouter/free"
    ZAI_API_KEY: str = ""
    ZAI_MODEL: str = "glm-4.6v-flash"
    OCR_TIMEOUT_SECONDS: float = 30.0
    DAILY_SCAN_LIMIT: int = 5

    # Media Storage
    UPLOAD_DIR: str = "uploads"

    # Security / Local Development
    DEV_BYPASS_AUTH: bool = False


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()
