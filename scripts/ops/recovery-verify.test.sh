#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/recovery-verify.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

MOCK_BIN="$TMP_DIR/bin"
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
url="${@: -1}"
counts_file="${MOCK_CURL_COUNTS_FILE:?}"
count_for() {
  local key="$1"
  if [[ -f "$counts_file" ]]; then
    awk -F= -v key="$key" '$1 == key { print $2 }' "$counts_file"
  fi
}
set_count() {
  local key="$1" value="$2"
  local tmp
  tmp="$(mktemp)"
  touch "$counts_file"
  awk -F= -v key="$key" -v value="$value" '$1 != key { print $0 }' "$counts_file" > "$tmp"
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  mv "$tmp" "$counts_file"
}
current="$(count_for "$url")"
current="${current:-0}"
next=$((current + 1))
set_count "$url" "$next"

status="500"
case "$url" in
  "https://api.example.com/readyz") status="200" ;;
  "https://alt-api.example.com/readyz") status="200" ;;
  "https://app.example.com/") status="200" ;;
  "https://edge.example.com/healthz") status="200" ;;
  "https://edge.example.com/metrics") status="404" ;;
  "https://metrics-401.example.com/healthz") status="200" ;;
  "https://metrics-401.example.com/metrics") status="401" ;;
  "https://api.example.com/api/v1/admin/reports") status="403" ;;
  "https://api.example.com/api/v1/admin/legal-requests") status="403" ;;
  "https://alt-api.example.com/api/v1/admin/reports") status="401" ;;
  "https://bad-edge.example.com/metrics") status="200" ;;
  *) status="500" ;;
esac
printf '%s' "$status"
EOF
chmod +x "$MOCK_BIN/curl"

COUNTS_FILE="$TMP_DIR/curl-counts.txt"
LOG_PATH="$TMP_DIR/recovery-verify.log"
REPORT_JSON_PATH="$TMP_DIR/recovery-verify-report.json"
touch "$COUNTS_FILE"

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
QUEUE_ACTIVE_CONSUMERS_CMD="printf '%s' '{\"metrics\":{\"queue\":{\"active\":3}}}'" \
QUEUE_ACTIVE_CONSUMERS_JSON_PATH='metrics.queue.active' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://alt-api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES='401,403' \
QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
ADMIN_UNAUTHORIZED_PATH='/api/v1/admin/legal-requests' \
QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

readyz_calls=$(awk -F= '$1 == "https://api.example.com/readyz" { print $2 }' "$COUNTS_FILE")
web_calls=$(awk -F= '$1 == "https://app.example.com/" { print $2 }' "$COUNTS_FILE")
alt_readyz_calls=$(awk -F= '$1 == "https://alt-api.example.com/readyz" { print $2 }' "$COUNTS_FILE")
[[ "$readyz_calls" == "9" ]] || { echo "expected 9 readyz calls across three successful api.example.com runs, got ${readyz_calls:-0}" >&2; exit 1; }
[[ "$web_calls" == "12" ]] || { echo "expected 12 web calls across four successful runs, got ${web_calls:-0}" >&2; exit 1; }
[[ "$alt_readyz_calls" == "3" ]] || { echo "expected 3 alt-api readyz calls for override run, got ${alt_readyz_calls:-0}" >&2; exit 1; }
python3 - <<'PY' "$REPORT_JSON_PATH" "$LOG_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
assert report["check"] == "recovery-verify"
assert report["status"] == "pass"
assert report["artifactPath"] == sys.argv[2]
assert report["externalMetricsAllowedStatuses"] == "403|404"
assert report["adminUnauthorizedPath"] == "/api/v1/admin/legal-requests"
checks = {item["name"]: item for item in report["checks"]}
assert checks["admin-unauthorized"]["detail"].endswith("/api/v1/admin/legal-requests expected=403 actual=403")
assert checks["queue-active-consumers"]["status"] == "pass"
assert checks["admin-unauthorized"]["status"] == "pass"
PY
grep -q '\[CHECK\] api-readyz #1' "$LOG_PATH"
grep -q '\[CHECK\] admin-unauthorized' "$LOG_PATH"

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://bad-edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected bad metrics status to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf nope' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected non-numeric queue consumer output to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_MIN='not-a-number' \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected invalid queue consumer minimum to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://metrics-401.example.com" \
  EXTERNAL_METRICS_ALLOWED_STATUSES='4O1' \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected invalid EXTERNAL_METRICS_ALLOWED_STATUSES to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  ADMIN_UNAUTHORIZED_PATH='admin/reports' \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected relative ADMIN_UNAUTHORIZED_PATH to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL="https://api.example.com" \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  REPORT_JSON_PATH_FILE="$TMP_DIR/report-json-path.txt" \
  REPORT_JSON_PATH_JSON_PATH='ops.reports.recovery' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing REPORT_JSON_PATH json path in file to fail" >&2
  exit 1
