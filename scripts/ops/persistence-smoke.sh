#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-}"
DB_URL="${DATABASE_URL:-}"
DB_URL_FILE="${DATABASE_URL_FILE:-}"
DB_URL_JSON="${DATABASE_URL_JSON:-}"
DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-}"
ARTIFACT_PATH="${ARTIFACT_PATH:-}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-}"
DRY_RUN=false

usage() {
  cat <<'USAGE'
Usage: scripts/ops/persistence-smoke.sh [--dry-run]

Checks live PostgreSQL persistence prerequisites for Duel Feed critical features.

Verifies these relations/columns exist:
- oauth_states: id,state_hash,pkce_verifier_hash,redirect_uri,expires_at,consumed_at
- report_reviews: id,report_id,reviewer_user_id,decision,action,note,evidence_urls,created_at,audit_id
- report_appeals: id,report_id,appellant_user_id,status,reason,evidence_urls,created_at,updated_at
- report_appeal_reviews: id,appeal_id,reviewer_user_id,decision,action,note,evidence_urls,created_at,audit_id

Env vars:
  ENV_FILE              Optional shell env file to source before reading DATABASE_URL / DATABASE_URL_FILE
  DATABASE_URL          PostgreSQL connection string (required unless --dry-run)
  DATABASE_URL_FILE     Optional file containing DATABASE_URL (used when DATABASE_URL / DATABASE_URL_JSON is unset)
  DATABASE_URL_JSON     Optional JSON string containing DATABASE_URL at DATABASE_URL_JSON_PATH
  DATABASE_URL_JSON_PATH Optional dot path when DATABASE_URL_FILE or DATABASE_URL_JSON contains JSON (for example secrets.db.url)
  ARTIFACT_PATH         Optional path to write command output log
  REPORT_JSON_PATH      Optional path to write a JSON summary report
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

if [[ -n "$REPORT_JSON_PATH" ]]; then
  mkdir -p "$(dirname "$REPORT_JSON_PATH")"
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
    "check": "persistence-smoke",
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
fi

resolve_db_url

if $DRY_RUN; then
  echo "[DRY-RUN] would verify oauth/report persistence tables and required columns"
  write_report_json "pass" 0 4 32 0 ""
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
    ('oauth_states', 'id'),
    ('oauth_states', 'state_hash'),
    ('oauth_states', 'pkce_verifier_hash'),
    ('oauth_states', 'redirect_uri'),
    ('oauth_states', 'expires_at'),
    ('oauth_states', 'consumed_at'),
    ('report_reviews', 'id'),
    ('report_reviews', 'report_id'),
    ('report_reviews', 'reviewer_user_id'),
    ('report_reviews', 'decision'),
    ('report_reviews', 'action'),
    ('report_reviews', 'note'),
    ('report_reviews', 'evidence_urls'),
    ('report_reviews', 'created_at'),
    ('report_reviews', 'audit_id'),
    ('report_appeals', 'id'),
    ('report_appeals', 'report_id'),
    ('report_appeals', 'appellant_user_id'),
    ('report_appeals', 'status'),
    ('report_appeals', 'reason'),
    ('report_appeals', 'evidence_urls'),
    ('report_appeals', 'created_at'),
    ('report_appeals', 'updated_at'),
    ('report_appeal_reviews', 'id'),
    ('report_appeal_reviews', 'appeal_id'),
    ('report_appeal_reviews', 'reviewer_user_id'),
    ('report_appeal_reviews', 'decision'),
    ('report_appeal_reviews', 'action'),
    ('report_appeal_reviews', 'note'),
    ('report_appeal_reviews', 'evidence_urls'),
    ('report_appeal_reviews', 'created_at'),
    ('report_appeal_reviews', 'audit_id')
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
  echo "[FAIL] persistence smoke detected missing columns:" >&2
  printf '%s\n' "$DETAIL_LINES" | sed '/^$/d' >&2
  write_report_json "fail" 1 "$EXPECTED_TABLES" "$EXPECTED_COLUMNS" "$MISSING_COLUMNS" "$DETAIL_LINES"
  exit 1
fi

echo "[OK] persistence smoke passed (${EXPECTED_TABLES} tables, ${EXPECTED_COLUMNS} required columns)"
if [[ -n "$ARTIFACT_PATH" ]]; then
  echo "[OK] artifact saved to $ARTIFACT_PATH"
fi
write_report_json "pass" 0 "$EXPECTED_TABLES" "$EXPECTED_COLUMNS" "$MISSING_COLUMNS" "$DETAIL_LINES"
