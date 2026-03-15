#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/fr-status-gate.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/pass.md" <<'EOF'
# FR Status Board

## Critical FR Gate (must pass before release)

| FR | Status | AC | Evidence |
|---|---|---|---|
| FR-01 | Done | AC-01 | ok |
| FR-02 | Done | AC-02 | ok |

## Full FR Tracking
EOF

cat > "$TMP_DIR/fail.md" <<'EOF'
# FR Status Board

## Critical FR Gate (must pass before release)

| FR | Status | AC | Evidence |
|---|---|---|---|
| FR-01 | Done | AC-01 | ok |
| FR-06 | In Progress | AC-06 | pending |
| FR-21 | Blocked | AC-11 | pending |
EOF

cat > "$TMP_DIR/fail-missing-evidence.md" <<'EOF'
# FR Status Board

## Critical FR Gate (must pass before release)

| FR | Status | AC | Evidence |
|---|---|---|---|
| FR-01 | Done | AC-01 | ok |
| FR-06 | Done | AC-06 | pending |
| FR-21 | Done | - | ok |
EOF

"$SCRIPT" "$TMP_DIR/pass.md" >/dev/null

if "$SCRIPT" "$TMP_DIR/fail.md" >/dev/null 2>&1; then
  echo "expected non-Done FR gate to fail" >&2
  exit 1
fi

if "$SCRIPT" "$TMP_DIR/fail-missing-evidence.md" >/dev/null 2>&1; then
  echo "expected missing AC/evidence gate to fail" >&2
  exit 1
fi

echo "fr-status-gate tests passed"
