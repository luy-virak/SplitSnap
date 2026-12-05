# SplitSnap — AI Receipt Scanner & Multiplayer Group Bill Splitter

**SplitSnap** is a Telegram Bot + Telegram Mini App that turns any restaurant receipt into an interactive, real-time multiplayer bill-splitting room right inside your Telegram group chat — powered by Vision OCR with automatic free-tier failover and exact integer minor-unit math.

---

## Try It Live in 10 Seconds

1. Open **`@Jekluy_bot`** (or launch **`https://t.me/Jekluy_bot/Jekluy`**) in Telegram and tap **Start** (`/start`).
2. Tap **Try Demo Bill** (or tap **Try Sample Receipt (Free Demo)** inside the Mini App) — this launches an interactive copy of *"Sora Kitchen & Grill"* ($95.40, 6 dishes, 10% service + 10% tax, with simulated friends Alex, Maya, and Dara) at **\$0 AI cost**.
3. Tap dishes to claim, split shared plates, adjust multi-quantity steppers, inspect the **Final Breakdown** + Host Payment QR, and tap **Share to Group Chat** to test inline group sharing.

---

## System Architecture

```mermaid
flowchart LR
    TG["Telegram Client (iOS / Android / Desktop)"]
    BOT["Telegram Bot (aiogram 3 · Webhook / Polling)"]
    APP["Telegram Mini App (React + TypeScript + Tailwind)"]
    API["FastAPI Backend (REST + WebSockets)"]
    OCR["Vision OCR Pipeline (Pillow + SHA-256 Cache)"]
    GEMINI["Google Gemini Free Tier (Structured Output)"]
    OR["OpenRouter Failover (openrouter/free)"]
    DB[("PostgreSQL (SQLAlchemy 2.0 Async)")]

    TG -->|"/start · Photo · Inline Query"| BOT
    TG -->|"WebApp · initData HMAC"| APP
    BOT -->|"Webhook / Direct DB"| API
    APP -->|"HTTPS REST + WSS"| API
    API --> DB
    API --> OCR
    OCR -->|"Primary"| GEMINI
    OCR -->|"Auto-failover on 429 / Timeout"| OR
```

---

## Engineering Highlights

- **Cryptographic Telegram `initData` Auth:** Every REST call (`Authorization: tma <initData>`) and WebSocket connection (`?initData=...`) is verified server-side using Telegram's official `WebAppData` HMAC-SHA-256 algorithm with 24-hour `auth_date` expiry enforcement. `DEV_BYPASS_AUTH` defaults to `False` and is locked off in production.
- **Exact Integer Minor-Unit Math (Zero Floats):** All monetary columns (`BigInteger` cents/riel) and calculations (`fractions.Fraction` + `Decimal` share weights) avoid IEEE-754 floating-point drift. Shared dishes, partial multi-quantity claims (`x1 of x3`), proportional/even tax & discounts, and **Largest Remainder Method** penny-balancing guarantee participant totals always sum to the exact claimed total while flagging receipt discrepancies via `math_mismatch_minor`.
- **Real-Time Multiplayer WebSocket Sync:** Room-scoped WebSocket presence (`active_users`, `active_count`) and live JSON snapshot broadcasts keep every friend's screen synchronized the instant anyone claims an item, edits a line item, or marks their share paid.
- **\$0 Vision OCR with Caching & Automatic Failover:** Receipt photos are EXIF-oriented, resized in memory (max 1600px wide), and SHA-256 hashed so duplicate uploads return cached results at \$0 without consuming a user's daily live scan quota (default 5/day). Primary extraction uses `google-genai` Structured Outputs and automatically fails over to OpenRouter (`openrouter/free`) on `429` rate limits or timeouts.
- **Native Telegram UX & Automatic Dark Mode:** Built from a dedicated mobile-first design system with Tailwind CSS tokens bound directly to `--tg-theme-*` CSS variables, native `WebApp.MainButton`, `WebApp.BackButton`, haptic feedback, and `switchInlineQuery` group sharing.

---

## Repository Structure

```text
splitsnap/
├── backend/              # Python 3.12+, FastAPI, SQLAlchemy 2.0 async, aiogram 3, pytest
│   ├── app/
│   │   ├── api/          # REST endpoints (/api/me, /api/bills/*) + WebSocket (/ws/bills/{id})
│   │   ├── bot/          # aiogram 3 handlers, formatters, webhook, standalone polling
│   │   ├── core/         # pydantic-settings config, async DB, Telegram HMAC auth
│   │   ├── models/       # Normalized SQLAlchemy 2.0 async ORM models
│   │   ├── schemas/      # Pydantic v2 request/response schemas
│   │   └── services/     # Deterministic settlement engine, Vision OCR, demo mode, storage
│   ├── tests/            # 33 unit & integration tests (pytest + httpx + WebSocket)
│   └── Dockerfile        # Multi-stage non-root production image
├── miniapp/              # React 18, TypeScript, Vite, Tailwind CSS, @twa-dev/sdk
│   ├── public/_redirects # Cloudflare Pages SPA routing
│   └── src/              # 4 views (Home, Review, Claim, Breakdown) + modals + WS hook
├── scripts/              # Local live-phone tunnel guide & PowerShell launcher
├── docker-compose.yml    # Optional local PostgreSQL 16
├── render.yaml           # $0 Render free-tier Blueprint (Docker API + Postgres)
└── .env.example          # Environment variable template
```

---

## Local Setup & Testing

### 1. Backend
```bash
cp .env.example .env
docker compose up -d                 # Optional: local PostgreSQL 16
cd backend
python -m venv .venv
# Windows: .\.venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
python -m app.core.init_db
uvicorn app.main:app --reload --port 8000
```

### 2. Frontend Mini App
```bash
cd miniapp
npm install
npm run dev
```

### 3. Live-Phone Testing Inside Telegram
See [scripts/dev-tunnel.md](scripts/dev-tunnel.md) for the single-command `cloudflared tunnel --url http://localhost:5173` setup to test the Mini App, WebSockets, and Inline Mode directly on iOS/Android Telegram.

### 4. Run Test Suites & Type Checks
```bash
# Backend (33 tests: HMAC auth, settlement math, OCR cache/failover/quota, REST, WebSocket, Bot)
cd backend && pytest -v

# Frontend (TypeScript strict check + Vite production build)
cd miniapp && npx tsc --noEmit && npm run build
```

---

## \$0 Production Deployment

- **Frontend (Cloudflare Pages):** Connect `/miniapp` with build command `npm run build`, output directory `dist`, and environment variable `VITE_API_BASE_URL=https://<your-backend-domain>`. SPA routing is pre-configured via `miniapp/public/_redirects`.
- **Backend + Database (Render Free Blueprint):** Import this repo on Render using the included `render.yaml` (uses `backend/Dockerfile`, runs `/health` checks, enforces `DEV_BYPASS_AUTH=false`, and connects to free PostgreSQL).
- **Telegram Webhook:** Once deployed, register your webhook:
  ```bash
  curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
    -d "url=https://<your-backend-domain>/webhook/telegram" \
    -d "secret_token=<WEBHOOK_SECRET>"
  ```
