#!/usr/bin/env bash
set -e

echo "======================================================"
echo "  Traffix - Smart Traffic Intelligence Command Center"
echo "======================================================"
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Please install Node.js v20+ from https://nodejs.org/"
  exit 1
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  cp .env.example .env
  echo "[INFO] Created .env from .env.example"
fi

if [ ! -d "node_modules" ]; then
  echo "[INFO] Installing dependencies (first run only)..."
  npm install
fi

echo ""
echo "[INFO] Starting Traffix at http://localhost:3000 ..."
(sleep 2 && (command -v open >/dev/null 2>&1 && open http://localhost:3000 || (command -v xdg-open >/dev/null 2>&1 && xdg-open http://localhost:3000 || true))) &
npm run dev
