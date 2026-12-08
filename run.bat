@echo off
setlocal
cd /d "%~dp0"
title GraviToKey - API Key Gateway

if "%PORT%"=="" set "PORT=4310"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

echo Building GraviToKey...
call npm run build
if errorlevel 1 (
  echo [ERROR] Build failed.
  pause
  exit /b 1
)

powershell -NoProfile -Command "$p = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; $stopped = $false; foreach ($procId in $p) { $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue; if ($proc -and $proc.ProcessName -eq 'node') { Write-Host ('Stopping existing GraviToKey server (PID ' + $procId + ')...'); Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue; $stopped = $true } }; if ($stopped) { Start-Sleep -Milliseconds 500 }"

echo Starting GraviToKey at http://127.0.0.1:%PORT% ...
node dist\server.js
if errorlevel 1 (
  echo [ERROR] GraviToKey exited with an error.
  pause
  exit /b 1
)
endlocal
