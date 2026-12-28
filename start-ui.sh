#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22.5+ is required but was not found in PATH."
  echo "Download Node.js LTS from: https://nodejs.org/"
  exit 1
fi

if [ ! -d "node_modules/sharp" ]; then
  echo "Installing dependencies..."
  npm install --omit=dev || echo "[WARN] npm install had issues; continuing with built-in EXIF fallback."
fi

node scripts/setup.mjs
node server.mjs --open
