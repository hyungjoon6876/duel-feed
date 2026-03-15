#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DEV_FILE="${1:-$ROOT_DIR/env/.env.dev.example}"
PROD_FILE="${2:-$ROOT_DIR/env/.env.prod.example}"
RUNTIME_FILE="${3:-$ROOT_DIR/env/.env.runtime.example}"

fail() {
  echo "[FAIL] $*" >&2
  exit 1
}

[[ -f "$DEV_FILE" ]] || fail "dev env file not found: $DEV_FILE"
[[ -f "$PROD_FILE" ]] || fail "prod env file not found: $PROD_FILE"
[[ -f "$RUNTIME_FILE" ]] || fail "runtime env file not found: $RUNTIME_FILE"

extract_keys() {
  local file="$1"
  grep -E '^[A-Z0-9_]+=' "$file" | cut -d '=' -f1
}

assert_no_duplicate_keys() {
  local file="$1"
  local dupes
  dupes=$(extract_keys "$file" | sort | uniq -d || true)
  if [[ -n "$dupes" ]]; then
    fail "duplicate keys in $(basename "$file"): $(echo "$dupes" | tr '\n' ' ')"
  fi
}

require_keys() {
  local file="$1"
  shift
  for key in "$@"; do
    grep -qE "^${key}=" "$file" || fail "missing key '${key}' in $(basename "$file")"
  done
}

for file in "$DEV_FILE" "$PROD_FILE" "$RUNTIME_FILE"; do
  assert_no_duplicate_keys "$file"
done

# Keys required by packages/config parseEnv(dev/prod)
COMMON_REQUIRED=(
  NODE_ENV DATABASE_URL REDIS_URL GOOGLE_CLIENT_ID GOOGLE_CALLBACK_URL
  QUEUE_PREFIX QUEUE_ENV_SUFFIX QUEUE_CONCURRENCY QUEUE_JOB_TIMEOUT_MS
  QUEUE_MATCH_EVAL_ATTEMPTS QUEUE_TRIAGE_ATTEMPTS QUEUE_TRIAGE_CONCURRENCY
  NOTIFICATION_MAX_ATTEMPTS NOTIFICATION_QUEUE_CONCURRENCY AI_PROVIDER
)
OPTIONAL_SYNC_KEYS=(
  NOTIFICATION_MAX_ATTEMPTS_IN_APP NOTIFICATION_MAX_ATTEMPTS_EMAIL NOTIFICATION_MAX_ATTEMPTS_WEBHOOK
)
DEV_REQUIRED=(JWT_ACCESS_SECRET JWT_REFRESH_SECRET CURSOR_SIGNING_SECRET AI_API_KEY)
PROD_REQUIRED=(
  JWT_ACCESS_SECRET_FILE JWT_REFRESH_SECRET_FILE CURSOR_SIGNING_SECRET_FILE
  AI_API_KEY_FILE INTERNAL_JWT_SECRET_FILE GOOGLE_CLIENT_SECRET_FILE
  CF_TUNNEL_TOKEN_FILE APP_BASE_URL API_BASE_URL
)

require_keys "$DEV_FILE" "${COMMON_REQUIRED[@]}" "${DEV_REQUIRED[@]}"
require_keys "$PROD_FILE" "${COMMON_REQUIRED[@]}" "${PROD_REQUIRED[@]}"

for key in "${OPTIONAL_SYNC_KEYS[@]}"; do
  dev_present=0
  prod_present=0
  grep -qE "^${key}=" "$DEV_FILE" && dev_present=1
  grep -qE "^${key}=" "$PROD_FILE" && prod_present=1
  if [[ "$dev_present" -ne "$prod_present" ]]; then
    fail "optional key '${key}' must be declared in both $(basename "$DEV_FILE") and $(basename "$PROD_FILE")"
  fi
done

# Runtime template must stay secret-free and profile-agnostic
RUNTIME_FORBIDDEN_KEYS=(
  NODE_ENV DATABASE_URL REDIS_URL GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET
  GOOGLE_CLIENT_SECRET_FILE JWT_ACCESS_SECRET JWT_ACCESS_SECRET_FILE
  JWT_REFRESH_SECRET JWT_REFRESH_SECRET_FILE CURSOR_SIGNING_SECRET
  CURSOR_SIGNING_SECRET_FILE AI_API_KEY AI_API_KEY_FILE CF_TUNNEL_TOKEN
  CF_TUNNEL_TOKEN_FILE INTERNAL_JWT_SECRET_FILE
)

for key in "${RUNTIME_FORBIDDEN_KEYS[@]}"; do
  if grep -qE "^${key}=" "$RUNTIME_FILE"; then
    fail "runtime template must not include profile/secret key '${key}'"
  fi
done

echo "[OK] env drift check passed"
