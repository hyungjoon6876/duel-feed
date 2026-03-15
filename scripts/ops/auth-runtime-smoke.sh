#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-}"
DB_URL="${DATABASE_URL:-}"
DB_URL_FILE="${DATABASE_URL_FILE:-}"
DB_URL_JSON="${DATABASE_URL_JSON:-}"
DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-}"
ARTIFACT_PATH="${ARTIFACT_PATH:-}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-}"
REPORT_JSON_PATH_FILE="${REPORT_JSON_PATH_FILE:-}"
REPORT_JSON_PATH_JSON="${REPORT_JSON_PATH_JSON:-}"
REPORT_JSON_PATH_JSON_PATH="${REPORT_JSON_PATH_JSON_PATH:-}"
DRY_RUN=false

usage() {
  cat <<'USAGE'
Usage: scripts/ops/auth-runtime-smoke.sh [--dry-run]

Checks live PostgreSQL auth runtime prerequisites for Duel Feed.

Verifies these relations/columns exist:
- users: id,oauth_provider,oauth_subject,email,display_name,role,status,is_privacy_officer,legal_hold_until,last_login_at,created_at,updated_at
- auth_sessions: id,user_id,refresh_token_hash,user_agent,ip_hash,expires_at,revoked_at,created_at,updated_at
- oauth_states: id,state_hash,pkce_verifier_hash,redirect_uri,expires_at,consumed_at,created_at

Env vars:
  ENV_FILE                Optional shell env file to source before reading DATABASE_URL / DATABASE_URL_FILE
  DATABASE_URL            PostgreSQL connection string (required unless --dry-run)
  DATABASE_URL_FILE       Optional file containing DATABASE_URL (used when DATABASE_URL / DATABASE_URL_JSON is unset)
  DATABASE_URL_JSON       Optional JSON string containing DATABASE_URL at DATABASE_URL_JSON_PATH
  DATABASE_URL_JSON_PATH  Optional dot path when DATABASE_URL_FILE or DATABASE_URL_JSON contains JSON (for example secrets.db.url)
  ARTIFACT_PATH           Optional path to write command output log
  REPORT_JSON_PATH        Optional path to write a JSON summary report
  REPORT_JSON_PATH_FILE   Optional file containing REPORT_JSON_PATH
  REPORT_JSON_PATH_JSON   Optional JSON string containing REPORT_JSON_PATH at REPORT_JSON_PATH_JSON_PATH
  REPORT_JSON_PATH_JSON_PATH Dot path to extract REPORT_JSON_PATH from REPORT_JSON_PATH_FILE/REPORT_JSON_PATH_JSON JSON
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -n "$ARTIFACT_PATH" ]]; then
  mkdir -p "$(dirname "$ARTIFACT_PATH")"
fi

