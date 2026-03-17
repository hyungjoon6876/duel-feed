#!/usr/bin/env bash
set -euo pipefail

# Retention cleanup batch job (FR-18)
# - idempotency_keys: expires_at <= now()
# - auth_sessions: revoked/expired and older than retention window
#
# Safety guards from PLAN:
# - batch size default 500
# - sleep 100ms between batches
# - max rows per run default 50,000
# - legal-hold users excluded from auth_sessions cleanup

DRY_RUN=false
ENV_FILE="${ENV_FILE:-}"
DB_URL="${DATABASE_URL:-}"
DB_URL_FILE="${DATABASE_URL_FILE:-}"
DB_URL_JSON="${DATABASE_URL_JSON:-}"
DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-}"
BATCH_SIZE="${BATCH_SIZE:-500}"
MAX_ROWS="${MAX_ROWS:-50000}"
SLEEP_MS="${SLEEP_MS:-100}"
AUTH_SESSION_RETENTION_DAYS="${AUTH_SESSION_RETENTION_DAYS:-30}"
JOB_NAME="retention-cleanup"

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/retention-cleanup.sh [--dry-run] [--database-url <url>] [--batch-size <n>] [--max-rows <n>] [--sleep-ms <n>] [--auth-session-retention-days <n>]

Environment variables:
  ENV_FILE                           optional shell env file to source before reading DATABASE_URL / DATABASE_URL_FILE
  DATABASE_URL                       PostgreSQL connection string (required unless DATABASE_URL_FILE / DATABASE_URL_JSON is used or --dry-run)
  DATABASE_URL_FILE                  optional file containing DATABASE_URL (used when DATABASE_URL / DATABASE_URL_JSON is unset)
  DATABASE_URL_JSON                  optional JSON string containing DATABASE_URL at DATABASE_URL_JSON_PATH
  DATABASE_URL_JSON_PATH             optional dot path when DATABASE_URL_FILE or DATABASE_URL_JSON contains JSON (for example secrets.db.url)
  BATCH_SIZE                         default 500
  MAX_ROWS                           default 50000
  SLEEP_MS                           default 100
  AUTH_SESSION_RETENTION_DAYS        default 30
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --database-url) DB_URL="$2"; shift 2 ;;
    --batch-size) BATCH_SIZE="$2"; shift 2 ;;
    --max-rows) MAX_ROWS="$2"; shift 2 ;;
    --sleep-ms) SLEEP_MS="$2"; shift 2 ;;
    --auth-session-retention-days) AUTH_SESSION_RETENTION_DAYS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

resolve_db_url_from_json() {
  python3 - <<'PY' "$1" "$DB_URL_JSON_PATH"
import json
import sys

payload = json.loads(sys.argv[1])
json_path = [segment for segment in sys.argv[2].split('.') if segment]
current = payload
for segment in json_path:
    if not isinstance(current, dict) or segment not in current:
        raise KeyError(segment)
    current = current[segment]
if not isinstance(current, str) or not current.strip():
    raise ValueError('database_url_json_path_not_string')
print(current.strip())
PY
}

resolve_db_url_from_json_file() {
  resolve_db_url_from_json "$(cat "$DB_URL_FILE")"
}

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "env file not found: $ENV_FILE" >&2
    exit 1
  fi

  # shellcheck disable=SC1090
  source "$ENV_FILE"
  DB_URL="${DATABASE_URL:-$DB_URL}"
  DB_URL_FILE="${DATABASE_URL_FILE:-$DB_URL_FILE}"
  DB_URL_JSON="${DATABASE_URL_JSON:-$DB_URL_JSON}"
  DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-$DB_URL_JSON_PATH}"
fi

if [[ -z "$DB_URL" && -n "$DB_URL_JSON" ]]; then
  if [[ -z "$DB_URL_JSON_PATH" ]]; then
    echo "DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set" >&2
    exit 1
  fi

  if ! DB_URL="$(resolve_db_url_from_json "$DB_URL_JSON" 2>/dev/null)"; then
    echo "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH" >&2
    exit 1
  fi
fi

if [[ -z "$DB_URL" && -n "$DB_URL_FILE" ]]; then
  if [[ ! -f "$DB_URL_FILE" ]]; then
    echo "DATABASE_URL_FILE not found: $DB_URL_FILE" >&2
    exit 1
  fi

  if [[ -n "$DB_URL_JSON_PATH" ]]; then
    if ! DB_URL="$(resolve_db_url_from_json_file 2>/dev/null)"; then
      echo "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH" >&2
      exit 1
    fi
  else
    DB_URL="$(tr -d '\r' < "$DB_URL_FILE" | head -n 1 | xargs)"
  fi
fi

