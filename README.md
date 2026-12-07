# JekLuy — AI Receipt Scanner & Multiplayer Group Bill Splitter

**JekLuy** is a 24/7 Telegram Bot + Telegram Mini App that turns any restaurant or grocery receipt into an interactive, real-time multiplayer bill-splitting room right inside Telegram — powered by Vision OCR with automatic free-tier failover and exact integer minor-unit math.

### Core Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend (Telegram Mini App)** | ![React](https://img.shields.io/badge/React_18-20232A?style=for-the-badge&logo=react&logoColor=61DAFB) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white) ![Telegram](https://img.shields.io/badge/Telegram_Mini_App-26A5E4?style=for-the-badge&logo=telegram&logoColor=white) |
| **Backend & 24/7 Edge Hosting** | ![Cloudflare Workers](https://img.shields.io/badge/Cloudflare_Workers-F38020?style=for-the-badge&logo=cloudflareworkers&logoColor=white) ![Cloudflare Pages](https://img.shields.io/badge/Cloudflare_Pages-F38020?style=for-the-badge&logo=cloudflarepages&logoColor=white) ![Hono](https://img.shields.io/badge/Hono-E36002?style=for-the-badge&logo=hono&logoColor=white) ![Durable Objects](https://img.shields.io/badge/Durable_Objects_(WSS)-F38020?style=for-the-badge&logo=cloudflare&logoColor=white) |
| **Database & Storage** | ![Cloudflare D1](https://img.shields.io/badge/Cloudflare_D1_(SQLite)-003B57?style=for-the-badge&logo=sqlite&logoColor=white) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white) |
| **AI & Vision OCR** | ![Google Gemini](https://img.shields.io/badge/Google_Gemini_3.5_Flash-8E75B2?style=for-the-badge&logo=googlegemini&logoColor=white) ![OpenRouter](https://img.shields.io/badge/OpenRouter_Failover-111827?style=for-the-badge&logo=openai&logoColor=white) ![Z.ai](https://img.shields.io/badge/Z.ai_GLM--4.6V--Flash-2563EB?style=for-the-badge&logo=ai&logoColor=white) |
| **Reference Python Backend & Testing** | ![Python](https://img.shields.io/badge/Python_3.12-3776AB?style=for-the-badge&logo=python&logoColor=white) ![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white) ![SQLAlchemy](https://img.shields.io/badge/SQLAlchemy_2.0-D71F00?style=for-the-badge&logo=sqlalchemy&logoColor=white) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=for-the-badge&logo=vitest&logoColor=white) ![Pytest](https://img.shields.io/badge/Pytest-0A9EDC?style=for-the-badge&logo=pytest&logoColor=white) ![Docker](https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white) |

---

## Try It Live in 10 Seconds

1. Open **`@Jekluy_bot`** (or launch **`https://t.me/Jekluy_bot/Jekluy`**) in Telegram and tap **Start** (`/start`).
2. Tap **🚀 Open JekLuy**, snap or upload any receipt photo (English, Khmer, or mixed languages), and review the extracted items, tax, service charge, and discounts.
3. Tap **Share to Group Chat** to invite friends via Telegram, tap dishes in real time, lock in your share (auto-notifying the host on Telegram), and settle up with the host's KHQR / bank Payment QR.

---

## System Architecture (24/7 \$0 Cloudflare Edge)

```mermaid
flowchart LR
    TG["Telegram Client (iOS / Android / Desktop)"]
    PAGES["Cloudflare Pages (React + TypeScript Mini App)"]
    WORKER["Cloudflare Worker (Hono API + Telegram Webhook + Cron)"]
    DO["Durable Objects (1 Isolated BillRoom per bill_id · WSS)"]
    D1[("Cloudflare D1 (SQLite · Bills, OCR Cache, Media)")]
    GEMINI["Google Gemini (gemini-3.5-flash-lite Structured Output)"]
    OR["OpenRouter Failover (openrouter/free)"]
    ZAI["Z.ai Failover (glm-4.6v-flash)"]

    TG -->|"Open Mini App · initData HMAC"| PAGES
    TG -->|"/start · Photo · Inline Query"| WORKER
    PAGES -->|"HTTPS REST + WSS"| WORKER
    WORKER --> DO
    WORKER --> D1
    WORKER -->|"Primary OCR"| GEMINI
    WORKER -->|"2nd-Tier Failover"| OR
    WORKER -->|"3rd-Tier Failover"| ZAI
```

---

## Engineering Highlights

- **Cryptographic Telegram `initData` Auth:** Every REST call (`Authorization: tma <initData>`) and WebSocket upgrade (`?initData=...`) is verified using Telegram's official `WebAppData` HMAC-SHA-256 algorithm with 24-hour `auth_date` expiry enforcement. Webhook requests validate `X-Telegram-Bot-Api-Secret-Token` in constant time.
- **Exact Integer Minor-Unit Math (Zero Floats):** All monetary columns (cents/riel) and calculations use exact rational arithmetic (`BigInt` fractions in `/worker`, `fractions.Fraction` in `/backend`). Supports shared dishes, partial multi-quantity claims (`x1 of x2`), proportional or even tax/service/discounts, **Largest Remainder Method** penny balancing, and receipt discrepancy detection (`math_mismatch_minor`).
- **Real-Time Multiplayer Rooms & Host Alerts:** Each bill runs in its own isolated Cloudflare Durable Object (`BillRoom`) with WebSocket Hibernation for instant multi-device claim syncing and live presence counts. Guests locking in their share or marking paid automatically trigger real-time Telegram notifications to the host via `@Jekluy_bot`.
- **\$0 Vision OCR with Persistent Caching, 3-Tier Failover & Live AI Status:** Mobile photos are compressed client-side via `<canvas>` to ~120 KB JPEG before upload, SHA-256 hashed against a persistent D1 `ocr_cache` (\$0 on duplicate scans), rate-limited per user (10 live scans/day), and extracted with automatic 3-provider failover (`gemini-3.5-flash-lite` → `openrouter/free` → `Z.ai glm-4.6v-flash`), paired with a live **AI Ready to Use / AI High Load** status indicator in the Mini App.
- **Native Telegram UX, 8-Bill Retention & 30-Day Auto-Cleanup:** Built with Tailwind tokens bound to `--tg-theme-*` CSS variables for automatic Light/Dark mode, native `WebApp.MainButton`, `WebApp.BackButton`, `WebApp.close()`, haptic feedback, an 8-bill retention limit per user with swipe-to-delete, and a nightly Cloudflare Cron Trigger (`0 3 * * *`) that automatically purges bills, receipt photos, and OCR cache older than 30 days while keeping users' Payment QRs intact.

---

## Repository Structure

```text
splitsnap/
├── worker/               # 24/7 $0 Cloudflare Worker (Hono, D1, Durable Objects, Cron, Vitest)
│   ├── src/              # API routes, BillRoom DO, Telegram webhook, Vision OCR, BigInt math
│   ├── schema.sql        # Cloudflare D1 SQLite schema
│   ├── wrangler.toml     # Worker, D1, Durable Object & Cron configuration
│   └── DEPLOY_CLOUDFLARE.md
├── miniapp/              # React 18, TypeScript, Vite, Tailwind CSS, @twa-dev/sdk (Cloudflare Pages)
│   ├── public/_redirects # SPA routing fallback
│   └── src/              # 4 views (Home, Review, Claim, Breakdown) + sheets + WS hook
├── backend/              # Optional Python 3.12 reference backend (FastAPI, SQLAlchemy 2.0, aiogram 3)
│   ├── app/              # REST API, WebSocket manager, aiogram 3 bot, OCR service
│   ├── tests/            # 43 pytest unit & integration tests
│   └── Dockerfile        # Multi-stage non-root container
├── scripts/              # Local live-phone tunnel guide & PowerShell launcher
├── docker-compose.yml    # Optional local PostgreSQL 16
└── render.yaml           # Optional Render Docker blueprint
```

---

## Testing & Deployment

### Run Automated Tests & Type Checks
```bash
# Cloudflare Worker (TypeScript strict check + Vitest unit tests)
cd worker && npm install && npm run typecheck && npm test

# Frontend Mini App (TypeScript strict check + Vite production build)
cd miniapp && npm install && npx tsc --noEmit && npm run build

# Python Reference Backend (43 pytest tests)
cd backend && pytest -v
```

### Deploy 24/7 on Cloudflare (\$0/month)
See [worker/DEPLOY_CLOUDFLARE.md](worker/DEPLOY_CLOUDFLARE.md) for the 4-step deployment guide covering D1 creation, Worker secrets, Cloudflare Pages frontend deployment, and Telegram webhook registration.
