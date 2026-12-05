# Live-Phone Testing Inside Telegram (Single Tunnel Setup)

Test the complete SplitSnap Mini App, real-time WebSockets, Vision OCR, and Inline Group Sharing on your real iPhone/Android Telegram app in under 2 minutes — with **zero deployment** and **one single HTTPS tunnel**.

Because Vite's dev server proxies `/api`, `/ws`, `/uploads`, and `/webhook` directly to FastAPI (`127.0.0.1:8000`), a single `cloudflared` tunnel to port `5173` exposes everything cleanly over HTTPS/WSS.

---

## Prerequisites
1. Copy `.env.example` to `.env` at the repo root and fill in at least:
   - `BOT_TOKEN` & `BOT_USERNAME` (from `@BotFather`)
   - `MINIAPP_SHORT_NAME` (from `@BotFather` `/newapp`, e.g. `app`)
   - `DATABASE_URL` (local Postgres via `docker compose up -d` or SQLite `sqlite+aiosqlite:///./dev.sqlite3`)
   - `GEMINI_API_KEY` (optional — Demo Mode works with `$0` and no AI key!)
2. Install [`cloudflared`](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (`winget install --id Cloudflare.cloudflared` on Windows, `brew install cloudflared` on macOS).

---

## Step 1 — Start Postgres, FastAPI, and Vite

Option A (Windows PowerShell helper):
```powershell
.\scripts\dev-local.ps1
```

Option B (manual — 3 terminals):

**Terminal 1 — Database & FastAPI Backend (port 8000):**
```powershell
docker compose up -d
cd backend
.\.venv\Scripts\python.exe -m app.core.init_db
.\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload --proxy-headers
```

**Terminal 2 — Vite Mini App (port 5173, proxies `/api`, `/ws`, `/uploads`, `/webhook`):**
```powershell
cd miniapp
npm run dev
```

**Terminal 3 — Telegram Bot Polling (no webhook registration needed for local dev):**
```powershell
cd backend
.\.venv\Scripts\python.exe -m app.bot.polling
```

---

## Step 2 — Expose via Single Cloudflare Quick Tunnel

**Terminal 4:**
```powershell
cloudflared tunnel --url http://localhost:5173
```

Copy the generated HTTPS URL, e.g.:
```text
https://random-words-here.trycloudflare.com
```

---

## Step 3 — Wire the Tunnel URL into `.env` and `@BotFather`

1. Set `MINIAPP_URL=https://random-words-here.trycloudflare.com` in your root `.env` (and restart Terminal 3 polling so `/start` buttons use the new URL).
2. In Telegram, message **@BotFather**:
   - `/myapps` → select your Mini App → **Edit Web App URL** → paste `https://random-words-here.trycloudflare.com`.
   - Confirm `/setinline` is enabled and `/setinlinefeedback` is set to **`100%`**.
3. Open your bot on your phone, send `/start`, tap **Try Demo Bill** (or send a real receipt photo), then tap **Share to Group Chat** to test live multiplayer claiming with a friend!

---

## Optional: Testing Webhook Mode Through the Same Tunnel
Instead of Terminal 3 (`polling`), register the tunnel URL as your Telegram webhook:
```powershell
curl.exe -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" `
  -d "url=https://random-words-here.trycloudflare.com/webhook/telegram" `
  -d "secret_token=<WEBHOOK_SECRET>"
```
Vite automatically forwards `/webhook/telegram` to FastAPI with `X-Telegram-Bot-Api-Secret-Token` intact.