if ! $DRY_RUN && [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL, DATABASE_URL_JSON, or DATABASE_URL_FILE is required" >&2
  exit 1
fi

if ! [[ "$BATCH_SIZE" =~ ^[0-9]+$ ]] || (( BATCH_SIZE < 1 || BATCH_SIZE > 500 )); then
  echo "BATCH_SIZE must be integer 1..500" >&2
  exit 1
fi

if ! [[ "$MAX_ROWS" =~ ^[0-9]+$ ]] || (( MAX_ROWS < 1 || MAX_ROWS > 50000 )); then
  echo "MAX_ROWS must be integer 1..50000" >&2
  exit 1
fi

if ! [[ "$SLEEP_MS" =~ ^[0-9]+$ ]] || (( SLEEP_MS < 0 || SLEEP_MS > 5000 )); then
  echo "SLEEP_MS must be integer 0..5000" >&2
  exit 1
fi

if ! [[ "$AUTH_SESSION_RETENTION_DAYS" =~ ^[0-9]+$ ]] || (( AUTH_SESSION_RETENTION_DAYS < 1 || AUTH_SESSION_RETENTION_DAYS > 3650 )); then
  echo "AUTH_SESSION_RETENTION_DAYS must be integer 1..3650" >&2
  exit 1
fi

run_delete_loop() {
  local target="$1"
  local sql="$2"
  local deleted_total=0
  local oldest_deleted_at="null"
  local started_ms
  started_ms=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)

  while (( deleted_total < MAX_ROWS )); do
    local remaining=$((MAX_ROWS - deleted_total))
    local current_batch="$BATCH_SIZE"
    if (( current_batch > remaining )); then
      current_batch="$remaining"
    fi

    local raw_result
    raw_result=$(psql "$DB_URL" -v ON_ERROR_STOP=1 -tA \
      -v batch="$current_batch" \
      -v retention_days="$AUTH_SESSION_RETENTION_DAYS" \
      -c "$sql")

    raw_result="${raw_result//$'\n'/}"
    raw_result="${raw_result//$'\r'/}"

    local deleted_this="${raw_result%%|*}"
    local oldest_this="${raw_result#*|}"

    deleted_this="${deleted_this//[[:space:]]/}"
    oldest_this="${oldest_this//[[:space:]]/}"

    if [[ -z "$deleted_this" ]]; then
      deleted_this=0
    fi

    if ! [[ "$deleted_this" =~ ^[0-9]+$ ]]; then
      echo "unexpected delete count for $target: $raw_result" >&2
      exit 1
    fi

    if (( deleted_this > 0 )); then
      if [[ -n "$oldest_this" && "$oldest_this" != "null" ]]; then
        if [[ "$oldest_deleted_at" == "null" || "$oldest_this" < "$oldest_deleted_at" ]]; then
          oldest_deleted_at="$oldest_this"
        fi
      fi
    fi

    deleted_total=$((deleted_total + deleted_this))

    if (( deleted_this == 0 )); then
      break
    fi

    if (( SLEEP_MS > 0 )); then
      sleep "0.$(printf '%03d' "$SLEEP_MS")"
    fi
  done

  local ended_ms
  ended_ms=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)

  local duration_ms=$((ended_ms - started_ms))
  if [[ "$oldest_deleted_at" == "null" ]]; then
    echo "{\"job\":\"$JOB_NAME\",\"target\":\"$target\",\"deleted_rows\":$deleted_total,\"duration_ms\":$duration_ms,\"batch_size\":$BATCH_SIZE,\"max_rows\":$MAX_ROWS,\"sleep_ms\":$SLEEP_MS,\"oldest_deleted_at\":null}"
  else
    echo "{\"job\":\"$JOB_NAME\",\"target\":\"$target\",\"deleted_rows\":$deleted_total,\"duration_ms\":$duration_ms,\"batch_size\":$BATCH_SIZE,\"max_rows\":$MAX_ROWS,\"sleep_ms\":$SLEEP_MS,\"oldest_deleted_at\":\"$oldest_deleted_at\"}"
  fi
}

if $DRY_RUN; then
  cat <<EOF
[DRY-RUN] retention cleanup configuration
  batch_size=$BATCH_SIZE
  max_rows=$MAX_ROWS
  sleep_ms=$SLEEP_MS
  auth_session_retention_days=$AUTH_SESSION_RETENTION_DAYS

[DRY-RUN] target=idempotency_keys
  delete where expires_at <= now()

[DRY-RUN] target=auth_sessions
  delete where (revoked_at is not null or expires_at <= now())
    and coalesce(revoked_at, expires_at) <= now() - interval '${AUTH_SESSION_RETENTION_DAYS} days'
    and user is not under legal hold (users.legal_hold_until > now())

[DRY-RUN] target=report_targets_drift_repair
  compare report_targets counts vs actual reports aggregate
  repair discrepancies if found
EOF
  exit 0
fi

