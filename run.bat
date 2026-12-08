@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title GraviToKey - API Key Gateway

if "%PORT%"=="" set "PORT=4310"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22+ is required. Install from https://nodejs.org/
  pause
  exit /b 1
)

if not "%NO_OPEN%"=="1" cls
node scripts\boot-ui.mjs banner

if not exist "node_modules\" (
  node scripts\boot-ui.mjs step 1 3 "Installing dependencies..."
  call npm install --no-audit --no-fund --silent > "%TEMP%\gravitokey-install.log" 2>&1
  if errorlevel 1 (
    type "%TEMP%\gravitokey-install.log"
    node scripts\boot-ui.mjs err "npm install failed."
    pause
    exit /b 1
  )
  node scripts\boot-ui.mjs ok 1 3 "Dependencies installed"
) else (
  node scripts\boot-ui.mjs ok 1 3 "Dependencies ready"
)

node scripts\boot-ui.mjs step 2 3 "Building TypeScript..."
call npm run build --silent > "%TEMP%\gravitokey-build.log" 2>&1
if errorlevel 1 (
  type "%TEMP%\gravitokey-build.log"
  node scripts\boot-ui.mjs err "TypeScript build failed."
  pause
  exit /b 1
)
node scripts\boot-ui.mjs ok 2 3 "Build complete"

powershell -NoProfile -Command "$p = Get-NetTCPConnection -LocalPort %PORT% -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; $stopped = $false; foreach ($procId in $p) { $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue; if ($proc -and $proc.ProcessName -eq 'node') { Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue; $stopped = $true } }; if ($stopped) { Start-Sleep -Milliseconds 500; exit 10 }"
if errorlevel 10 (
  node scripts\boot-ui.mjs ok 3 3 "Replaced older server on port %PORT%"
) else (
  node scripts\boot-ui.mjs ok 3 3 "Port %PORT% ready"
)

echo.
set "GRAVITOKEY_BANNER_SHOWN=1"
node dist\server.js
if errorlevel 1 (
  echo.
  node scripts\boot-ui.mjs err "GraviToKey exited with an error."
  pause
  exit /b 1
)
endlocal
