param($log="C:\Users\hp\Documents\New folder\nexus ai\logs\frontend-out.log", $err="C:\Users\hp\Documents\New folder\nexus ai\logs\frontend-err.log")

Write-Host "Starting Next.js frontend on port 3001..."
Write-Host "Log: $log"
Write-Host "Err: $err"

# Redirect output
Write-Host "Redirecting output..."
cmd /c "cd C:\Users\hp\Documents\New folder\nexus ai\web && node .\node_modules\.bin\next start -p 3001 > `"$log`" 2 > `"$err`""

Write-Host "Started. Waiting 8 seconds..."
Start-Sleep 8
Write-Host "Checking frontend..."

# Check if running
$proc = Get-Process -Id (Get-Content "$env:TEMP\frontendproc.txt" -Raw) -ErrorAction SilentlyContinue
Write-Host "Process check done"
