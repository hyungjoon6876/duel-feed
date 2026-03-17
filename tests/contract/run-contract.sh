#!/usr/bin/env bash
set -euo pipefail

# ── Contract tests: Schemathesis vs OpenAPI spec ─────────────────────────
# Runs property-based API contract tests against the Duel Feed API.
# Generates a JSON report to artifacts/contract-report.json.
#
# Environment:
#   API_URL       - base URL of the running API  (default: http://localhost:18080)
#   MAX_EXAMPLES  - hypothesis max examples       (default: 50)
#
# Flags:
#   --dry-run     - validate spec only, do not hit a live server
# ─────────────────────────────────────────────────────────────────────────

SCRIPT_NAME="contract-test"
ROOT_DIR="${ROOT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
SPEC_PATH="${ROOT_DIR}/docs/openapi/v1.yaml"
ARTIFACT_DIR="${ROOT_DIR}/artifacts"
REPORT_PATH="${ARTIFACT_DIR}/contract-report.json"

API_URL="${API_URL:-http://localhost:18080}"
MAX_EXAMPLES="${MAX_EXAMPLES:-50}"
DRY_RUN=0

# ── Parse flags ──────────────────────────────────────────────────────────

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "[$SCRIPT_NAME] unknown flag: $arg" >&2
      echo "usage: $0 [--dry-run]" >&2
      exit 1
      ;;
  esac
done

# ── Logging helpers ──────────────────────────────────────────────────────

info()  { echo "[$SCRIPT_NAME] $*"; }
fail()  { echo "[$SCRIPT_NAME] FAIL  $*" >&2; }
pass()  { echo "[$SCRIPT_NAME] PASS  $*"; }

# ── Preflight checks ────────────────────────────────────────────────────

if ! command -v st >/dev/null 2>&1; then
  fail "schemathesis CLI (st) not found on PATH"
  echo "" >&2
  echo "  Install with:  pip install schemathesis" >&2
  echo "  Or via pipx:   pipx install schemathesis" >&2
  echo "" >&2
  exit 1
fi

if [[ ! -f "$SPEC_PATH" ]]; then
  fail "OpenAPI spec not found at $SPEC_PATH"
  exit 1
fi

info "spec=$SPEC_PATH"
info "api_url=$API_URL"
info "max_examples=$MAX_EXAMPLES"
info "dry_run=$DRY_RUN"

mkdir -p "$ARTIFACT_DIR"

# ── Dry-run mode: validate the spec only ─────────────────────────────────

if [[ "$DRY_RUN" -eq 1 ]]; then
  info "dry-run: validating OpenAPI spec only (no server required)"

  if st run --dry-run "$SPEC_PATH" --base-url "$API_URL" 2>&1; then
    pass "spec validation succeeded (dry-run)"

    # Write a minimal report so downstream CI can parse it
    node -e "
      const fs = require('node:fs');
      fs.writeFileSync('$REPORT_PATH', JSON.stringify({
        mode: 'dry-run',
        spec: '$SPEC_PATH',
        generatedAt: new Date().toISOString(),
        result: 'pass',
        errors: []
      }, null, 2) + '\n');
    "
    info "report=$REPORT_PATH"
    exit 0
  else
    fail "spec validation failed (dry-run)"
    exit 1
  fi
fi

# ── Live run ─────────────────────────────────────────────────────────────

info "running schemathesis against live API..."

CASSETTE_PATH="${ARTIFACT_DIR}/contract-cassette.yaml"
EXIT_CODE=0

st run \
  "$SPEC_PATH" \
  --base-url "$API_URL" \
  --hypothesis-max-examples="$MAX_EXAMPLES" \
  --checks all \
  --cassette-path "$CASSETTE_PATH" \
  --report "$REPORT_PATH" \
  --show-trace \
  --validate-schema=true \
  2>&1 || EXIT_CODE=$?

if [[ "$EXIT_CODE" -eq 0 ]]; then
  pass "all contract tests passed"
else
  fail "contract tests failed (exit_code=$EXIT_CODE)"
fi

info "report=$REPORT_PATH"
[[ -f "$CASSETTE_PATH" ]] && info "cassette=$CASSETTE_PATH"

exit "$EXIT_CODE"
