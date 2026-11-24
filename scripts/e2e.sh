#!/usr/bin/env bash
# Browser end-to-end test on spare ports (8001/5174) with a throwaway database,
# so it never touches your dev servers or data/circuitforge.db. Needs Google Chrome
# (override with CHROME=/path/to/chrome).
set -euo pipefail
cd "$(dirname "$0")/.."
TMP=$(mktemp -d)
trap 'kill $(jobs -p) 2>/dev/null; rm -rf "$TMP"' EXIT
CF_DB="$TMP/e2e.db" .venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8001 > "$TMP/api.log" 2>&1 &
(cd frontend && CF_API_PORT=8001 exec ./node_modules/.bin/vite --host 127.0.0.1 --port 5174 --strictPort > "$TMP/vite.log" 2>&1) &
for _ in $(seq 1 60); do curl -sf http://127.0.0.1:5174/api/health >/dev/null && break; sleep 0.5; done
curl -sf http://127.0.0.1:5174/api/health >/dev/null || { echo "servers did not start"; cat "$TMP"/*.log; exit 1; }
cd frontend && node e2e/run.mjs "${1:-$TMP/e2e.png}"
