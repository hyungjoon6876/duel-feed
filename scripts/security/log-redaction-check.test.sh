#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/security/log-redaction-check.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$TMP_DIR/pass" "$TMP_DIR/fail"

cat > "$TMP_DIR/pass/app.log" <<'LOG'
INFO request_id=req-123 endpoint=/api/v1/matches status=200
INFO user_id=uuid-redacted email_hash=9f3a7a
LOG

cat > "$TMP_DIR/fail/app.log" <<'LOG'
WARN Authorization: Bearer test.token.value
LOG

PASS_OUT="$TMP_DIR/pass-report.json"
FAIL_OUT="$TMP_DIR/fail-report.json"

"$SCRIPT" "$TMP_DIR/pass" "$PASS_OUT" >/dev/null

if [[ ! -s "$PASS_OUT" ]]; then
  echo "expected pass report to be generated" >&2
  exit 1
fi

if "$SCRIPT" "$TMP_DIR/fail" "$FAIL_OUT" >/dev/null 2>&1; then
  echo "expected fail case to return non-zero" >&2
  exit 1
fi

if [[ ! -s "$FAIL_OUT" ]]; then
  echo "expected fail report to be generated" >&2
  exit 1
fi

echo "log-redaction-check tests passed"
