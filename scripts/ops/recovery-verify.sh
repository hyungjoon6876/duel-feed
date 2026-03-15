#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-}"
API_BASE_URL="${API_BASE_URL:-}"
API_BASE_URL_FILE="${API_BASE_URL_FILE:-}"
API_BASE_URL_JSON="${API_BASE_URL_JSON:-}"
API_BASE_URL_JSON_PATH="${API_BASE_URL_JSON_PATH:-}"
APP_BASE_URL="${APP_BASE_URL:-}"
APP_BASE_URL_FILE="${APP_BASE_URL_FILE:-}"
APP_BASE_URL_JSON="${APP_BASE_URL_JSON:-}"
APP_BASE_URL_JSON_PATH="${APP_BASE_URL_JSON_PATH:-}"
EXTERNAL_BASE_URL="${EXTERNAL_BASE_URL:-}"
EXTERNAL_BASE_URL_FILE="${EXTERNAL_BASE_URL_FILE:-}"
EXTERNAL_BASE_URL_JSON="${EXTERNAL_BASE_URL_JSON:-}"
EXTERNAL_BASE_URL_JSON_PATH="${EXTERNAL_BASE_URL_JSON_PATH:-}"
REPEAT_COUNT="${REPEAT_COUNT:-3}"
CURL_MAX_TIME="${CURL_MAX_TIME:-10}"
QUEUE_ACTIVE_CONSUMERS_MIN="${QUEUE_ACTIVE_CONSUMERS_MIN:-}"
QUEUE_ACTIVE_CONSUMERS_MIN_FILE="${QUEUE_ACTIVE_CONSUMERS_MIN_FILE:-}"
QUEUE_ACTIVE_CONSUMERS_MIN_JSON="${QUEUE_ACTIVE_CONSUMERS_MIN_JSON:-}"
QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH="${QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH:-}"
QUEUE_ACTIVE_CONSUMERS_CMD="${QUEUE_ACTIVE_CONSUMERS_CMD:-}"
QUEUE_ACTIVE_CONSUMERS_CMD_FILE="${QUEUE_ACTIVE_CONSUMERS_CMD_FILE:-}"
QUEUE_ACTIVE_CONSUMERS_CMD_JSON="${QUEUE_ACTIVE_CONSUMERS_CMD_JSON:-}"
QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH="${QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH:-}"
QUEUE_ACTIVE_CONSUMERS_JSON_PATH="${QUEUE_ACTIVE_CONSUMERS_JSON_PATH:-}"
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES:-}"
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE:-}"
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON:-}"
ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH:-}"
EXTERNAL_METRICS_ALLOWED_STATUSES="${EXTERNAL_METRICS_ALLOWED_STATUSES:-}"
EXTERNAL_METRICS_ALLOWED_STATUSES_FILE="${EXTERNAL_METRICS_ALLOWED_STATUSES_FILE:-}"
EXTERNAL_METRICS_ALLOWED_STATUSES_JSON="${EXTERNAL_METRICS_ALLOWED_STATUSES_JSON:-}"
EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH="${EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH:-}"
ADMIN_UNAUTHORIZED_PATH="${ADMIN_UNAUTHORIZED_PATH:-}"
ADMIN_UNAUTHORIZED_PATH_FILE="${ADMIN_UNAUTHORIZED_PATH_FILE:-}"
ADMIN_UNAUTHORIZED_PATH_JSON="${ADMIN_UNAUTHORIZED_PATH_JSON:-}"
ADMIN_UNAUTHORIZED_PATH_JSON_PATH="${ADMIN_UNAUTHORIZED_PATH_JSON_PATH:-}"
ARTIFACT_PATH="${ARTIFACT_PATH:-}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-${RECOVERY_VERIFY_ARTIFACT_PATH:-}}"
REPORT_JSON_PATH_FILE="${REPORT_JSON_PATH_FILE:-}"
REPORT_JSON_PATH_JSON="${REPORT_JSON_PATH_JSON:-}"
REPORT_JSON_PATH_JSON_PATH="${REPORT_JSON_PATH_JSON_PATH:-}"

CHECK_RESULTS=()
ADMIN_UNAUTHORIZED_ALLOWED_STATUS_LABEL=''
EXTERNAL_METRICS_ALLOWED_STATUS_LABEL=''
ADMIN_UNAUTHORIZED_ALLOWED_STATUS_CSV=''
EXTERNAL_METRICS_ALLOWED_STATUS_CSV=''

record_check_result() {
  local name="$1" status="$2" detail="$3"
  CHECK_RESULTS+=("$name|$status|$detail")
}

