# Backup the NEXUS AI database with retention. NOT scheduled here: wire it into
# Task Scheduler / cron / the managed DB's snapshot policy per deployment.
# Usage: powershell -ExecutionPolicy Bypass -File scripts/backup-db.ps1 [-Keep 14]
param([int]$Keep = 14)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$backupDir = Join-Path $root 'storage\backups'
New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

$envLines = Get-Content (Join-Path $root '.env')
$dbUrl = ($envLines | Where-Object { $_ -match '^DATABASE_URL=' } | Select-Object -First 1) -replace '^DATABASE_URL=', ''
$dbUrl = $dbUrl.Trim().Trim('"').Trim("'")
if (-not $dbUrl) { throw 'DATABASE_URL not found in .env' }
$dbName = ([Uri]$dbUrl).AbsolutePath.Trim('/')
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$target = Join-Path $backupDir "$dbName-$stamp.sql"

$pgDump = (Get-Command pg_dump -ErrorAction SilentlyContinue).Source
if (-not $pgDump) { $pgDump = 'C:\Program Files\PostgreSQL\17\bin\pg_dump.exe' }
& $pgDump --no-owner -d $dbUrl -f $target
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed with exit $LASTEXITCODE" }
Write-Host "Backup written: $target ($([math]::Round((Get-Item $target).Length / 1MB, 1)) MB)"

# Retention: keep the newest $Keep dumps.
Get-ChildItem $backupDir -Filter "$dbName-*.sql" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep | ForEach-Object {
  Remove-Item $_.FullName -Force
  Write-Host "Pruned old backup: $($_.Name)"
}
