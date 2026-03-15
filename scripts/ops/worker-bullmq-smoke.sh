#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-}"
INTEGRATION_URL="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL:-${REDIS_URL:-}}"
INTEGRATION_URL_FILE="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE:-${REDIS_URL_FILE:-}}"
INTEGRATION_URL_JSON="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON:-${REDIS_URL_JSON:-}}"
INTEGRATION_URL_JSON_PATH="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH:-${REDIS_URL_JSON_PATH:-}}"
RUNNER_BIN="${RUNNER_BIN:-node}"
ARTIFACT_PATH="${ARTIFACT_PATH:-}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-}"
REPORT_JSON_PATH_FILE="${REPORT_JSON_PATH_FILE:-}"
REPORT_JSON_PATH_JSON="${REPORT_JSON_PATH_JSON:-}"
REPORT_JSON_PATH_JSON_PATH="${REPORT_JSON_PATH_JSON_PATH:-}"

resolve_report_path_from_json() {
  python3 - <<'PY' "$1" "$2"
import json
import sys

json_input = sys.argv[1]
json_path = [segment for segment in sys.argv[2].split('.') if segment]
parsed = json.loads(json_input)
current = parsed
for segment in json_path:
    if not isinstance(current, dict) or segment not in current:
        raise KeyError(segment)
    current = current[segment]
if not isinstance(current, str) or not current.strip():
    raise ValueError('report_json_path_not_string')
print(current.strip())
PY
}

resolve_report_path_from_json_file() {
  resolve_report_path_from_json "$(cat "$REPORT_JSON_PATH_FILE")" "$REPORT_JSON_PATH_JSON_PATH"
}

resolve_report_json_path() {
  if [[ -n "$REPORT_JSON_PATH" ]]; then
    return 0
  fi

  if [[ -n "$REPORT_JSON_PATH_JSON" ]]; then
    if [[ -z "$REPORT_JSON_PATH_JSON_PATH" ]]; then
      echo "REPORT_JSON_PATH_JSON_PATH is required when REPORT_JSON_PATH_JSON is set" >&2
      exit 1
    fi
    if ! REPORT_JSON_PATH="$(resolve_report_path_from_json "$REPORT_JSON_PATH_JSON" "$REPORT_JSON_PATH_JSON_PATH" 2>/dev/null)"; then
      echo "REPORT_JSON_PATH_JSON_PATH not found or not a non-empty string: $REPORT_JSON_PATH_JSON_PATH" >&2
      exit 1
    fi
    return 0
  fi

  if [[ -z "$REPORT_JSON_PATH_FILE" ]]; then
    return 0
  fi

  if [[ ! -f "$REPORT_JSON_PATH_FILE" ]]; then
    echo "REPORT_JSON_PATH_FILE not found: $REPORT_JSON_PATH_FILE" >&2
    exit 1
  fi

  if [[ -n "$REPORT_JSON_PATH_JSON_PATH" ]]; then
    if ! REPORT_JSON_PATH="$(resolve_report_path_from_json_file 2>/dev/null)"; then
      echo "REPORT_JSON_PATH_JSON_PATH not found or not a non-empty string: $REPORT_JSON_PATH_JSON_PATH" >&2
      exit 1
    fi
    return 0
  fi

  REPORT_JSON_PATH="$(tr -d '\r' < "$REPORT_JSON_PATH_FILE" | head -n 1 | xargs)"
}

resolve_url_from_json() {
  python3 - <<'PY' "$1" "$2"
import json
import sys

json_input = sys.argv[1]
json_path = [segment for segment in sys.argv[2].split('.') if segment]
parsed = json.loads(json_input)
current = parsed
for segment in json_path:
    if not isinstance(current, dict) or segment not in current:
        raise KeyError(segment)
    current = current[segment]
if not isinstance(current, str) or not current.strip():
    raise ValueError('redis_url_json_path_not_string')
print(current.strip())
PY
}

resolve_url_from_json_file() {
  resolve_url_from_json "$(cat "$INTEGRATION_URL_FILE")" "$INTEGRATION_URL_JSON_PATH"
}

