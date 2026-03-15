#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
QUEUE_SCRIPT="$ROOT_DIR/scripts/ops/queue-replay.sh"
NOTIFICATION_SCRIPT="$ROOT_DIR/scripts/ops/notification-replay.sh"

# queue-specific default limits
out="$($QUEUE_SCRIPT --queue match-evaluation-dlq --reason 'valid replay reason' --change-id chg-1 --dry-run)"
[[ "$out" == *"limit      : 10"* ]] || { echo "expected match-evaluation default limit 10" >&2; exit 1; }

out="$($QUEUE_SCRIPT --queue report-triage-dlq --reason 'valid replay reason' --incident-id inc-1 --dry-run)"
[[ "$out" == *"limit      : 20"* ]] || { echo "expected report-triage default limit 20" >&2; exit 1; }
[[ "$out" == *"incidentId : inc-1"* ]] || { echo "expected incident id output" >&2; exit 1; }

# queue-specific hard max should reject
if $QUEUE_SCRIPT --queue match-evaluation-dlq --limit 11 --reason 'valid replay reason' --change-id chg-1 --dry-run >/dev/null 2>&1; then
  echo "expected match-evaluation limit validation failure" >&2
  exit 1
fi

if $QUEUE_SCRIPT --queue report-triage-dlq --limit 21 --reason 'valid replay reason' --change-id chg-1 --dry-run >/dev/null 2>&1; then
  echo "expected report-triage limit validation failure" >&2
  exit 1
fi

# notification wrapper limit + ref-kind passthrough
out="$($NOTIFICATION_SCRIPT --reason 'valid replay reason' --incident-id inc-99 --dry-run)"
[[ "$out" == *"limit      : 50"* ]] || { echo "expected notification default limit 50" >&2; exit 1; }
[[ "$out" == *"incidentId : inc-99"* ]] || { echo "expected notification incident output" >&2; exit 1; }

if $NOTIFICATION_SCRIPT --reason 'valid replay reason' --change-id chg-1 --limit 51 --dry-run >/dev/null 2>&1; then
  echo "expected notification limit validation failure" >&2
  exit 1
fi

echo "queue-replay tests passed"
