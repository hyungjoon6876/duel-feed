#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/notification-replay.sh \
    --reason "<10..1000 chars>" \
    --incident-id <id> | --change-id <id> \
    [--limit <1..50>] [--api-url <url>] [--token <token>] [--dry-run]

Notes:
- Replays notification-delivery DLQ through admin API.
- Default API URL: ${OPS_API_URL:-http://localhost:18080}
- Default token source: OPS_API_TOKEN env var
EOF
}

LIMIT=""
REASON=""
CHANGE_REF=""
CHANGE_REF_KIND=""
DRY_RUN=false
API_URL="${OPS_API_URL:-http://localhost:18080}"
API_TOKEN="${OPS_API_TOKEN:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --limit) LIMIT="${2:-}"; shift 2 ;;
    --reason) REASON="${2:-}"; shift 2 ;;
    --incident-id)
      CHANGE_REF="${2:-}"
      CHANGE_REF_KIND="incident"
      shift 2
      ;;
    --change-id)
      CHANGE_REF="${2:-}"
      CHANGE_REF_KIND="change"
      shift 2
      ;;
    --api-url) API_URL="${2:-}"; shift 2 ;;
    --token) API_TOKEN="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage >&2; exit 1 ;;
  esac
done

fail() {
  echo "$*" >&2
  exit 1
}

[[ -n "$REASON" ]] || fail "required: --reason"
[[ -n "$CHANGE_REF" ]] || fail "required: --incident-id|--change-id"
[[ -n "$CHANGE_REF_KIND" ]] || fail "required: --incident-id|--change-id"
(( ${#REASON} >= 10 && ${#REASON} <= 1000 )) || fail "--reason length must be 10..1000"

if [[ -z "$LIMIT" ]]; then
  LIMIT=50
fi

[[ "$LIMIT" =~ ^[0-9]+$ ]] || fail "--limit must be integer"
(( LIMIT >= 1 && LIMIT <= 50 )) || fail "--limit must be 1..50"

if $DRY_RUN; then
  echo "[DRY-RUN] notification replay request"
  echo "  queue      : notification-delivery-dlq"
  echo "  limit      : $LIMIT"
  echo "  ${CHANGE_REF_KIND}Id : $CHANGE_REF"
  echo "  reason     : $REASON"
  echo "  apiUrl     : $API_URL"
  exit 0
fi

[[ -n "$API_TOKEN" ]] || fail "OPS_API_TOKEN (or --token) is required for non-dry-run"

cmd=("$(dirname "$0")/queue-replay.sh" \
  --queue notification-delivery-dlq \
  --limit "$LIMIT" \
  --reason "$REASON" \
  --api-url "$API_URL" \
  --token "$API_TOKEN")

if [[ "$CHANGE_REF_KIND" == "incident" ]]; then
  cmd+=(--incident-id "$CHANGE_REF")
else
  cmd+=(--change-id "$CHANGE_REF")
fi

exec "${cmd[@]}"
