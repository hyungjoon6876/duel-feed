#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/queue-replay.sh \
    --queue <match-evaluation-dlq|report-triage-dlq|notification-delivery-dlq> \
    --reason "<10..1000 chars>" \
    --incident-id <id> | --change-id <id> \
    [--limit <queue max>] [--api-url <url>] [--token <token>] [--dry-run]

Notes:
- Queue replay max limit: match-evaluation=10, report-triage=20, notification-delivery=50
- Default API URL: ${OPS_API_URL:-http://localhost:18080}
- Default token source: OPS_API_TOKEN env var
- This script requests replay via API. It does not run ad-hoc redis mutations.
EOF
}

QUEUE=""
LIMIT=""
REASON=""
CHANGE_REF=""
CHANGE_REF_KIND=""
DRY_RUN=false
API_URL="${OPS_API_URL:-http://localhost:18080}"
API_TOKEN="${OPS_API_TOKEN:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --queue) QUEUE="${2:-}"; shift 2 ;;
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

[[ -n "$QUEUE" ]] || fail "required: --queue"
[[ -n "$REASON" ]] || fail "required: --reason"
[[ -n "$CHANGE_REF" ]] || fail "required: --incident-id|--change-id"
[[ -n "$CHANGE_REF_KIND" ]] || fail "required: --incident-id|--change-id"
(( ${#REASON} >= 10 && ${#REASON} <= 1000 )) || fail "--reason length must be 10..1000"

queue_limit_default=0
queue_limit_max=0
case "$QUEUE" in
  match-evaluation-dlq)
    queue_limit_default=10
    queue_limit_max=10
    ;;
  report-triage-dlq)
    queue_limit_default=20
    queue_limit_max=20
    ;;
  notification-delivery-dlq)
    queue_limit_default=50
    queue_limit_max=50
    ;;
  *) fail "invalid --queue value: $QUEUE" ;;
esac

if [[ -z "$LIMIT" ]]; then
  LIMIT="$queue_limit_default"
fi

[[ "$LIMIT" =~ ^[0-9]+$ ]] || fail "--limit must be integer"
(( LIMIT >= 1 && LIMIT <= queue_limit_max )) || fail "--limit for $QUEUE must be 1..$queue_limit_max"

if $DRY_RUN; then
  echo "[DRY-RUN] queue replay request"
  echo "  queue      : $QUEUE"
  echo "  limit      : $LIMIT"
  echo "  ${CHANGE_REF_KIND}Id : $CHANGE_REF"
  echo "  reason     : $REASON"
  echo "  apiUrl     : $API_URL"
  exit 0
fi

[[ -n "$API_TOKEN" ]] || fail "OPS_API_TOKEN (or --token) is required for non-dry-run"

escaped_reason="$(printf '%s' "$REASON" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')"
escaped_ref="$(printf '%s' "$CHANGE_REF" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')"

if [[ "$CHANGE_REF_KIND" == "incident" ]]; then
  payload=$(printf '{"queue":"%s","limit":%d,"reason":%s,"incidentId":%s}' \
    "$QUEUE" \
    "$LIMIT" \
    "$escaped_reason" \
    "$escaped_ref")
else
  payload=$(printf '{"queue":"%s","limit":%d,"reason":%s,"changeId":%s}' \
    "$QUEUE" \
    "$LIMIT" \
    "$escaped_reason" \
    "$escaped_ref")
fi

http_code=$(curl -sS -o /tmp/queue-replay-response.json -w '%{http_code}' \
  -X POST "$API_URL/api/v1/admin/queues/replay" \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $API_TOKEN" \
  -H 'X-Confirm-Action: true' \
  -H "X-Change-Id: $CHANGE_REF" \
  --data "$payload")

if [[ "$http_code" =~ ^2 ]]; then
  echo "[OK] replay requested (HTTP $http_code)"
  cat /tmp/queue-replay-response.json
  rm -f /tmp/queue-replay-response.json
  exit 0
fi

echo "[FAIL] replay request failed (HTTP $http_code)" >&2
cat /tmp/queue-replay-response.json >&2 || true
rm -f /tmp/queue-replay-response.json
exit 2
