#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_BASE="${ROOT_DIR}/infra/docker/docker-compose.yml"
COMPOSE_PROD="${ROOT_DIR}/infra/docker/docker-compose.prod.yml"
DEPLOY_LOG="${ROOT_DIR}/docs/ops/deploy-log.md"

ROLLBACK_TO=""
RELEASE_ID=""
CHANGE_ID=""
REASON=""
DRY_RUN=false

usage() {
  cat <<'USAGE'
Usage: scripts/ops/rollback.sh --rollback-to <release_tag> --release-id <failed_release> --reason <text> [--change-id <id>] [--dry-run]
USAGE
}

run_cmd() {
  local cmd="$1"
  if $DRY_RUN; then
    echo "[dry-run] $cmd"
  else
    echo "[run] $cmd"
    eval "$cmd"
  fi
}

append_log() {
  local status="$1"
  local now
  now="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  local line="| ${now} | ${RELEASE_ID} | ${CHANGE_ID:-n/a} | rollback(to=${ROLLBACK_TO};reason=${REASON}) | ${status} |"

  if $DRY_RUN; then
    echo "[dry-run] log: ${line}"
    return
  fi

  if [[ ! -f "$DEPLOY_LOG" ]]; then
    mkdir -p "$(dirname "$DEPLOY_LOG")"
    cat >"$DEPLOY_LOG" <<'EOF'
# Deploy Log

| timestamp_utc | release_id | change_id | step | status |
|---|---|---|---|---|
EOF
  fi

  echo "$line" >>"$DEPLOY_LOG"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --rollback-to)
      ROLLBACK_TO="${2:-}"
      shift 2
      ;;
    --release-id)
      RELEASE_ID="${2:-}"
      shift 2
      ;;
    --change-id)
      CHANGE_ID="${2:-}"
      shift 2
      ;;
    --reason)
      REASON="${2:-}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$ROLLBACK_TO" || -z "$RELEASE_ID" || -z "$REASON" ]]; then
  echo "--rollback-to, --release-id, --reason are required" >&2
  usage
  exit 1
fi

run_cmd "docker compose -f '${COMPOSE_BASE}' -f '${COMPOSE_PROD}' config >/dev/null"
run_cmd "RELEASE_TAG='${ROLLBACK_TO}' docker compose -f '${COMPOSE_BASE}' -f '${COMPOSE_PROD}' --profile app --profile data --profile edge up -d --remove-orphans"
append_log "pass"

echo "[OK] rollback workflow completed: release_id=${RELEASE_ID}, rollback_to=${ROLLBACK_TO}"
