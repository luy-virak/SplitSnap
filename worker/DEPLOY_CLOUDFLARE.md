# Deploy JekLuy 100% on Cloudflare (24/7, $0/month, Zero Sleep)

This deploys **both** the Backend (Cloudflare Worker + D1 + Durable Objects) and the Frontend (Cloudflare Pages) on Cloudflare's free tier — no cold-start sleep, no credit card required!

---

## Step 1 — Login & Create Your Free D1 Database
```powershell
cd worker
npm install
npx wrangler login
npx wrangler d1 create jekluy-db
```
Copy the `database_id` printed by Wrangler and set it in `worker/wrangler.toml` (which is already preconfigured with `DAILY_SCAN_LIMIT = "10"` and `ZAI_MODEL = "glm-4.6v-flash"`).

Initialize the database tables on Cloudflare:
```powershell
npm run db:migrate:remote
```

---

## Step 2 — Upload Secrets & Deploy Backend Worker
Set your secrets on Cloudflare (from your `.env`):
```powershell
npx wrangler secret put BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put ZAI_API_KEY
npx wrangler secret put MINIAPP_URL        # Paste your Cloudflare Pages URL after Step 3
```

Deploy the Worker:
```powershell
npm run deploy
```
Copy your live Worker URL, e.g.:
`https://jekluy-api.<your-subdomain>.workers.dev`

Verify it's live: open `https://jekluy-api.<your-subdomain>.workers.dev/health` → `{"status":"ok","runtime":"cloudflare-worker"}`.

---

## Step 3 — Deploy Frontend on Cloudflare Pages
1. Open [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages → Create → Pages → Connect to Git**.
2. Select **`luy-virak/SplitSnap`** (`main` branch).
3. Build settings:
   - **Root directory:** `miniapp`
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
   - **Environment variable:** `VITE_API_BASE_URL` = `https://jekluy-api.<your-subdomain>.workers.dev`
4. Deploy and copy your permanent URL, e.g. `https://jekluy.pages.dev`.
5. Set `MINIAPP_URL` on your Worker:
   ```powershell
   cd worker
   npx wrangler secret put MINIAPP_URL
   ```
   *(Paste `https://jekluy.pages.dev`)*

---

## Step 4 — Point `@BotFather` & Telegram Webhook to Cloudflare (24/7)
1. In **`@BotFather`**:
   - `/editapp` → **`Jekluy`** → **Edit Web App URL** → paste `https://jekluy.pages.dev`.
   - `/mybots` → **`@Jekluy_bot`** → **Bot Settings → Menu Button → Configure menu button** → paste `https://jekluy.pages.dev` (text: `Open JekLuy`).
   - Confirm `/setinline` is enabled and `/setinlinefeedback` is **`100%`**.
2. Register your 24/7 Telegram webhook (run once in PowerShell):
   ```powershell
   curl.exe -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" `
     -d "url=https://jekluy-api.<your-subdomain>.workers.dev/webhook/telegram" `
     -d "secret_token=<WEBHOOK_SECRET>"
   ```

Done! You can now close all local terminals — **`@Jekluy_bot`** and **`https://t.me/Jekluy_bot/Jekluy`** will stay live 24/7 globally for \$0!
