@echo off
title Traffix - Smart Traffic Intelligence
echo ======================================================
echo   Traffix - Smart Traffic Intelligence Command Center
echo ======================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Please install Node.js v20+ from https://nodejs.org/
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    copy ".env.example" ".env" >nul
    echo [INFO] Created .env from .env.example
  )
)

if not exist "node_modules" (
  echo [INFO] Installing dependencies (first run only)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

echo.
echo [INFO] Starting Traffix at http://localhost:3000 ...
start "" http://localhost:3000
call npm run dev
pause