fi

ENV_FILE_PATH="$TMP_DIR/recovery.env"
cat > "$ENV_FILE_PATH" <<'EOF'
API_BASE_URL=https://api.example.com
APP_BASE_URL=https://app.example.com
EXTERNAL_BASE_URL=https://edge.example.com
QUEUE_ACTIVE_CONSUMERS_CMD=printf\ 2
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES=403
EXTERNAL_METRICS_ALLOWED_STATUSES=404
EOF

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
ENV_FILE="$ENV_FILE_PATH" \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

python3 - <<'PY' "$REPORT_JSON_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
assert report["externalMetricsAllowedStatuses"] == "404"
checks = {item["name"]: item for item in report["checks"]}
assert checks["queue-active-consumers"]["status"] == "pass"
assert checks["admin-unauthorized"]["status"] == "pass"
PY

REPORT_JSON_PATH_FROM_FILE="$TMP_DIR/recovery-verify-report-from-file.json"
printf '%s\n' "$REPORT_JSON_PATH_FROM_FILE" > "$TMP_DIR/report-json-path.txt"
PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
REPORT_JSON_PATH_FILE="$TMP_DIR/report-json-path.txt" \
"$SCRIPT" >/dev/null
[[ -f "$REPORT_JSON_PATH_FROM_FILE" ]] || { echo "expected REPORT_JSON_PATH_FILE target to be written" >&2; exit 1; }

REPORT_JSON_PATH_FROM_JSON="$TMP_DIR/recovery-verify-report-from-json.json"
PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL="https://api.example.com" \
APP_BASE_URL="https://app.example.com" \
EXTERNAL_BASE_URL="https://edge.example.com" \
QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
REPORT_JSON_PATH_JSON='{"ops":{"reports":{"recovery":"'"$REPORT_JSON_PATH_FROM_JSON"'"}}}' \
REPORT_JSON_PATH_JSON_PATH='ops.reports.recovery' \
"$SCRIPT" >/dev/null
[[ -f "$REPORT_JSON_PATH_FROM_JSON" ]] || { echo "expected REPORT_JSON_PATH_JSON target to be written" >&2; exit 1; }

printf '%s\n' 'https://alt-api.example.com' > "$TMP_DIR/api-base-url.txt"
printf '%s\n' 'https://app.example.com' > "$TMP_DIR/app-base-url.txt"
printf '%s\n' 'https://metrics-401.example.com' > "$TMP_DIR/external-base-url.txt"
printf '%s\n' '3' > "$TMP_DIR/queue-active-consumers-min.txt"
printf '%s\n' 'printf 3' > "$TMP_DIR/queue-active-consumers-cmd.txt"
printf '%s\n' '401,403' > "$TMP_DIR/admin-statuses.txt"
printf '%s\n' '401' > "$TMP_DIR/external-metrics-statuses.txt"
printf '%s\n' '/api/v1/admin/reports' > "$TMP_DIR/admin-path.txt"

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL_FILE="$TMP_DIR/api-base-url.txt" \
APP_BASE_URL_FILE="$TMP_DIR/app-base-url.txt" \
EXTERNAL_BASE_URL_FILE="$TMP_DIR/external-base-url.txt" \
QUEUE_ACTIVE_CONSUMERS_MIN_FILE="$TMP_DIR/queue-active-consumers-min.txt" \
QUEUE_ACTIVE_CONSUMERS_CMD_FILE="$TMP_DIR/queue-active-consumers-cmd.txt" \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE="$TMP_DIR/admin-statuses.txt" \
EXTERNAL_METRICS_ALLOWED_STATUSES_FILE="$TMP_DIR/external-metrics-statuses.txt" \
ADMIN_UNAUTHORIZED_PATH_FILE="$TMP_DIR/admin-path.txt" \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

python3 - <<'PY' "$REPORT_JSON_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
assert report["apiBaseUrl"] == "https://alt-api.example.com"
assert report["appBaseUrl"] == "https://app.example.com"
assert report["externalBaseUrl"] == "https://metrics-401.example.com"
assert report["queueActiveConsumersMin"] == 3
assert report["externalMetricsAllowedStatuses"] == "401"
assert report["adminUnauthorizedPath"] == "/api/v1/admin/reports"
checks = {item["name"]: item for item in report["checks"]}
assert checks["queue-active-consumers"]["status"] == "pass"
assert checks["admin-unauthorized"]["status"] == "pass"
PY

