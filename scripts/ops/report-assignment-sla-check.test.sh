#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/report-assignment-sla-check.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

# dry-run stays non-destructive and documents alert/report hook usage
ALERT_COMMAND='echo should-not-run' REPORT_PATH="$TMP_DIR/dry-run.json" "$SCRIPT" --dry-run >"$TMP_DIR/dry-run.out"
grep -q "would execute ALERT_COMMAND" "$TMP_DIR/dry-run.out"
grep -q "would write JSON report to REPORT_PATH" "$TMP_DIR/dry-run.out"

# mock psql so the script can run without a real database
cat > "$TMP_DIR/psql" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf '42000|7\n'
EOF
chmod +x "$TMP_DIR/psql"

ALERT_CAPTURE="$TMP_DIR/alert.env"
REPORT_JSON="$TMP_DIR/report.json"
set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://example' BREACH_THRESHOLD=5 REPORT_PATH="$REPORT_JSON" ALERT_COMMAND='printf "%s|%s|%s|%s|%s\n" "$SLA_P95_MS" "$SLA_BREACH_COUNT" "$SLA_BREACH_THRESHOLD" "$SLA_WINDOW_MINUTES" "$SLA_LOOKBACK_HOURS" > "'$ALERT_CAPTURE'"' "$SCRIPT" >"$TMP_DIR/run.out" 2>"$TMP_DIR/run.err"
status=$?
set -e

if [[ "$status" -ne 2 ]]; then
  echo "expected alert exit code 2, got $status" >&2
  exit 1
fi

grep -q '^report_assignment_latency_ms 42000$' "$TMP_DIR/run.out"
grep -q '^report_assignment_sla_breach_total 7$' "$TMP_DIR/run.out"
grep -q '^\[ALERT\] report assignment SLA breaches=7 (threshold=5)$' "$TMP_DIR/run.err"
grep -q '^42000|7|5|15|24$' "$ALERT_CAPTURE"
python3 - <<'PY' "$REPORT_JSON"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report["status"] == "alert"
assert report["metrics"] == {"p95LatencyMs": 42000.0, "breachCount": 7}
assert report["thresholds"] == {"breachCount": 5, "windowMinutes": 15, "lookbackHours": 24}
assert report["recordedAt"].endswith("Z")
PY

cat > "$TMP_DIR/live.env" <<'EOF'
DATABASE_URL=postgresql://env-file-host
EOF
OK_REPORT_JSON="$TMP_DIR/ok-report.json"
ENV_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" ENV_FILE="$TMP_DIR/live.env" BREACH_THRESHOLD=10 REPORT_PATH="$OK_REPORT_JSON" "$SCRIPT")"
printf '%s' "$ENV_FILE_OUTPUT" | grep -q '^report_assignment_latency_ms 42000$'
printf '%s' "$ENV_FILE_OUTPUT" | grep -q '^report_assignment_sla_breach_total 7$'
python3 - <<'PY' "$OK_REPORT_JSON"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report["status"] == "ok"
assert report["metrics"]["breachCount"] == 7
assert report["thresholds"]["breachCount"] == 10
PY

printf 'postgresql://db-file-host\n' > "$TMP_DIR/database-url.secret"
DB_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.secret" BREACH_THRESHOLD=10 "$SCRIPT")"
printf '%s' "$DB_FILE_OUTPUT" | grep -q '^report_assignment_latency_ms 42000$'
printf '%s' "$DB_FILE_OUTPUT" | grep -q '^report_assignment_sla_breach_total 7$'

cat > "$TMP_DIR/database-url.json" <<'EOF'
{"secrets":{"db":{"url":"postgresql://json-host"}}}
EOF
DB_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.url' BREACH_THRESHOLD=10 "$SCRIPT")"
printf '%s' "$DB_JSON_OUTPUT" | grep -q '^report_assignment_latency_ms 42000$'
printf '%s' "$DB_JSON_OUTPUT" | grep -q '^report_assignment_sla_breach_total 7$'

INLINE_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' DATABASE_URL_JSON_PATH='secrets.db.url' BREACH_THRESHOLD=10 "$SCRIPT")"
printf '%s' "$INLINE_JSON_OUTPUT" | grep -q '^report_assignment_latency_ms 42000$'
printf '%s' "$INLINE_JSON_OUTPUT" | grep -q '^report_assignment_sla_breach_total 7$'

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' "$SCRIPT" >"$TMP_DIR/missing-inline-db-json-path.out" 2>"$TMP_DIR/missing-inline-db-json-path.err"
missing_inline_db_json_path_status=$?
set -e
if [[ "$missing_inline_db_json_path_status" -eq 0 ]]; then
  echo "expected inline DATABASE_URL_JSON without path to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set$' "$TMP_DIR/missing-inline-db-json-path.err"

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.missing' "$SCRIPT" >"$TMP_DIR/missing-db-json.out" 2>"$TMP_DIR/missing-db-json.err"
missing_db_json_status=$?
set -e
if [[ "$missing_db_json_status" -eq 0 ]]; then
  echo "expected missing DATABASE_URL_JSON_PATH to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_JSON_PATH not found or not a non-empty string: secrets.db.missing$' "$TMP_DIR/missing-db-json.err"

set +e
ENV_FILE="$TMP_DIR/missing.env" "$SCRIPT" >"$TMP_DIR/missing-env.out" 2>"$TMP_DIR/missing-env.err"
missing_env_status=$?
set -e
if [[ "$missing_env_status" -eq 0 ]]; then
  echo "expected missing env file to fail" >&2
  exit 1
fi
grep -q '^env file not found: ' "$TMP_DIR/missing-env.err"

set +e
DATABASE_URL_FILE="$TMP_DIR/missing.secret" "$SCRIPT" >"$TMP_DIR/missing-db-file.out" 2>"$TMP_DIR/missing-db-file.err"
missing_db_file_status=$?
set -e
if [[ "$missing_db_file_status" -eq 0 ]]; then
  echo "expected missing DATABASE_URL_FILE to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_FILE not found: ' "$TMP_DIR/missing-db-file.err"

echo "report-assignment-sla-check tests passed"