write_report_json() {
  local status="$1"
  local exit_code="$2"

  [[ -n "$REPORT_JSON_PATH" ]] || return 0

  local report_dir
  report_dir="$(dirname "$REPORT_JSON_PATH")"
  mkdir -p "$report_dir"

  local generated_at
  generated_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

  {
    printf '{\n'
    printf '  "check": "recovery-verify",\n'
    printf '  "status": "%s",\n' "$status"
    printf '  "exitCode": %s,\n' "$exit_code"
    printf '  "recordedAt": "%s",\n' "$generated_at"
    printf '  "artifactPath": %s,\n' "$(printf '%s' "${ARTIFACT_PATH:-}" | python3 -c 'import json,sys; value=sys.stdin.read(); print("null" if value == "" else json.dumps(value))')"
    printf '  "apiBaseUrl": "%s",\n' "$API_BASE_URL"
    printf '  "appBaseUrl": "%s",\n' "$APP_BASE_URL"
    printf '  "externalBaseUrl": "%s",\n' "$EXTERNAL_BASE_URL"
    printf '  "repeatCount": %s,\n' "$REPEAT_COUNT"
    printf '  "queueActiveConsumersMin": %s,\n' "$QUEUE_ACTIVE_CONSUMERS_MIN"
    printf '  "externalMetricsAllowedStatuses": "%s",\n' "$EXTERNAL_METRICS_ALLOWED_STATUS_LABEL"
    printf '  "adminUnauthorizedPath": "%s",\n' "$ADMIN_UNAUTHORIZED_PATH"
    printf '  "checks": [\n'

    local i entry name item_status detail escaped_detail
    for ((i = 0; i < ${#CHECK_RESULTS[@]}; i++)); do
      entry="${CHECK_RESULTS[$i]}"
      IFS='|' read -r name item_status detail <<< "$entry"
      escaped_detail="$(printf '%s' "$detail" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')"
      printf '    {"name":"%s","status":"%s","detail":%s}' "$name" "$item_status" "$escaped_detail"
      if (( i + 1 < ${#CHECK_RESULTS[@]} )); then
        printf ','
      fi
      printf '\n'
    done

    printf '  ]\n'
    printf '}\n'
  } > "$REPORT_JSON_PATH"
}

usage() {
  cat <<'USAGE'
Usage: scripts/ops/recovery-verify.sh

Required env:
  API_BASE_URL               e.g. https://api.example.com
  APP_BASE_URL               e.g. https://app.example.com

Optional env:
  ENV_FILE                   shell env file to source before reading API/APP/queue settings
  API_BASE_URL_FILE          optional file containing API_BASE_URL
  API_BASE_URL_JSON          optional JSON string containing API_BASE_URL at API_BASE_URL_JSON_PATH
  API_BASE_URL_JSON_PATH     dot path to extract API_BASE_URL from API_BASE_URL_FILE/API_BASE_URL_JSON JSON
  APP_BASE_URL_FILE          optional file containing APP_BASE_URL
  APP_BASE_URL_JSON          optional JSON string containing APP_BASE_URL at APP_BASE_URL_JSON_PATH
  APP_BASE_URL_JSON_PATH     dot path to extract APP_BASE_URL from APP_BASE_URL_FILE/APP_BASE_URL_JSON JSON
  EXTERNAL_BASE_URL          base URL for external edge checks (defaults to API_BASE_URL)
  EXTERNAL_BASE_URL_FILE     optional file containing EXTERNAL_BASE_URL
  EXTERNAL_BASE_URL_JSON     optional JSON string containing EXTERNAL_BASE_URL at EXTERNAL_BASE_URL_JSON_PATH
  EXTERNAL_BASE_URL_JSON_PATH dot path to extract EXTERNAL_BASE_URL from EXTERNAL_BASE_URL_FILE/EXTERNAL_BASE_URL_JSON JSON
  REPEAT_COUNT               repeated success count for /readyz and web / (default: 3)
  CURL_MAX_TIME              curl timeout seconds (default: 10)
  QUEUE_ACTIVE_CONSUMERS_CMD            shell command that prints active consumer count
  QUEUE_ACTIVE_CONSUMERS_CMD_FILE       optional file containing QUEUE_ACTIVE_CONSUMERS_CMD
  QUEUE_ACTIVE_CONSUMERS_CMD_JSON       optional JSON string containing QUEUE_ACTIVE_CONSUMERS_CMD at QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH
  QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH  dot path to extract QUEUE_ACTIVE_CONSUMERS_CMD from QUEUE_ACTIVE_CONSUMERS_CMD_FILE/QUEUE_ACTIVE_CONSUMERS_CMD_JSON JSON
  QUEUE_ACTIVE_CONSUMERS_JSON_PATH      optional dot path for JSON command output (e.g. metrics.queue.active)
  QUEUE_ACTIVE_CONSUMERS_MIN            minimum active consumer count (default: 1)
  QUEUE_ACTIVE_CONSUMERS_MIN_FILE       optional file containing QUEUE_ACTIVE_CONSUMERS_MIN
  QUEUE_ACTIVE_CONSUMERS_MIN_JSON       optional JSON string containing QUEUE_ACTIVE_CONSUMERS_MIN at QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH
  QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH  dot path to extract QUEUE_ACTIVE_CONSUMERS_MIN from QUEUE_ACTIVE_CONSUMERS_MIN_FILE/QUEUE_ACTIVE_CONSUMERS_MIN_JSON JSON
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES   comma-separated allowed statuses for admin route check (default: 403)
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE optional file containing ADMIN_UNAUTHORIZED_ALLOWED_STATUSES
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON optional JSON string containing ADMIN_UNAUTHORIZED_ALLOWED_STATUSES at ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH dot path to extract ADMIN_UNAUTHORIZED_ALLOWED_STATUSES from ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE/ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON JSON
  EXTERNAL_METRICS_ALLOWED_STATUSES     comma-separated allowed statuses for external /metrics check (default: 403,404)
  EXTERNAL_METRICS_ALLOWED_STATUSES_FILE optional file containing EXTERNAL_METRICS_ALLOWED_STATUSES
  EXTERNAL_METRICS_ALLOWED_STATUSES_JSON optional JSON string containing EXTERNAL_METRICS_ALLOWED_STATUSES at EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH
  EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH dot path to extract EXTERNAL_METRICS_ALLOWED_STATUSES from EXTERNAL_METRICS_ALLOWED_STATUSES_FILE/EXTERNAL_METRICS_ALLOWED_STATUSES_JSON JSON
  ADMIN_UNAUTHORIZED_PATH               admin route path checked for unauthorized access (default: /api/v1/admin/reports)
  ADMIN_UNAUTHORIZED_PATH_FILE          optional file containing ADMIN_UNAUTHORIZED_PATH
  ADMIN_UNAUTHORIZED_PATH_JSON          optional JSON string containing ADMIN_UNAUTHORIZED_PATH at ADMIN_UNAUTHORIZED_PATH_JSON_PATH
  ADMIN_UNAUTHORIZED_PATH_JSON_PATH     dot path to extract ADMIN_UNAUTHORIZED_PATH from ADMIN_UNAUTHORIZED_PATH_FILE/ADMIN_UNAUTHORIZED_PATH_JSON JSON
  ARTIFACT_PATH                         optional stdout/stderr log capture path
  REPORT_JSON_PATH                      optional summary JSON output path
  REPORT_JSON_PATH_FILE                 optional file containing REPORT_JSON_PATH
  REPORT_JSON_PATH_JSON                 optional JSON string containing REPORT_JSON_PATH at REPORT_JSON_PATH_JSON_PATH
  REPORT_JSON_PATH_JSON_PATH            dot path to extract REPORT_JSON_PATH from REPORT_JSON_PATH_FILE/REPORT_JSON_PATH_JSON JSON
  RECOVERY_VERIFY_ARTIFACT_PATH         deprecated alias of REPORT_JSON_PATH

Checks:
- api /readyz repeated 200
- web / repeated 200
- queue active consumer >= minimum (when QUEUE_ACTIVE_CONSUMERS_CMD is set)
- external /healthz 200
- external /metrics status matches EXTERNAL_METRICS_ALLOWED_STATUSES (default: 403,404)
- admin path unauthorized status matches ADMIN_UNAUTHORIZED_ALLOWED_STATUSES (default: 403)
USAGE
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

read_env_file_value() {
  local path="$1"
  if [[ -z "$path" ]]; then
    return 0
  fi
  if [[ ! -f "$path" ]]; then
    echo "env value file not found: $path" >&2
    exit 1
  fi
  tr -d '\r' < "$path" | head -n 1
}

read_json_value() {
  local json_input="$1" json_path="$2"
  if [[ -z "$json_input" || -z "$json_path" ]]; then
    return 0
  fi

  JSON_INPUT="$json_input" JSON_VALUE_PATH="$json_path" python3 - <<'PY'
import json
import os
import sys

json_path = [segment for segment in os.environ['JSON_VALUE_PATH'].split('.') if segment]
value = json.loads(os.environ['JSON_INPUT'])
for segment in json_path:
    if not isinstance(value, dict) or segment not in value:
        print(f"json path not found: {os.environ['JSON_VALUE_PATH']}", file=sys.stderr)
        sys.exit(1)
    value = value[segment]
if not isinstance(value, str) or not value.strip():
    print(f"json path must resolve to a non-empty string: {os.environ['JSON_VALUE_PATH']}", file=sys.stderr)
    sys.exit(1)
sys.stdout.write(value.strip())
PY
}

read_json_file_value() {
  local path="$1" json_path="$2"
  if [[ -z "$path" || -z "$json_path" ]]; then
    return 0
  fi
  if [[ ! -f "$path" ]]; then
    echo "env value file not found: $path" >&2
    exit 1
  fi

  read_json_value "$(cat "$path")" "$json_path"
}

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "env file not found: $ENV_FILE" >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a

  API_BASE_URL="${API_BASE_URL:-$API_BASE_URL}"
  API_BASE_URL_FILE="${API_BASE_URL_FILE:-$API_BASE_URL_FILE}"
  API_BASE_URL_JSON="${API_BASE_URL_JSON:-$API_BASE_URL_JSON}"
  API_BASE_URL_JSON_PATH="${API_BASE_URL_JSON_PATH:-$API_BASE_URL_JSON_PATH}"
  APP_BASE_URL="${APP_BASE_URL:-$APP_BASE_URL}"
  APP_BASE_URL_FILE="${APP_BASE_URL_FILE:-$APP_BASE_URL_FILE}"
  APP_BASE_URL_JSON="${APP_BASE_URL_JSON:-$APP_BASE_URL_JSON}"
  APP_BASE_URL_JSON_PATH="${APP_BASE_URL_JSON_PATH:-$APP_BASE_URL_JSON_PATH}"
  EXTERNAL_BASE_URL="${EXTERNAL_BASE_URL:-$EXTERNAL_BASE_URL}"
  EXTERNAL_BASE_URL_FILE="${EXTERNAL_BASE_URL_FILE:-$EXTERNAL_BASE_URL_FILE}"
  EXTERNAL_BASE_URL_JSON="${EXTERNAL_BASE_URL_JSON:-$EXTERNAL_BASE_URL_JSON}"
  EXTERNAL_BASE_URL_JSON_PATH="${EXTERNAL_BASE_URL_JSON_PATH:-$EXTERNAL_BASE_URL_JSON_PATH}"
  QUEUE_ACTIVE_CONSUMERS_MIN="${QUEUE_ACTIVE_CONSUMERS_MIN:-$QUEUE_ACTIVE_CONSUMERS_MIN}"
  QUEUE_ACTIVE_CONSUMERS_MIN_FILE="${QUEUE_ACTIVE_CONSUMERS_MIN_FILE:-$QUEUE_ACTIVE_CONSUMERS_MIN_FILE}"
  QUEUE_ACTIVE_CONSUMERS_MIN_JSON="${QUEUE_ACTIVE_CONSUMERS_MIN_JSON:-$QUEUE_ACTIVE_CONSUMERS_MIN_JSON}"
  QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH="${QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH:-$QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH}"
  QUEUE_ACTIVE_CONSUMERS_CMD="${QUEUE_ACTIVE_CONSUMERS_CMD:-$QUEUE_ACTIVE_CONSUMERS_CMD}"
  QUEUE_ACTIVE_CONSUMERS_CMD_FILE="${QUEUE_ACTIVE_CONSUMERS_CMD_FILE:-$QUEUE_ACTIVE_CONSUMERS_CMD_FILE}"
  QUEUE_ACTIVE_CONSUMERS_CMD_JSON="${QUEUE_ACTIVE_CONSUMERS_CMD_JSON:-$QUEUE_ACTIVE_CONSUMERS_CMD_JSON}"
  QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH="${QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH:-$QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH}"
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES:-$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES}"
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE:-$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE}"
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON:-$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON}"
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH="${ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH:-$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH}"
  EXTERNAL_METRICS_ALLOWED_STATUSES="${EXTERNAL_METRICS_ALLOWED_STATUSES:-$EXTERNAL_METRICS_ALLOWED_STATUSES}"
  EXTERNAL_METRICS_ALLOWED_STATUSES_FILE="${EXTERNAL_METRICS_ALLOWED_STATUSES_FILE:-$EXTERNAL_METRICS_ALLOWED_STATUSES_FILE}"
  EXTERNAL_METRICS_ALLOWED_STATUSES_JSON="${EXTERNAL_METRICS_ALLOWED_STATUSES_JSON:-$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON}"
  EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH="${EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH:-$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH}"
  ADMIN_UNAUTHORIZED_PATH="${ADMIN_UNAUTHORIZED_PATH:-$ADMIN_UNAUTHORIZED_PATH}"
  ADMIN_UNAUTHORIZED_PATH_FILE="${ADMIN_UNAUTHORIZED_PATH_FILE:-$ADMIN_UNAUTHORIZED_PATH_FILE}"
  ADMIN_UNAUTHORIZED_PATH_JSON="${ADMIN_UNAUTHORIZED_PATH_JSON:-$ADMIN_UNAUTHORIZED_PATH_JSON}"
  ADMIN_UNAUTHORIZED_PATH_JSON_PATH="${ADMIN_UNAUTHORIZED_PATH_JSON_PATH:-$ADMIN_UNAUTHORIZED_PATH_JSON_PATH}"
fi

if [[ -z "$API_BASE_URL" && -n "$API_BASE_URL_JSON" ]]; then
  API_BASE_URL="$(read_json_value "$API_BASE_URL_JSON" "$API_BASE_URL_JSON_PATH")"
fi
if [[ -z "$API_BASE_URL" && -n "$API_BASE_URL_FILE" ]]; then
  if [[ -n "$API_BASE_URL_JSON_PATH" ]]; then
    API_BASE_URL="$(read_json_file_value "$API_BASE_URL_FILE" "$API_BASE_URL_JSON_PATH")"
  else
    API_BASE_URL="$(read_env_file_value "$API_BASE_URL_FILE")"
  fi
fi
if [[ -z "$REPORT_JSON_PATH" && -n "$REPORT_JSON_PATH_JSON" ]]; then
  REPORT_JSON_PATH="$(read_json_value "$REPORT_JSON_PATH_JSON" "$REPORT_JSON_PATH_JSON_PATH")"
fi
if [[ -z "$REPORT_JSON_PATH" && -n "$REPORT_JSON_PATH_FILE" ]]; then
  if [[ -n "$REPORT_JSON_PATH_JSON_PATH" ]]; then
    REPORT_JSON_PATH="$(read_json_file_value "$REPORT_JSON_PATH_FILE" "$REPORT_JSON_PATH_JSON_PATH")"
  else
    REPORT_JSON_PATH="$(read_env_file_value "$REPORT_JSON_PATH_FILE")"
  fi
fi
if [[ -z "$APP_BASE_URL" && -n "$APP_BASE_URL_JSON" ]]; then
  APP_BASE_URL="$(read_json_value "$APP_BASE_URL_JSON" "$APP_BASE_URL_JSON_PATH")"
fi
if [[ -z "$APP_BASE_URL" && -n "$APP_BASE_URL_FILE" ]]; then
  if [[ -n "$APP_BASE_URL_JSON_PATH" ]]; then
    APP_BASE_URL="$(read_json_file_value "$APP_BASE_URL_FILE" "$APP_BASE_URL_JSON_PATH")"
  else
    APP_BASE_URL="$(read_env_file_value "$APP_BASE_URL_FILE")"
  fi
fi
if [[ -z "$EXTERNAL_BASE_URL" && -n "$EXTERNAL_BASE_URL_JSON" ]]; then
  EXTERNAL_BASE_URL="$(read_json_value "$EXTERNAL_BASE_URL_JSON" "$EXTERNAL_BASE_URL_JSON_PATH")"
fi
if [[ -z "$EXTERNAL_BASE_URL" && -n "$EXTERNAL_BASE_URL_FILE" ]]; then
  if [[ -n "$EXTERNAL_BASE_URL_JSON_PATH" ]]; then
    EXTERNAL_BASE_URL="$(read_json_file_value "$EXTERNAL_BASE_URL_FILE" "$EXTERNAL_BASE_URL_JSON_PATH")"
  else
    EXTERNAL_BASE_URL="$(read_env_file_value "$EXTERNAL_BASE_URL_FILE")"
  fi
fi
if [[ -z "$QUEUE_ACTIVE_CONSUMERS_MIN" && -n "$QUEUE_ACTIVE_CONSUMERS_MIN_JSON" ]]; then
  QUEUE_ACTIVE_CONSUMERS_MIN="$(read_json_value "$QUEUE_ACTIVE_CONSUMERS_MIN_JSON" "$QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH")"
fi
if [[ -z "$QUEUE_ACTIVE_CONSUMERS_MIN" && -n "$QUEUE_ACTIVE_CONSUMERS_MIN_FILE" ]]; then
  if [[ -n "$QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH" ]]; then
    QUEUE_ACTIVE_CONSUMERS_MIN="$(read_json_file_value "$QUEUE_ACTIVE_CONSUMERS_MIN_FILE" "$QUEUE_ACTIVE_CONSUMERS_MIN_JSON_PATH")"
  else
    QUEUE_ACTIVE_CONSUMERS_MIN="$(read_env_file_value "$QUEUE_ACTIVE_CONSUMERS_MIN_FILE")"
  fi
fi
if [[ -z "$QUEUE_ACTIVE_CONSUMERS_CMD" && -n "$QUEUE_ACTIVE_CONSUMERS_CMD_JSON" ]]; then
  QUEUE_ACTIVE_CONSUMERS_CMD="$(read_json_value "$QUEUE_ACTIVE_CONSUMERS_CMD_JSON" "$QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH")"
fi
if [[ -z "$QUEUE_ACTIVE_CONSUMERS_CMD" && -n "$QUEUE_ACTIVE_CONSUMERS_CMD_FILE" ]]; then
  if [[ -n "$QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH" ]]; then
    QUEUE_ACTIVE_CONSUMERS_CMD="$(read_json_file_value "$QUEUE_ACTIVE_CONSUMERS_CMD_FILE" "$QUEUE_ACTIVE_CONSUMERS_CMD_JSON_PATH")"
  else
    QUEUE_ACTIVE_CONSUMERS_CMD="$(read_env_file_value "$QUEUE_ACTIVE_CONSUMERS_CMD_FILE")"
  fi
fi
if [[ -z "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES" && -n "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON" ]]; then
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES="$(read_json_value "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON" "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH")"
fi
if [[ -z "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES" && -n "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE" ]]; then
  if [[ -n "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH" ]]; then
    ADMIN_UNAUTHORIZED_ALLOWED_STATUSES="$(read_json_file_value "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE" "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_JSON_PATH")"
  else
    ADMIN_UNAUTHORIZED_ALLOWED_STATUSES="$(read_env_file_value "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES_FILE")"
  fi
fi
if [[ -z "$EXTERNAL_METRICS_ALLOWED_STATUSES" && -n "$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON" ]]; then
  EXTERNAL_METRICS_ALLOWED_STATUSES="$(read_json_value "$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON" "$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH")"
fi
if [[ -z "$EXTERNAL_METRICS_ALLOWED_STATUSES" && -n "$EXTERNAL_METRICS_ALLOWED_STATUSES_FILE" ]]; then
  if [[ -n "$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH" ]]; then
    EXTERNAL_METRICS_ALLOWED_STATUSES="$(read_json_file_value "$EXTERNAL_METRICS_ALLOWED_STATUSES_FILE" "$EXTERNAL_METRICS_ALLOWED_STATUSES_JSON_PATH")"
  else
    EXTERNAL_METRICS_ALLOWED_STATUSES="$(read_env_file_value "$EXTERNAL_METRICS_ALLOWED_STATUSES_FILE")"
  fi
fi
if [[ -z "$ADMIN_UNAUTHORIZED_PATH" && -n "$ADMIN_UNAUTHORIZED_PATH_JSON" ]]; then
  ADMIN_UNAUTHORIZED_PATH="$(read_json_value "$ADMIN_UNAUTHORIZED_PATH_JSON" "$ADMIN_UNAUTHORIZED_PATH_JSON_PATH")"
fi
if [[ -z "$ADMIN_UNAUTHORIZED_PATH" && -n "$ADMIN_UNAUTHORIZED_PATH_FILE" ]]; then
  if [[ -n "$ADMIN_UNAUTHORIZED_PATH_JSON_PATH" ]]; then
    ADMIN_UNAUTHORIZED_PATH="$(read_json_file_value "$ADMIN_UNAUTHORIZED_PATH_FILE" "$ADMIN_UNAUTHORIZED_PATH_JSON_PATH")"
  else
    ADMIN_UNAUTHORIZED_PATH="$(read_env_file_value "$ADMIN_UNAUTHORIZED_PATH_FILE")"
  fi
fi
if [[ -z "$EXTERNAL_BASE_URL" ]]; then
  EXTERNAL_BASE_URL="$API_BASE_URL"
fi
if [[ -z "$QUEUE_ACTIVE_CONSUMERS_MIN" ]]; then
  QUEUE_ACTIVE_CONSUMERS_MIN='1'
fi
if [[ -z "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES" ]]; then
  ADMIN_UNAUTHORIZED_ALLOWED_STATUSES='403'
fi
if [[ -z "$EXTERNAL_METRICS_ALLOWED_STATUSES" ]]; then
  EXTERNAL_METRICS_ALLOWED_STATUSES='403,404'
fi
if [[ -z "$ADMIN_UNAUTHORIZED_PATH" ]]; then
  ADMIN_UNAUTHORIZED_PATH='/api/v1/admin/reports'
fi

if [[ -z "$API_BASE_URL" || -z "$APP_BASE_URL" ]]; then
  echo "API_BASE_URL and APP_BASE_URL are required" >&2
  usage >&2
  exit 1
fi

if [[ ! "$ADMIN_UNAUTHORIZED_PATH" =~ ^/ ]]; then
  echo "ADMIN_UNAUTHORIZED_PATH must start with /" >&2
  exit 1
fi

if [[ ! "$QUEUE_ACTIVE_CONSUMERS_MIN" =~ ^[0-9]+$ ]]; then
  echo "QUEUE_ACTIVE_CONSUMERS_MIN must be a non-negative integer" >&2
  exit 1
fi

check_status_once() {
  local url="$1"
  curl -sS -o /dev/null -w "%{http_code}" --max-time "$CURL_MAX_TIME" "$url"
}

check_repeated_status() {
  local name="$1" url="$2" expected="$3" count="$4"
  local i status
  for ((i = 1; i <= count; i++)); do
    status=$(check_status_once "$url")
    echo "[CHECK] $name #$i -> $url (status=$status, expected=$expected)"
    if [[ "$status" != "$expected" ]]; then
      record_check_result "$name" "fail" "iteration=$i url=$url expected=$expected actual=$status"
      echo "[FAIL] $name iteration $i expected $expected but got $status" >&2
      return 1
    fi
  done
  record_check_result "$name" "pass" "count=$count url=$url expected=$expected"
}

check_allowed_statuses() {
  local name="$1" url="$2" expected_label="$3"
  shift 3
  local allowed=("$@")
  local status
  status=$(check_status_once "$url" || true)
  echo "[CHECK] $name -> $url (status=$status, expected=$expected_label)"
  local candidate
  for candidate in "${allowed[@]}"; do
    if [[ "$status" == "$candidate" ]]; then
      record_check_result "$name" "pass" "url=$url expected=$expected_label actual=$status"
      return 0
    fi
  done
  record_check_result "$name" "fail" "url=$url expected=$expected_label actual=$status"
  echo "[FAIL] $name expected $expected_label but got $status" >&2
  return 1
}

resolve_queue_consumer_count() {
  local output="$1"
  local trimmed
  trimmed=$(printf '%s' "$output" | tr -d '[:space:]')

  if [[ "$trimmed" =~ ^[0-9]+$ ]]; then
    printf '%s' "$trimmed"
    return 0
  fi

  if [[ -z "$QUEUE_ACTIVE_CONSUMERS_JSON_PATH" ]]; then
    return 1
  fi

  QUEUE_JSON_INPUT="$output" \
  QUEUE_JSON_PATH="$QUEUE_ACTIVE_CONSUMERS_JSON_PATH" \
    node <<'EOF'
const input = process.env.QUEUE_JSON_INPUT ?? '';
const path = (process.env.QUEUE_JSON_PATH ?? '').split('.').filter(Boolean);
const parsed = JSON.parse(input);
let current = parsed;
for (const key of path) {
  if (current == null || !(key in current)) {
    throw new Error(`missing_json_path:${key}`);
  }
  current = current[key];
}
if (!Number.isInteger(current) || current < 0) {
  throw new Error('queue_consumer_count_not_non_negative_integer');
}
process.stdout.write(String(current));
EOF
}

check_queue_consumers() {
  if [[ -z "$QUEUE_ACTIVE_CONSUMERS_CMD" ]]; then
    record_check_result "queue-active-consumers" "skipped" "QUEUE_ACTIVE_CONSUMERS_CMD not set"
    echo "[WARN] QUEUE_ACTIVE_CONSUMERS_CMD not set: skipping queue active consumer check" >&2
    return 0
  fi

  local output count
  output=$(bash -lc "$QUEUE_ACTIVE_CONSUMERS_CMD")

  if ! count=$(resolve_queue_consumer_count "$output"); then
    if [[ -n "$QUEUE_ACTIVE_CONSUMERS_JSON_PATH" ]]; then
      record_check_result "queue-active-consumers" "fail" "expected integer or json-path=$QUEUE_ACTIVE_CONSUMERS_JSON_PATH output=$output"
      echo "[FAIL] queue active consumer command must output an integer or JSON path '$QUEUE_ACTIVE_CONSUMERS_JSON_PATH' resolving to a non-negative integer, got: $output" >&2
    else
      record_check_result "queue-active-consumers" "fail" "expected integer output=$output"
      echo "[FAIL] queue active consumer command must output an integer, got: $output" >&2
    fi
    return 1
  fi

  echo "[CHECK] queue-active-consumers -> $count (expected >= $QUEUE_ACTIVE_CONSUMERS_MIN)"
  if (( count < QUEUE_ACTIVE_CONSUMERS_MIN )); then
    record_check_result "queue-active-consumers" "fail" "expected_min=$QUEUE_ACTIVE_CONSUMERS_MIN actual=$count"
    echo "[FAIL] queue active consumers expected >= $QUEUE_ACTIVE_CONSUMERS_MIN but got $count" >&2
    return 1
  fi

  record_check_result "queue-active-consumers" "pass" "expected_min=$QUEUE_ACTIVE_CONSUMERS_MIN actual=$count"
}

resolve_statuses_csv() {
  local raw="$1" name="$2" array_name="$3" label_name="$4"
  local normalized
  normalized="$(printf '%s' "$raw" | tr -d '[:space:]')"

  if [[ -z "$normalized" ]]; then
    echo "$name must not be empty" >&2
    return 1
  fi

  local -a parsed=()
  IFS=',' read -r -a parsed <<< "$normalized"

  local candidate
  for candidate in "${parsed[@]}"; do
    if [[ ! "$candidate" =~ ^[0-9]{3}$ ]]; then
      echo "$name must contain only 3-digit HTTP statuses, got: $candidate" >&2
      return 1
    fi
  done

  printf -v "$array_name" '%s' "${parsed[*]}"
  printf -v "$label_name" '%s' "$(IFS='|'; printf '%s' "${parsed[*]}")"
}

run_checks() {
  resolve_statuses_csv "$ADMIN_UNAUTHORIZED_ALLOWED_STATUSES" "ADMIN_UNAUTHORIZED_ALLOWED_STATUSES" ADMIN_UNAUTHORIZED_ALLOWED_STATUS_CSV ADMIN_UNAUTHORIZED_ALLOWED_STATUS_LABEL && \
    resolve_statuses_csv "$EXTERNAL_METRICS_ALLOWED_STATUSES" "EXTERNAL_METRICS_ALLOWED_STATUSES" EXTERNAL_METRICS_ALLOWED_STATUS_CSV EXTERNAL_METRICS_ALLOWED_STATUS_LABEL && \
    IFS=' ' read -r -a ADMIN_UNAUTHORIZED_ALLOWED_STATUS_ARRAY <<< "$ADMIN_UNAUTHORIZED_ALLOWED_STATUS_CSV" && \
    IFS=' ' read -r -a EXTERNAL_METRICS_ALLOWED_STATUS_ARRAY <<< "$EXTERNAL_METRICS_ALLOWED_STATUS_CSV" && \
    check_repeated_status "api-readyz" "$API_BASE_URL/readyz" "200" "$REPEAT_COUNT" && \
    check_repeated_status "web-home" "$APP_BASE_URL/" "200" "$REPEAT_COUNT" && \
    check_queue_consumers && \
    check_allowed_statuses "external-healthz" "$EXTERNAL_BASE_URL/healthz" "200" "200" && \
    check_allowed_statuses "external-metrics" "$EXTERNAL_BASE_URL/metrics" "$EXTERNAL_METRICS_ALLOWED_STATUS_LABEL" "${EXTERNAL_METRICS_ALLOWED_STATUS_ARRAY[@]}" && \
    check_allowed_statuses "admin-unauthorized" "$API_BASE_URL$ADMIN_UNAUTHORIZED_PATH" "$ADMIN_UNAUTHORIZED_ALLOWED_STATUS_LABEL" "${ADMIN_UNAUTHORIZED_ALLOWED_STATUS_ARRAY[@]}"
}

if [[ -n "$ARTIFACT_PATH" ]]; then
  mkdir -p "$(dirname "$ARTIFACT_PATH")"
fi

exit_code=0
log_capture_path=''
if [[ -n "$ARTIFACT_PATH" ]]; then
  log_capture_path="$(mktemp)"
  if run_checks >"$log_capture_path" 2>&1; then
    exit_code=0
  else
    exit_code=$?
  fi
  cat "$log_capture_path" | tee "$ARTIFACT_PATH"
  rm -f "$log_capture_path"
  echo "[recovery-verify] artifact saved to $ARTIFACT_PATH"
else
  if run_checks; then
    exit_code=0
  else
    exit_code=$?
  fi
fi

if [[ "$exit_code" -eq 0 ]]; then
  write_report_json "pass" 0
  echo "[OK] recovery verification checks passed"
else
  write_report_json "fail" "$exit_code"
  exit "$exit_code"
fi
