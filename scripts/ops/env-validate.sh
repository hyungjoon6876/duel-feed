#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: scripts/ops/env-validate.sh --profile <dev|prod> [--file <path>]

Validates env example/profile files against PLAN.md section 12 constraints.
EOF
}

PROFILE=""
ENV_FILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    --file)
      ENV_FILE="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown arg: $1" >&2
      usage
      exit 2
      ;;
  esac
done

if [[ -z "$PROFILE" ]]; then
  echo "--profile is required" >&2
  exit 2
fi

if [[ "$PROFILE" != "dev" && "$PROFILE" != "prod" ]]; then
  echo "--profile must be dev or prod" >&2
  exit 2
fi

if [[ -z "$ENV_FILE" ]]; then
  ENV_FILE="env/.env.${PROFILE}.example"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "env file not found: $ENV_FILE" >&2
  exit 1
fi

getv() {
  local key="$1"
  local line
  line=$(grep -E "^${key}=" "$ENV_FILE" | tail -n 1 || true)
  echo "${line#*=}"
}

fail() {
  echo "[FAIL] $1" >&2
  exit 1
}

require_key() {
  local key="$1"
  grep -qE "^${key}=" "$ENV_FILE" || fail "missing key: ${key}"
}

# common required keys
for key in DATABASE_URL REDIS_URL GOOGLE_CLIENT_ID GOOGLE_CALLBACK_URL; do
  require_key "$key"
done

QUEUE_ENV_SUFFIX="$(getv QUEUE_ENV_SUFFIX)"
if [[ -n "$QUEUE_ENV_SUFFIX" && ! "$QUEUE_ENV_SUFFIX" =~ ^(dev|stg|prod)$ ]]; then
  fail "QUEUE_ENV_SUFFIX must be dev|stg|prod"
fi

QUEUE_CONCURRENCY="$(getv QUEUE_CONCURRENCY)"
if [[ -n "$QUEUE_CONCURRENCY" ]]; then
  if ! [[ "$QUEUE_CONCURRENCY" =~ ^[0-9]+$ ]]; then
    fail "QUEUE_CONCURRENCY must be integer"
  fi
  (( QUEUE_CONCURRENCY >= 1 && QUEUE_CONCURRENCY <= 20 )) || fail "QUEUE_CONCURRENCY out of range (1..20)"
fi

if [[ "$PROFILE" == "dev" ]]; then
  for key in JWT_ACCESS_SECRET JWT_REFRESH_SECRET CURSOR_SIGNING_SECRET AI_API_KEY; do
    require_key "$key"
  done

  grep -qE '^CF_TUNNEL_TOKEN(_FILE)?=' "$ENV_FILE" && fail "dev profile must not contain CF_TUNNEL_TOKEN(_FILE)"

  DB_URL="$(getv DATABASE_URL)"
  [[ "$DB_URL" != *"change_me"* ]] || fail "dev DATABASE_URL must not use change_me"

  for key in JWT_ACCESS_SECRET JWT_REFRESH_SECRET CURSOR_SIGNING_SECRET; do
    value="$(getv "$key")"
    value_lower="$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')"
    [[ "$value_lower" != *"change_me"* ]] || fail "dev ${key} must not use placeholder change_me"
  done
else
  [[ "$QUEUE_ENV_SUFFIX" == "prod" ]] || fail "prod QUEUE_ENV_SUFFIX must be prod"

  for key in JWT_ACCESS_SECRET_FILE JWT_REFRESH_SECRET_FILE CURSOR_SIGNING_SECRET_FILE CF_TUNNEL_TOKEN_FILE AI_API_KEY_FILE GOOGLE_CLIENT_SECRET_FILE INTERNAL_JWT_SECRET_FILE; do
    require_key "$key"
  done

  DB_URL="$(getv DATABASE_URL)"
  REDIS_URL="$(getv REDIS_URL)"
  [[ "$DB_URL" == *"@postgres:"* ]] || fail "prod DATABASE_URL must use postgres service host"
  [[ "$REDIS_URL" == redis://redis:* ]] || fail "prod REDIS_URL must use redis service host"

  grep -qE '^DEV_NAS_' "$ENV_FILE" && fail "prod must not include DEV_NAS_* keys"

  APP_BASE_URL="$(getv APP_BASE_URL)"
  API_BASE_URL="$(getv API_BASE_URL)"
  [[ "$APP_BASE_URL" == https://* ]] || fail "prod APP_BASE_URL must use https"
  [[ "$API_BASE_URL" == https://* ]] || fail "prod API_BASE_URL must use https"
fi

echo "[OK] env validation passed: profile=$PROFILE file=$ENV_FILE"