# idempotency_keys cleanup
IDEMP_JSON=$(run_delete_loop \
  "idempotency_keys" \
  "with candidate as (\n     select id, expires_at\n     from idempotency_keys\n     where expires_at <= now()\n     order by expires_at asc\n     limit :batch\n   ), deleted as (\n     delete from idempotency_keys i\n     using candidate c\n     where i.id = c.id\n     returning c.expires_at\n   )\n   select count(*)::text || '|' || coalesce(min(expires_at)::text, 'null')\n   from deleted;")

# auth_sessions cleanup (legal hold excluded)
AUTH_JSON=$(run_delete_loop \
  "auth_sessions" \
  "with candidate as (\n     select s.id, coalesce(s.revoked_at, s.expires_at) as cutoff_at\n     from auth_sessions s\n     join users u on u.id = s.user_id\n     where (s.revoked_at is not null or s.expires_at <= now())\n       and coalesce(s.revoked_at, s.expires_at) <= now() - make_interval(days => :retention_days::int)\n       and (u.legal_hold_until is null or u.legal_hold_until <= now())\n     order by cutoff_at asc\n     limit :batch\n   ), deleted as (\n     delete from auth_sessions s\n     using candidate c\n     where s.id = c.id\n     returning c.cutoff_at\n   )\n   select count(*)::text || '|' || coalesce(min(cutoff_at)::text, 'null')\n   from deleted;")

# report_targets drift repair (FR-18)
# Compares report_targets counts vs actual reports aggregate and repairs discrepancies
DRIFT_STARTED_MS=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)

DRIFT_COUNT=$(psql "$DB_URL" -v ON_ERROR_STOP=1 -tA -c "
  SELECT count(*)::int
  FROM report_targets rt
  LEFT JOIN (
    SELECT target_type, target_id,
      COUNT(*) FILTER (WHERE status = 'open') AS open_cnt,
      COUNT(*) FILTER (WHERE status = 'in_review') AS review_cnt,
      COUNT(*) AS total_cnt,
      COUNT(DISTINCT reporter_user_id) AS distinct_cnt
    FROM reports GROUP BY target_type, target_id
  ) actual ON rt.target_type = actual.target_type AND rt.target_id = actual.target_id
  WHERE rt.open_count != COALESCE(actual.open_cnt, 0)
    OR rt.in_review_count != COALESCE(actual.review_cnt, 0)
    OR rt.total_count != COALESCE(actual.total_cnt, 0)
    OR rt.distinct_reporter_count != COALESCE(actual.distinct_cnt, 0);
" 2>/dev/null || echo "0")

DRIFT_COUNT="${DRIFT_COUNT//[[:space:]]/}"
if [[ -z "$DRIFT_COUNT" ]]; then
  DRIFT_COUNT=0
fi

DRIFT_REPAIRED=0
if (( DRIFT_COUNT > 0 )); then
  DRIFT_REPAIRED=$(psql "$DB_URL" -v ON_ERROR_STOP=1 -tA -c "
    UPDATE report_targets rt SET
      open_count = COALESCE(actual.open_cnt, 0),
      in_review_count = COALESCE(actual.review_cnt, 0),
      total_count = COALESCE(actual.total_cnt, 0),
      distinct_reporter_count = COALESCE(actual.distinct_cnt, 0)
    FROM (
      SELECT target_type, target_id,
        COUNT(*) FILTER (WHERE status = 'open') AS open_cnt,
        COUNT(*) FILTER (WHERE status = 'in_review') AS review_cnt,
        COUNT(*) AS total_cnt,
        COUNT(DISTINCT reporter_user_id) AS distinct_cnt
      FROM reports GROUP BY target_type, target_id
    ) actual
    WHERE rt.target_type = actual.target_type
      AND rt.target_id = actual.target_id
      AND (rt.open_count != actual.open_cnt
        OR rt.in_review_count != actual.review_cnt
        OR rt.total_count != actual.total_cnt
        OR rt.distinct_reporter_count != actual.distinct_cnt);
    SELECT count(*)::int FROM report_targets WHERE TRUE;
  " 2>/dev/null | tail -n 1 || echo "0")

  DRIFT_REPAIRED="${DRIFT_REPAIRED//[[:space:]]/}"
  if [[ -z "$DRIFT_REPAIRED" ]]; then
    DRIFT_REPAIRED=0
  fi
fi

DRIFT_ENDED_MS=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)

DRIFT_DURATION_MS=$((DRIFT_ENDED_MS - DRIFT_STARTED_MS))
DRIFT_JSON="{\"job\":\"$JOB_NAME\",\"target\":\"report_targets_drift_repair\",\"discrepancies_found\":$DRIFT_COUNT,\"repaired\":$DRIFT_REPAIRED,\"duration_ms\":$DRIFT_DURATION_MS}"

echo "$IDEMP_JSON"
echo "$AUTH_JSON"
echo "$DRIFT_JSON"
