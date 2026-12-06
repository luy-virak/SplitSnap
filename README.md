# JekLuy — AI Receipt Scanner & Multiplayer Group Bill Splitter

> **Core Tech Stack:** React 18 · TypeScript · Vite · Tailwind CSS · Telegram Mini App SDK (`@twa-dev/sdk`) · Cloudflare Pages · Cloudflare Workers (Hono) · Cloudflare Durable Objects (WebSockets) · Cloudflare D1 (SQLite + Cron) · Google Gemini Vision (`gemini-3.5-flash-lite`) · OpenRouter Failover · Python 3.12 / FastAPI / SQLAlchemy 2.0 / `aiogram 3`

**JekLuy** is a 24/7 Telegram Bot + Telegram Mini App that turns any restaurant or grocery receipt into an interactive, real-time multiplayer bill-splitting room right inside Telegram — powered by Vision OCR with automatic free-tier failover and exact integer minor-unit math.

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

    TG -->|"Open Mini App · initData HMAC"| PAGES
    TG -->|"/start · Photo · Inline Query"| WORKER
    PAGES -->|"HTTPS REST + WSS"| WORKER
    WORKER --> DO
    WORKER --> D1
    WORKER -->|"Primary OCR"| GEMINI
    WORKER -->|"Auto-Failover"| OR
```

---

## Engineering Highlights

- **Cryptographic Telegram `initData` Auth:** Every REST call (`Authorization: tma <initData>`) and WebSocket upgrade (`?initData=...`) is verified using Telegram's official `WebAppData` HMAC-SHA-256 algorithm with 24-hour `auth_date` expiry enforcement. Webhook requests validate `X-Telegram-Bot-Api-Secret-Token` in constant time.
- **Exact Integer Minor-Unit Math (Zero Floats):** All monetary columns (cents/riel) and calculations use exact rational arithmetic (`BigInt` fractions in `/worker`, `fractions.Fraction` in `/backend`). Supports shared dishes, partial multi-quantity claims (`x1 of x2`), proportional or even tax/service/discounts, **Largest Remainder Method** penny balancing, and receipt discrepancy detection (`math_mismatch_minor`).
- **Real-Time Multiplayer Rooms & Host Alerts:** Each bill runs in its own isolated Cloudflare Durable Object (`BillRoom`) with WebSocket Hibernation for instant multi-device claim syncing and live presence counts. Guests locking in their share or marking paid automatically trigger real-time Telegram notifications to the host via `@Jekluy_bot`.
- **\$0 Vision OCR with Persistent Caching & Failover:** Mobile photos are compressed client-side via `<canvas>` to ~120 KB JPEG before upload, SHA-256 hashed against a persistent D1 `ocr_cache` (\$0 on duplicate scans), rate-limited per user (5 live scans/day), and extracted with `gemini-3.5-flash-lite` Structured Output + automatic `openrouter/free` failover.
- **Native Telegram UX & 30-Day Auto-Cleanup:** Built with Tailwind tokens bound to `--tg-theme-*` CSS variables for automatic Light/Dark mode, native `WebApp.MainButton`, `WebApp.BackButton`, `WebApp.close()`, haptic feedback, and a nightly Cloudflare Cron Trigger (`0 3 * * *`) that automatically purges bills, receipt photos, and OCR cache older than 30 days while keeping users' Payment QRs intact.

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
│   ├── tests/            # 34 pytest unit & integration tests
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

# Python Reference Backend (34 pytest tests)
cd backend && pytest -v
```

### Deploy 24/7 on Cloudflare (\$0/month)
See [worker/DEPLOY_CLOUDFLARE.md](worker/DEPLOY_CLOUDFLARE.md) for the 4-step deployment guide covering D1 creation, Worker secrets, Cloudflare Pages frontend deployment, and Telegram webhook registration.
