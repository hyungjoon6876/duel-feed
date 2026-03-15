#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/restore-verify.sh --dump <path> [--checksum <path>] [--artifact <path>] [--dry-run]

Restores PostgreSQL dump and runs post-restore verification checks aligned with PLAN 13.13:
- key table counts
- status integrity checks
- optional checksum verification before restore
- writes markdown artifact summary

Environment:
  ENV_FILE                optional shell env file to source before reading DATABASE_URL / DATABASE_URL_FILE
  DATABASE_URL            PostgreSQL connection string (required unless DATABASE_URL_FILE / DATABASE_URL_JSON is used)
  DATABASE_URL_FILE       optional file containing DATABASE_URL (used when DATABASE_URL / DATABASE_URL_JSON is unset)
  DATABASE_URL_JSON       optional JSON string containing DATABASE_URL at DATABASE_URL_JSON_PATH
  DATABASE_URL_JSON_PATH  optional dot path when DATABASE_URL_FILE or DATABASE_URL_JSON contains JSON (for example secrets.db.url)
EOF
}

DRY_RUN=false
DUMP_PATH=""
CHECKSUM_PATH=""
ARTIFACT_PATH="${ARTIFACT_PATH:-artifacts/backup-restore-report.md}"
ENV_FILE="${ENV_FILE:-}"
DB_URL="${DATABASE_URL:-}"
DB_URL_FILE="${DATABASE_URL_FILE:-}"
DB_URL_JSON="${DATABASE_URL_JSON:-}"
DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --dump) DUMP_PATH="${2:-}"; shift 2 ;;
    --checksum) CHECKSUM_PATH="${2:-}"; shift 2 ;;
    --artifact) ARTIFACT_PATH="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage >&2; exit 1 ;;
  esac
done

fail() {
  echo "$*" >&2
  exit 1
}

resolve_json_string() {
  python3 - <<'PY' "$1" "$2"
import json
import sys

payload = json.loads(sys.argv[1])
value = payload
for part in sys.argv[2].split('.'):
    if isinstance(value, dict) and part in value:
        value = value[part]
    else:
        sys.exit(1)
if not isinstance(value, str) or not value.strip():
    sys.exit(1)
print(value.strip())
PY
}

if [[ -n "$ENV_FILE" ]]; then
  [[ -f "$ENV_FILE" ]] || fail "env file not found: $ENV_FILE"
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  DB_URL="${DATABASE_URL:-$DB_URL}"
  DB_URL_FILE="${DATABASE_URL_FILE:-$DB_URL_FILE}"
  DB_URL_JSON="${DATABASE_URL_JSON:-$DB_URL_JSON}"
  DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-$DB_URL_JSON_PATH}"
fi

if [[ -n "$DB_URL_JSON" ]]; then
  [[ -n "$DB_URL_JSON_PATH" ]] || fail "DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set"
  DB_URL="$(resolve_json_string "$DB_URL_JSON" "$DB_URL_JSON_PATH")" \
    || fail "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH"
fi

if [[ -z "$DB_URL" && -n "$DB_URL_FILE" ]]; then
  [[ -f "$DB_URL_FILE" ]] || fail "DATABASE_URL_FILE not found: $DB_URL_FILE"
  raw_db_value="$(tr -d '\r' < "$DB_URL_FILE")"
  if [[ -n "$DB_URL_JSON_PATH" ]]; then
    DB_URL="$(resolve_json_string "$raw_db_value" "$DB_URL_JSON_PATH")" \
      || fail "DATABASE_URL_JSON_PATH not found or not a non-empty string: $DB_URL_JSON_PATH"
  else
    DB_URL="$(printf '%s' "$raw_db_value" | head -n 1 | xargs)"
  fi
fi

[[ -n "$DB_URL" ]] || fail "DATABASE_URL, DATABASE_URL_JSON, or DATABASE_URL_FILE is required"
[[ -n "$DUMP_PATH" ]] || fail "--dump is required"
[[ -f "$DUMP_PATH" ]] || fail "dump not found: $DUMP_PATH"

if [[ -n "$CHECKSUM_PATH" ]]; then
  [[ -f "$CHECKSUM_PATH" ]] || fail "checksum not found: $CHECKSUM_PATH"
fi

if $DRY_RUN; then
  echo "[DRY-RUN] optional checksum verify"
  echo "[DRY-RUN] pg_restore --clean --if-exists -d <DATABASE_URL> $DUMP_PATH"
  echo "[DRY-RUN] run status integrity SQL checks (PLAN 13.13)"
  echo "[DRY-RUN] write artifact: $ARTIFACT_PATH"
  exit 0
fi

if [[ -n "$CHECKSUM_PATH" ]]; then
  expected="$(awk '{print $1}' "$CHECKSUM_PATH")"
  actual="$(shasum -a 256 "$DUMP_PATH" | awk '{print $1}')"
  [[ -n "$expected" ]] || fail "checksum file is empty: $CHECKSUM_PATH"
  [[ "$expected" == "$actual" ]] || fail "checksum mismatch: expected=$expected actual=$actual"
fi

start_ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
pg_restore --clean --if-exists -d "$DB_URL" "$DUMP_PATH"

read -r users_count matches_count votes_count comments_count reports_count moderation_actions_count evaluated_without_ai terminal_without_resolved deleted_without_alias < <(
  psql "$DB_URL" -X -A -t -v ON_ERROR_STOP=1 <<'SQL'
select
  (select count(*) from users),
  (select count(*) from matches),
  (select count(*) from votes),
  (select count(*) from comments),
  (select count(*) from reports),
  (select count(*) from moderation_actions),
  (select count(*) from matches where status='evaluated' and ai_result is null),
  (select count(*) from reports where status in ('dismissed','action_taken','escalated') and resolved_at is null),
  (select count(*) from users where status='deleted' and display_name not like 'deleted-user-%');
SQL
)

if [[ "$evaluated_without_ai" != "0" ]]; then
  fail "restore integrity failed: evaluated_without_ai_result=$evaluated_without_ai"
fi
if [[ "$terminal_without_resolved" != "0" ]]; then
  fail "restore integrity failed: report_terminal_without_resolved_at=$terminal_without_resolved"
fi
if [[ "$deleted_without_alias" != "0" ]]; then
  fail "restore integrity failed: deleted_user_alias_mismatch=$deleted_without_alias"
fi

mkdir -p "$(dirname "$ARTIFACT_PATH")"
end_ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat > "$ARTIFACT_PATH" <<EOF
# Backup Restore Report

- started_at_utc: $start_ts
- completed_at_utc: $end_ts
- dump_path: $DUMP_PATH
- checksum_verified: $([[ -n "$CHECKSUM_PATH" ]] && echo true || echo false)
- restore_success: true

## Row counts

- users: $users_count
- matches: $matches_count
- votes: $votes_count
- comments: $comments_count
- reports: $reports_count
- moderation_actions: $moderation_actions_count

## Integrity checks

- matches.evaluated requires ai_result: PASS
- terminal reports require resolved_at: PASS
- deleted users require alias display_name: PASS
EOF

echo "[OK] restore+verify completed"
