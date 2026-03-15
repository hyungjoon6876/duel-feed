#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/compliance-gate.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/pass.json" <<'JSON'
{
  "items": [
    {
      "itemId": "SEC-001",
      "status": "pass",
      "severity": "high",
      "owner": "Security"
    },
    {
      "itemId": "SEC-002",
      "status": "open",
      "severity": "medium",
      "owner": "Ops",
      "next_review_at": "2099-01-01T00:00:00Z"
    }
  ]
}
JSON

cat > "$TMP_DIR/fail-blocker.json" <<'JSON'
{
  "items": [
    {
      "itemId": "SEC-ACCESS-ADMIN",
      "status": "open",
      "severity": "blocker",
      "owner": "Security"
    }
  ]
}
JSON

cat > "$TMP_DIR/fail-stale.json" <<'JSON'
{
  "items": [
    {
      "itemId": "SEC-ROTATION",
      "status": "pass",
      "severity": "low",
      "owner": "Ops",
      "next_review_at": "2020-01-01T00:00:00Z"
    }
  ]
}
JSON

NOW="2026-03-05T06:00:00Z"

NOW_ISO="$NOW" "$SCRIPT" "$TMP_DIR/pass.json" >/dev/null

if NOW_ISO="$NOW" "$SCRIPT" "$TMP_DIR/fail-blocker.json" >/dev/null 2>&1; then
  echo "expected fail-blocker to exit non-zero" >&2
  exit 1
fi

if NOW_ISO="$NOW" "$SCRIPT" "$TMP_DIR/fail-stale.json" >/dev/null 2>&1; then
  echo "expected fail-stale to exit non-zero" >&2
  exit 1
fi

echo "compliance-gate tests passed"
