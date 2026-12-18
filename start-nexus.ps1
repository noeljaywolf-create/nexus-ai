# Start NEXUS AI locally (API + web + ngrok).
# Neon is never used for this workspace: session DATABASE_URL / APP_DATABASE_URL /
# OWNER_DATABASE_URL overrides (Windows User env) are cleared so .env (local
# nexus_ai) wins. Builds are assumed present (npm run build / web build).
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$logDir = Join-Path $root 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
# Rotate previous run's logs (redirects below truncate on spawn).
$existingLogs = Get-ChildItem $logDir -File -Filter '*.log' -ErrorAction SilentlyContinue | Where-Object { $_.Length -gt 0 }
if ($existingLogs) {
  $archiveDir = Join-Path $logDir ('archive-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory -Path $archiveDir -Force | Out-Null
  # A still-running process holds its log open; skip locked files instead of
  # aborting startup (the redirect on spawn truncates unlocked logs anyway).
  $existingLogs | ForEach-Object { try { Move-Item $_.FullName (Join-Path $archiveDir $_.Name) -Force -ErrorAction Stop } catch { Write-Warning "Skipping locked log $($_.Name)" } }
}

Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:APP_DATABASE_URL -ErrorAction SilentlyContinue
Remove-Item Env:OWNER_DATABASE_URL -ErrorAction SilentlyContinue

function Test-Listen($port) {
  [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue)
}

if (-not (Test-Listen 3002)) {
  Start-Process -FilePath 'node' -ArgumentList 'dist\server.js' -WorkingDirectory $root -WindowStyle Minimized -RedirectStandardOutput (Join-Path $logDir 'api.out.log') -RedirectStandardError (Join-Path $logDir 'api.err.log')
  Write-Host 'API starting on http://127.0.0.1:3002 (logs: logs/api.out.log, logs/api.err.log)'
} else { Write-Host 'API already listening on 3002' }

if (-not (Test-Listen 3001)) {
  Start-Process -FilePath 'npm.cmd' -ArgumentList @('run','start','--','-p','3001') -WorkingDirectory (Join-Path $root 'web') -WindowStyle Minimized -RedirectStandardOutput (Join-Path $logDir 'web.out.log') -RedirectStandardError (Join-Path $logDir 'web.err.log')
  Write-Host 'Web starting on http://127.0.0.1:3001 (logs: logs/web.out.log, logs/web.err.log)'
} else { Write-Host 'Web already listening on 3001' }

if (-not (Test-Listen 4040)) {
  $ngrok = (Get-Command ngrok -ErrorAction SilentlyContinue).Source
  if ($ngrok) {
    Start-Process -FilePath $ngrok -ArgumentList @('http','--domain=knoll-kept-guide.ngrok-free.dev','3001') -WorkingDirectory $root -WindowStyle Minimized -RedirectStandardOutput (Join-Path $logDir 'ngrok.out.log') -RedirectStandardError (Join-Path $logDir 'ngrok.err.log')
    Write-Host 'Ngrok starting: https://knoll-kept-guide.ngrok-free.dev (logs: logs/ngrok.out.log, logs/ngrok.err.log)'
  } else { Write-Warning 'ngrok not found on PATH' }
} else { Write-Host 'Ngrok already running (4040)' }

Write-Host 'Public URL: https://knoll-kept-guide.ngrok-free.dev'
