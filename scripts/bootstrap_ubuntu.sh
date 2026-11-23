#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python -m pytest -q
printf '\nPOC ready. Run: source .venv/bin/activate && uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000\n'
