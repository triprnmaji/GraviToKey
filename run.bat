@echo off
setlocal
cd /d "%~dp0"
title GraviToKey - API Key Gateway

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

echo Starting GraviToKey at http://127.0.0.1:4310 ...
node dist\server.js
if errorlevel 1 (
  echo [ERROR] GraviToKey exited with an error.
  pause
  exit /b 1
)
endlocal
