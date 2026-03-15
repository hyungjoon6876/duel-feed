#!/usr/bin/env bash
set -euo pipefail

# report_targets drift check + repair (PLAN 7.11.1)
# - check every target against reports aggregate
# - repair with refresh_report_target_counts(target_type,target_id)
# - cap repaired targets per run (default 10,000)

DRY_RUN=false
DB_URL="${DATABASE_URL:-}"
LIMIT="${LIMIT:-10000}"

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/repair-report-target-drift.sh [--dry-run] [--database-url <url>] [--limit <n>]

Environment variables:
  DATABASE_URL   PostgreSQL connection string (required)
  LIMIT          max target repairs per run (default 10000)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --database-url) DB_URL="$2"; shift 2 ;;
    --limit) LIMIT="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

if ! $DRY_RUN && [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

if ! [[ "$LIMIT" =~ ^[0-9]+$ ]] || (( LIMIT < 1 || LIMIT > 10000 )); then
  echo "LIMIT must be integer 1..10000" >&2
  exit 1
fi

if $DRY_RUN; then
  cat <<EOF
[DRY-RUN] report target drift check
  limit=$LIMIT
  action=detect drift rows and call refresh_report_target_counts(target_type, target_id)
EOF
  exit 0
fi

START_MS=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)

RESULT=$(psql "$DB_URL" -v ON_ERROR_STOP=1 -tA -v limit="$LIMIT" <<'SQL'
with agg as (
  select
    target_type,
    target_id,
    count(*) filter (where status='open') as open_count,
    count(*) filter (where status='in_review') as in_review_count,
    count(*) as total_count,
    count(distinct reporter_user_id) filter (where status in ('open','in_review')) as distinct_reporter_count,
    max(created_at) as last_reported_at
  from reports
  group by 1,2
),
drift as (
  select a.target_type, a.target_id
  from agg a
  left join report_targets t using (target_type, target_id)
  where t.target_id is null
     or t.open_count <> a.open_count
     or t.in_review_count <> a.in_review_count
     or t.total_count <> a.total_count
     or t.distinct_reporter_count <> a.distinct_reporter_count
),
limited as (
  select target_type, target_id
  from drift
  order by target_type, target_id
  limit :limit
),
repaired as (
  select target_type, target_id, refresh_report_target_counts(target_type, target_id)
  from limited
)
select
  coalesce((select count(*) from agg), 0)::text || '|' ||
  coalesce((select count(*) from drift), 0)::text || '|' ||
  coalesce((select count(*) from repaired), 0)::text;
SQL
)

RESULT="${RESULT//[[:space:]]/}"
CHECKED_COUNT="${RESULT%%|*}"
REST="${RESULT#*|}"
DRIFT_COUNT="${REST%%|*}"
REPAIRED_COUNT="${REST#*|}"

END_MS=$(python3 - <<'PY'
import time
print(int(time.time() * 1000))
PY
)
DURATION_MS=$((END_MS - START_MS))

echo "{\"job\":\"report-target-drift-repair\",\"checked_count\":${CHECKED_COUNT:-0},\"drift_count\":${DRIFT_COUNT:-0},\"repaired_count\":${REPAIRED_COUNT:-0},\"duration_ms\":$DURATION_MS,\"limit\":$LIMIT}"