cat > "$TMP_DIR/recovery-values.json" <<'EOF'
{
  "api": { "baseUrl": "https://alt-api.example.com" },
  "app": { "baseUrl": "https://app.example.com" },
  "external": { "baseUrl": "https://metrics-401.example.com", "metricsAllowedStatuses": "401" },
  "queue": { "min": "3", "command": "printf 3" },
  "admin": { "statuses": "401,403", "path": "/api/v1/admin/reports" }
}
EOF

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL_FILE="$TMP_DIR/recovery-values.json" \
API_BASE_URL_JSON_PATH='api.baseUrl' \
APP_BASE_URL_FILE="$TMP_DIR/recovery-values.json" \
APP_BASE_URL_JSON_PATH='app.baseUrl' \
EXTERNAL_BASE_URL_FILE="$TMP_DIR/recovery-values.json" \
EXTERNAL_BASE_URL_JSON_PATH='external.baseUrl' \
EXTERNAL_METRICS_ALLOWED_STATUSES_FILE="$TMP_DIR/recovery-values.json" \
EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH='external.metricsAllowedStatuses' \
QUEUE_ACTIVE_CONSUMERS_MIN_FILE="$TMP_DIR/recovery-values.json" \
QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH='queue.min' \
QUEUE_ACTIVE_CONSUMERS_CMD_FILE="$TMP_DIR/recovery-values.json" \
QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH='queue.command' \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE="$TMP_DIR/recovery-values.json" \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH='admin.statuses' \
ADMIN_UNAUTHORIZED_PATH_FILE="$TMP_DIR/recovery-values.json" \
ADMIN_UNAUTHORIZED_PATH_JSON_PATH='admin.path' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

python3 - <<'PY' "$REPORT_JSON_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
assert report["apiBaseUrl"] == "https://alt-api.example.com"
assert report["appBaseUrl"] == "https://app.example.com"
assert report["externalBaseUrl"] == "https://metrics-401.example.com"
assert report["queueActiveConsumersMin"] == 3
assert report["externalMetricsAllowedStatuses"] == "401"
assert report["adminUnauthorizedPath"] == "/api/v1/admin/reports"
checks = {item["name"]: item for item in report["checks"]}
assert checks["queue-active-consumers"]["status"] == "pass"
assert checks["admin-unauthorized"]["status"] == "pass"
PY

INLINE_JSON='{"api":{"baseUrl":"https://alt-api.example.com"},"app":{"baseUrl":"https://app.example.com"},"external":{"baseUrl":"https://metrics-401.example.com","metricsAllowedStatuses":"401"},"queue":{"min":"3","command":"printf 3"},"admin":{"statuses":"401,403","path":"/api/v1/admin/reports"}}'

PATH="$MOCK_BIN:$PATH" \
MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
API_BASE_URL_JSON="$INLINE_JSON" \
API_BASE_URL_JSON_PATH='api.baseUrl' \
APP_BASE_URL_JSON="$INLINE_JSON" \
APP_BASE_URL_JSON_PATH='app.baseUrl' \
EXTERNAL_BASE_URL_JSON="$INLINE_JSON" \
EXTERNAL_BASE_URL_JSON_PATH='external.baseUrl' \
EXTERNAL_METRICS_ALLOWED_STATUSES_JSON="$INLINE_JSON" \
EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH='external.metricsAllowedStatuses' \
QUEUE_ACTIVE_CONSUMERS_MIN_JSON="$INLINE_JSON" \
QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH='queue.min' \
QUEUE_ACTIVE_CONSUMERS_CMD_JSON="$INLINE_JSON" \
QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH='queue.command' \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON="$INLINE_JSON" \
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH='admin.statuses' \
ADMIN_UNAUTHORIZED_PATH_JSON="$INLINE_JSON" \
ADMIN_UNAUTHORIZED_PATH_JSON_PATH='admin.path' \
ARTIFACT_PATH="$LOG_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

python3 - <<'PY' "$REPORT_JSON_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
assert report["apiBaseUrl"] == "https://alt-api.example.com"
assert report["externalMetricsAllowedStatuses"] == "401"
checks = {item["name"]: item for item in report["checks"]}
assert checks["queue-active-consumers"]["status"] == "pass"
assert checks["admin-unauthorized"]["status"] == "pass"
PY

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL_FILE="$TMP_DIR/recovery-values.json" \
  API_BASE_URL_JSON_PATH='api.missing' \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing API_BASE_URL_JSON_PATH to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  API_BASE_URL_JSON="$INLINE_JSON" \
  API_BASE_URL_JSON_PATH='api.missing' \
  APP_BASE_URL="https://app.example.com" \
  EXTERNAL_BASE_URL="https://edge.example.com" \
  QUEUE_ACTIVE_CONSUMERS_CMD='printf 2' \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing API_BASE_URL_JSON inline path to fail" >&2
  exit 1
fi

if PATH="$MOCK_BIN:$PATH" \
  MOCK_CURL_COUNTS_FILE="$COUNTS_FILE" \
  ENV_FILE="$TMP_DIR/missing.env" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing env file to fail" >&2
  exit 1
fi

echo "recovery-verify tests passed"
