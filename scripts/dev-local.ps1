# Starts SplitSnap FastAPI backend + Vite Mini App in separate PowerShell windows for local testing.
# Run `cloudflared tunnel --url http://localhost:5173` in another terminal to test on a real phone.

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot

Write-Host "Initializing SplitSnap database tables..." -ForegroundColor Cyan
Push-Location "$RepoRoot\backend"
.\.venv\Scripts\python.exe -m app.core.init_db
Pop-Location

Write-Host "Starting FastAPI backend on http://127.0.0.1:8000 ..." -ForegroundColor Green
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$RepoRoot\backend'; .\.venv\Scripts\uvicorn.exe app.main:app --host 127.0.0.1 --port 8000 --reload --proxy-headers"
)

Write-Host "Starting Vite Mini App on http://localhost:5173 ..." -ForegroundColor Green
Start-Process powershell -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$RepoRoot\miniapp'; npm run dev"
)

Write-Host ""
Write-Host "Next steps for live phone testing:" -ForegroundColor Yellow
Write-Host "  1. Run: cloudflared tunnel --url http://localhost:5173"
Write-Host "  2. Run bot polling: cd backend; .\.venv\Scripts\python.exe -m app.bot.polling"
Write-Host "  3. Paste the trycloudflare.com URL into .env (MINIAPP_URL) and @BotFather."
