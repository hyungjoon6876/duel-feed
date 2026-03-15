#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${ENV_FILE:-}"
DB_URL="${DATABASE_URL:-}"
DB_URL_FILE="${DATABASE_URL_FILE:-}"
DB_URL_JSON="${DATABASE_URL_JSON:-}"
DB_URL_JSON_PATH="${DATABASE_URL_JSON_PATH:-}"
WINDOW_MINUTES="${WINDOW_MINUTES:-15}"
BREACH_THRESHOLD="${BREACH_THRESHOLD:-5}"
LOOKBACK_HOURS="${LOOKBACK_HOURS:-24}"
ALERT_COMMAND="${ALERT_COMMAND:-}"
REPORT_PATH="${REPORT_PATH:-}"
DRY_RUN=false

usage() {
  cat <<'USAGE'
Usage: scripts/ops/report-assignment-sla-check.sh [--dry-run]

Checks report assignment SLA metrics:
- p95(first assignment latency) over recent window
- breach count where first assignment latency > 30 minutes

Env vars:
  ENV_FILE           optional shell env file to source before reading DATABASE_URL / DATABASE_URL_FILE
  DATABASE_URL       required unless --dry-run
  DATABASE_URL_FILE  optional file containing DATABASE_URL (used when DATABASE_URL / DATABASE_URL_JSON is unset)
  DATABASE_URL_JSON  optional JSON string containing DATABASE_URL at DATABASE_URL_JSON_PATH
  DATABASE_URL_JSON_PATH optional dot path when DATABASE_URL_FILE or DATABASE_URL_JSON contains JSON (for example secrets.db.url)
  WINDOW_MINUTES     rolling breach window in minutes (default: 15)
  BREACH_THRESHOLD   alert threshold count in window (default: 5)
  LOOKBACK_HOURS     sample lookback for p95 in hours (default: 24)
  ALERT_COMMAND      optional shell command executed when breach threshold is met
                     receives SLA_P95_MS, SLA_BREACH_COUNT, SLA_BREACH_THRESHOLD,
                     SLA_WINDOW_MINUTES, SLA_LOOKBACK_HOURS env vars
  REPORT_PATH        optional JSON output path for automation/alarm fan-out
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 1 ;;
  esac
done

if $DRY_RUN; then
  echo "[DRY-RUN] would compute report_assignment_latency_ms p95 (lookback=${LOOKBACK_HOURS}h)"
  echo "[DRY-RUN] would compute report_assignment_sla_breach_total (window=${WINDOW_MINUTES}m, threshold=${BREACH_THRESHOLD})"
  if [[ -n "$ALERT_COMMAND" ]]; then
    echo "[DRY-RUN] would execute ALERT_COMMAND when threshold is met"
  fi
  if [[ -n "$REPORT_PATH" ]]; then
    echo "[DRY-RUN] would write JSON report to REPORT_PATH"
  fi
  exit 0
fi

resolve_db_url_from_json() {
  python3 - <<'PY' "$1" "$DB_URL_JSON_PATH"
import json
import sys

parsed = json.loads(sys.argv[1])
json_path = [segment for segment in sys.argv[2].split('.') if segment]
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

if [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL, DATABASE_URL_JSON, or DATABASE_URL_FILE is required" >&2
  exit 1
fi

stats=$(psql "$DB_URL" -v ON_ERROR_STOP=1 -At <<SQL
with first_assignment as (
  select
    r.id as report_id,
    r.created_at as report_created_at,
    min(a.created_at) as first_assigned_at
  from reports r
  join report_assignments a on a.report_id = r.id
  where r.created_at >= now() - interval '${LOOKBACK_HOURS} hour'
  group by r.id, r.created_at
), latency as (
  select
    report_id,
    extract(epoch from (first_assigned_at - report_created_at)) * 1000 as latency_ms,
    first_assigned_at
  from first_assignment
), pct as (
  select coalesce(percentile_cont(0.95) within group (order by latency_ms), 0) as p95_latency_ms
  from latency
), breaches as (
  select count(*)::int as breach_count
  from latency
  where latency_ms > 1800000
    and first_assigned_at >= now() - interval '${WINDOW_MINUTES} minute'
)
select
  (select p95_latency_ms from pct),
  (select breach_count from breaches);
SQL
)

p95_ms=$(echo "$stats" | cut -d'|' -f1)
breach_count=$(echo "$stats" | cut -d'|' -f2)
status_label="ok"
if (( breach_count >= BREACH_THRESHOLD )); then
  status_label="alert"
fi

printf 'report_assignment_latency_ms %.0f\n' "$p95_ms"
printf 'report_assignment_sla_breach_total %d\n' "$breach_count"

if [[ -n "$REPORT_PATH" ]]; then
  python3 - <<'PY' "$REPORT_PATH" "$p95_ms" "$breach_count" "$BREACH_THRESHOLD" "$WINDOW_MINUTES" "$LOOKBACK_HOURS" "$status_label"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

report_path = Path(sys.argv[1])
report_path.parent.mkdir(parents=True, exist_ok=True)
report = {
    "status": sys.argv[7],
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    "metrics": {
        "p95LatencyMs": float(sys.argv[2]),
        "breachCount": int(sys.argv[3]),
    },
    "thresholds": {
        "breachCount": int(sys.argv[4]),
        "windowMinutes": int(sys.argv[5]),
        "lookbackHours": int(sys.argv[6]),
    },
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding='utf-8')
PY
fi

if (( breach_count >= BREACH_THRESHOLD )); then
  echo "[ALERT] report assignment SLA breaches=${breach_count} (threshold=${BREACH_THRESHOLD})" >&2
  if [[ -n "$ALERT_COMMAND" ]]; then
    SLA_P95_MS="$p95_ms" \
    SLA_BREACH_COUNT="$breach_count" \
    SLA_BREACH_THRESHOLD="$BREACH_THRESHOLD" \
    SLA_WINDOW_MINUTES="$WINDOW_MINUTES" \
    SLA_LOOKBACK_HOURS="$LOOKBACK_HOURS" \
    sh -c "$ALERT_COMMAND"
  fi
  exit 2
fi

echo "[OK] report assignment SLA check completed"
