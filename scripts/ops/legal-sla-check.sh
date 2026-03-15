#!/usr/bin/env bash
set -euo pipefail

DB_URL="${DATABASE_URL:-}"
WARN_HOURS="${WARN_HOURS:-2}"
DRY_RUN=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

if $DRY_RUN; then
  echo "[DRY-RUN] query legal_requests due within ${WARN_HOURS}h"
  exit 0
fi

psql "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
with due as (
  select id, request_type, status, due_at,
         extract(epoch from (due_at - now()))/3600 as hours_left
  from legal_requests
  where status in ('received','limited')
    and due_at is not null
)
select *
from due
where hours_left <= ${WARN_HOURS}
order by due_at asc;
SQL

echo "[OK] legal SLA check completed"
