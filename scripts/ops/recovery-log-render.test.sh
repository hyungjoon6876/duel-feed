#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/recovery-log-render.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/recovery-verify-report.json" <<'EOF'
{
  "check": "recovery-verify",
  "status": "fail",
  "recordedAt": "2026-03-11T20:40:00Z",
  "artifactPath": "artifacts/release-gate/recovery-verify.log",
  "checks": [
    {"name":"api-readyz","status":"pass","detail":"count=3 url=https://api.example.com/readyz expected=200"},
    {"name":"web-home","status":"pass","detail":"count=3 url=https://app.example.com/ expected=200"},
    {"name":"queue-active-consumers","status":"pass","detail":"expected_min=1 actual=2"},
    {"name":"external-healthz","status":"pass","detail":"url=https://edge.example.com/healthz expected=200 actual=200"},
    {"name":"external-metrics","status":"fail","detail":"url=https://edge.example.com/metrics expected=403|404 actual=200"},
    {"name":"admin-unauthorized","status":"pass","detail":"url=https://api.example.com/api/v1/admin/reports expected=401|403 actual=403"}
  ]
}
EOF

OUTPUT="$($SCRIPT "$TMP_DIR/recovery-verify-report.json")"
printf '%s' "$OUTPUT" | grep -F -- '- Verification snapshot: fail @ 2026-03-11T20:40:00Z'
printf '%s' "$OUTPUT" | grep -F -- '- Evidence artifact: `artifacts/release-gate/recovery-verify.log`'
printf '%s' "$OUTPUT" | grep -F -- '- [x] `api /readyz` 3회 연속 200'
printf '%s' "$OUTPUT" | grep -F -- '- [ ] 외부 `/metrics` 403/404'
printf '%s' "$OUTPUT" | grep -F -- 'actual=200'

if "$SCRIPT" "$TMP_DIR/missing.json" >/dev/null 2>&1; then
  echo "expected missing report path to fail" >&2
  exit 1
fi

echo 'recovery-log-render tests passed'
