@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22.5+ is required but was not found in PATH.
  echo Download Node.js LTS from: https://nodejs.org/
  pause
  exit /b 1
)

if not exist "node_modules\sharp" (
  echo Installing dependencies...
  call npm install --omit=dev
  if errorlevel 1 (
    echo [WARN] npm install had issues; continuing with built-in EXIF fallback.
  )
)

node scripts\setup.mjs
if errorlevel 1 (
  pause
  exit /b 1
)

node server.mjs --open