write_report_json() {
  local status="$1"
  local exit_code="$2"
  local expected_tables="${3:-0}"
  local expected_columns="${4:-0}"
  local missing_columns="${5:-0}"
  local detail_lines="${6:-}"

  if [[ -z "$REPORT_JSON_PATH" ]]; then
    return 0
  fi

  python3 - <<'PY' "$REPORT_JSON_PATH" "$status" "$exit_code" "$ARTIFACT_PATH" "$expected_tables" "$expected_columns" "$missing_columns" "$detail_lines"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

report_path = Path(sys.argv[1])
status = sys.argv[2]
exit_code = int(sys.argv[3])
artifact_path = sys.argv[4]
expected_tables = int(sys.argv[5])
expected_columns = int(sys.argv[6])
missing_columns = int(sys.argv[7])
detail_lines = sys.argv[8]

missing = []
for line in detail_lines.splitlines():
    if not line:
        continue
    table, column = line.split('|', 1)
    missing.append({"table": table, "column": column})

report = {
    "check": "auth-runtime-smoke",
    "status": status,
    "exitCode": exit_code,
    "artifactPath": artifact_path or None,
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    "expectedTables": expected_tables,
    "expectedColumns": expected_columns,
    "missingColumns": missing_columns,
    "missing": missing,
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
PY
}

resolve_report_path_from_json_text() {
  python3 - <<'PY' "$1" "$REPORT_JSON_PATH_JSON_PATH"
import json
import sys

json_path = [segment for segment in sys.argv[2].split('.') if segment]
parsed = json.loads(sys.argv[1])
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
  resolve_report_path_from_json_text "$(cat "$REPORT_JSON_PATH_FILE")"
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
    if ! REPORT_JSON_PATH="$(resolve_report_path_from_json_text "$REPORT_JSON_PATH_JSON" 2>/dev/null)"; then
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

resolve_db_url_from_json_text() {
  python3 - <<'PY' "$1" "$DB_URL_JSON_PATH"
import json
import sys

json_path = [segment for segment in sys.argv[2].split('.') if segment]
parsed = json.loads(sys.argv[1])
current = parsed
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
  resolve_db_url_from_json_text "$(cat "$DB_URL_FILE")"
}

resolve_db_url() {
  if [[ -n "$DB_URL" ]]; then
    return 0
  fi

  if [[ -n "$DB_URL_JSON" ]]; then
    if [[ -z "$DB_URL_JSON_PATH" ]]; then
      echo "DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set" >&2
      write_report_json "fail" 1 0 0 0 ""
      exit 1
    fi
    if ! DB_URL="$(resolve_db_url_from_json_text "$DB_URL_JSON" 2>/dev/null)"; then
      echo "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH" >&2
      write_report_json "fail" 1 0 0 0 ""
      exit 1
    fi
    return 0
  fi

  if [[ -z "$DB_URL_FILE" ]]; then
    return 0
  fi

  if [[ ! -f "$DB_URL_FILE" ]]; then
    echo "DATABASE_URL_FILE not found: $DB_URL_FILE" >&2
    write_report_json "fail" 1 0 0 0 ""
    exit 1
  fi

  if [[ -n "$DB_URL_JSON_PATH" ]]; then
    if ! DB_URL="$(resolve_db_url_from_json_file 2>/dev/null)"; then
      echo "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH" >&2
      write_report_json "fail" 1 0 0 0 ""
      exit 1
    fi
    return 0
  fi

  DB_URL="$(tr -d '\r' < "$DB_URL_FILE" | head -n 1 | xargs)"
}

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "env file not found: $ENV_FILE" >&2
    write_report_json "fail" 1 0 0 0 ""
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  DB_URL="${DATABASE_URL:-$DB_URL}"
  DB_URL_FILE="${DATABASE_URL_FILE:-$DB_URL_FILE}"
  DB_URL_JSON="${DATABASE_URL_JSON:-$DB_URL_JSON}"
  DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-$DB_URL_JSON_PATH}"
  REPORT_JSON_PATH="${REPORT_JSON_PATH:-$REPORT_JSON_PATH}"
  REPORT_JSON_PATH_FILE="${REPORT_JSON_PATH_FILE:-$REPORT_JSON_PATH_FILE}"
  REPORT_JSON_PATH_JSON="${REPORT_JSON_PATH_JSON:-$REPORT_JSON_PATH_JSON}"
  REPORT_JSON_PATH_JSON_PATH="${REPORT_JSON_PATH_JSON_PATH:-$REPORT_JSON_PATH_JSON_PATH}"
fi

resolve_report_json_path

resolve_db_url

if $DRY_RUN; then
  echo "[DRY-RUN] would verify auth runtime tables and required columns"
  write_report_json "pass" 0 3 28 0 ""
  exit 0
fi

if [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL or DATABASE_URL_FILE is required" >&2
  write_report_json "fail" 1 0 0 0 ""
  exit 1
fi

if [[ "$DB_URL" == *"://example"* ]]; then
  echo "refusing placeholder DATABASE_URL: $DB_URL" >&2
  write_report_json "fail" 1 0 0 0 ""
  exit 1
fi

read -r -d '' SQL <<'SQL' || true
with expected(table_name, column_name) as (
  values
    ('users', 'id'),
    ('users', 'oauth_provider'),
    ('users', 'oauth_subject'),
    ('users', 'email'),
    ('users', 'display_name'),
    ('users', 'role'),
    ('users', 'status'),
    ('users', 'is_privacy_officer'),
    ('users', 'legal_hold_until'),
    ('users', 'last_login_at'),
    ('users', 'created_at'),
    ('users', 'updated_at'),
    ('auth_sessions', 'id'),
    ('auth_sessions', 'user_id'),
    ('auth_sessions', 'refresh_token_hash'),
    ('auth_sessions', 'user_agent'),
    ('auth_sessions', 'ip_hash'),
    ('auth_sessions', 'expires_at'),
    ('auth_sessions', 'revoked_at'),
    ('auth_sessions', 'created_at'),
    ('auth_sessions', 'updated_at'),
    ('oauth_states', 'id'),
    ('oauth_states', 'state_hash'),
    ('oauth_states', 'pkce_verifier_hash'),
    ('oauth_states', 'redirect_uri'),
    ('oauth_states', 'expires_at'),
    ('oauth_states', 'consumed_at'),
    ('oauth_states', 'created_at')
), actual as (
  select table_name, column_name
  from information_schema.columns
  where table_schema = 'public'
), missing as (
  select e.table_name, e.column_name
  from expected e
  left join actual a
    on a.table_name = e.table_name
   and a.column_name = e.column_name
  where a.column_name is null
), summary as (
  select
    (select count(distinct table_name) from expected) as expected_tables,
    (select count(*) from expected) as expected_columns,
    (select count(*) from missing) as missing_columns
)
select expected_tables, expected_columns, missing_columns from summary;
select table_name, column_name from missing order by table_name, column_name;
SQL

run_smoke() {
  psql "$DB_URL" -v ON_ERROR_STOP=1 -At -F '|' -c "$SQL"
}

RESULT=""
exit_code=0
if [[ -n "$ARTIFACT_PATH" ]]; then
  if RESULT="$(run_smoke 2>&1 | tee "$ARTIFACT_PATH")"; then
    exit_code=0
  else
    exit_code=$?
  fi
else
  if RESULT="$(run_smoke 2>&1)"; then
    exit_code=0
    printf '%s\n' "$RESULT"
  else
    exit_code=$?
    printf '%s\n' "$RESULT" >&2
  fi
fi

if [[ "$exit_code" -ne 0 ]]; then
  write_report_json "fail" "$exit_code" 0 0 0 ""
  exit "$exit_code"
fi

SUMMARY_LINE="$(printf '%s\n' "$RESULT" | sed -n '1p')"
DETAIL_LINES="$(printf '%s\n' "$RESULT" | sed -n '2,$p')"
EXPECTED_TABLES="$(printf '%s' "$SUMMARY_LINE" | cut -d'|' -f1)"
EXPECTED_COLUMNS="$(printf '%s' "$SUMMARY_LINE" | cut -d'|' -f2)"
MISSING_COLUMNS="$(printf '%s' "$SUMMARY_LINE" | cut -d'|' -f3)"

if [[ "$MISSING_COLUMNS" != "0" ]]; then
  echo "[FAIL] auth runtime smoke detected missing columns:" >&2
  printf '%s\n' "$DETAIL_LINES" | sed '/^$/d' >&2
  write_report_json "fail" 1 "$EXPECTED_TABLES" "$EXPECTED_COLUMNS" "$MISSING_COLUMNS" "$DETAIL_LINES"
  exit 1
fi

echo "[OK] auth runtime smoke passed (${EXPECTED_TABLES} tables, ${EXPECTED_COLUMNS} required columns)"
if [[ -n "$ARTIFACT_PATH" ]]; then
  echo "[OK] artifact saved to $ARTIFACT_PATH"
fi
write_report_json "pass" 0 "$EXPECTED_TABLES" "$EXPECTED_COLUMNS" "$MISSING_COLUMNS" "$DETAIL_LINES"