resolve_integration_url() {
  if [[ -n "$INTEGRATION_URL" ]]; then
    return 0
  fi

  if [[ -n "$INTEGRATION_URL_JSON" ]]; then
    if [[ -z "$INTEGRATION_URL_JSON_PATH" ]]; then
      echo "DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH is required when *_URL_JSON is set" >&2
      exit 1
    fi
    if ! INTEGRATION_URL="$(resolve_url_from_json "$INTEGRATION_URL_JSON" "$INTEGRATION_URL_JSON_PATH" 2>/dev/null)"; then
      echo "DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH not found or not a non-empty string: $INTEGRATION_URL_JSON_PATH" >&2
      exit 1
    fi
    return 0
  fi

  if [[ -z "$INTEGRATION_URL_FILE" ]]; then
    return 0
  fi

  if [[ ! -f "$INTEGRATION_URL_FILE" ]]; then
    echo "DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE not found: $INTEGRATION_URL_FILE" >&2
    exit 1
  fi

  if [[ -n "$INTEGRATION_URL_JSON_PATH" ]]; then
    if ! INTEGRATION_URL="$(resolve_url_from_json_file 2>/dev/null)"; then
      echo "DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH not found or not a non-empty string: $INTEGRATION_URL_JSON_PATH" >&2
      exit 1
    fi
    return 0
  fi

  INTEGRATION_URL="$(tr -d '\r' < "$INTEGRATION_URL_FILE" | head -n 1 | xargs)"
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
  INTEGRATION_URL="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL:-${REDIS_URL:-$INTEGRATION_URL}}"
  INTEGRATION_URL_FILE="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE:-${REDIS_URL_FILE:-$INTEGRATION_URL_FILE}}"
  INTEGRATION_URL_JSON="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON:-${REDIS_URL_JSON:-$INTEGRATION_URL_JSON}}"
  INTEGRATION_URL_JSON_PATH="${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH:-${REDIS_URL_JSON_PATH:-$INTEGRATION_URL_JSON_PATH}}"
fi

resolve_report_json_path
resolve_integration_url

if [[ -z "$INTEGRATION_URL" ]]; then
  echo "DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE is required" >&2
  exit 1
fi

if [[ "$INTEGRATION_URL" == *"://integration"* ]]; then
  echo "refusing placeholder Redis integration URL: $INTEGRATION_URL" >&2
  exit 1
fi

if [[ -n "$ARTIFACT_PATH" ]]; then
  mkdir -p "$(dirname "$ARTIFACT_PATH")"
fi

if [[ -n "$REPORT_JSON_PATH" ]]; then
  mkdir -p "$(dirname "$REPORT_JSON_PATH")"
fi

run_smoke() {
  echo "[worker-bullmq-smoke] using Redis URL from environment"
  echo "[worker-bullmq-smoke] running apps/worker/src/worker-bullmq.integration.test.ts"

  cd "$ROOT_DIR"
  DUEL_FEED_WORKER_REDIS_INTEGRATION_URL="$INTEGRATION_URL" \
    "$RUNNER_BIN" --import tsx --test apps/worker/src/worker-bullmq.integration.test.ts
}

write_report_json() {
  local status="$1"
  local exit_code="$2"

  if [[ -z "$REPORT_JSON_PATH" ]]; then
    return 0
  fi

  python3 - <<'PY' "$REPORT_JSON_PATH" "$status" "$exit_code" "$ARTIFACT_PATH"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

report_path = Path(sys.argv[1])
status = sys.argv[2]
exit_code = int(sys.argv[3])
artifact_path = sys.argv[4]

report = {
    "check": "worker-bullmq-smoke",
    "status": status,
    "exitCode": exit_code,
    "artifactPath": artifact_path or None,
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z')
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
PY
}

exit_code=0
if [[ -n "$ARTIFACT_PATH" ]]; then
  if run_smoke 2>&1 | tee "$ARTIFACT_PATH"; then
    exit_code=0
  else
    exit_code=$?
  fi
  echo "[worker-bullmq-smoke] artifact saved to $ARTIFACT_PATH"
else
  if run_smoke; then
    exit_code=0
  else
    exit_code=$?
  fi
fi

if [[ "$exit_code" -eq 0 ]]; then
  write_report_json "pass" 0
else
  write_report_json "fail" "$exit_code"
  exit "$exit_code"
fi
