#!/usr/bin/env bash
# Start backend (FastAPI :8000) + schematic editor (Vite :5173) together.
# Ctrl+C stops both.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -x .venv/bin/uvicorn ] || { echo "Python env missing: run  bash scripts/bootstrap_ubuntu.sh"; exit 1; }
command -v npm >/dev/null || { echo "npm missing: run  sudo apt install -y nodejs npm"; exit 1; }
[ -d frontend/node_modules ] || (cd frontend && npm install)

for port in 8000 5173; do
  if ss -ltn "sport = :$port" 2>/dev/null | grep -q LISTEN; then
    echo "Port $port is already in use (an earlier server still running?). Stop it, e.g.:  fuser -k $port/tcp"
    exit 1
  fi
done

.venv/bin/uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000 &
BACKEND=$!
trap 'kill $BACKEND 2>/dev/null' EXIT INT TERM

echo
echo "  Editor:  http://127.0.0.1:5173    (Ctrl+C stops backend + editor)"
echo
cd frontend && npx vite --host 127.0.0.1 --port 5173 --strictPort
