#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="${ROOT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
PNPM_BIN="${PNPM_BIN:-pnpm}"
RG_BIN="${RG_BIN:-rg}"
API_FILTER="${API_FILTER:-@duel-feed/api}"
WORKER_MAIN_PATH="${WORKER_MAIN_PATH:-apps/worker/src/main.ts}"

cd "$ROOT_DIR"

echo "[api-quality-gate] typecheck: $API_FILTER"
"$PNPM_BIN" --filter "$API_FILTER" typecheck

echo "[api-quality-gate] test: $API_FILTER"
"$PNPM_BIN" --filter "$API_FILTER" test

echo "[api-quality-gate] stub scan: $WORKER_MAIN_PATH"
if "$RG_BIN" -n "stub:|MockAiProvider" "$WORKER_MAIN_PATH"; then
  echo "[api-quality-gate] FAIL  worker stub markers remain in $WORKER_MAIN_PATH" >&2
  exit 1
fi

echo "[api-quality-gate] PASS"
