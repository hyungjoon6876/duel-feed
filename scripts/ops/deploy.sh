#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_BASE="${ROOT_DIR}/infra/docker/docker-compose.yml"
COMPOSE_PROD="${ROOT_DIR}/infra/docker/docker-compose.prod.yml"
CLOUDFLARED_CFG="${ROOT_DIR}/infra/docker/cloudflared/config.yml"
DEPLOY_LOG="${ROOT_DIR}/docs/ops/deploy-log.md"

RELEASE_ID=""
CHANGE_ID=""
DRY_RUN=false
MIGRATION_CMD="docker compose -f ${COMPOSE_BASE} -f ${COMPOSE_PROD} run --rm api-migrate"

usage() {
  cat <<'USAGE'
Usage: scripts/ops/deploy.sh --release-id <id> [--change-id <id>] [--dry-run]

Required:
  --release-id <id>   Release identifier for deploy log

Optional:
  --change-id <id>    Change request id
  --dry-run           Print commands only (no execution)

Environment overrides:
  MIGRATION_CMD       Override migration command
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
  local step="$1" status="$2"
  local now
  now="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  local line="| ${now} | ${RELEASE_ID} | ${CHANGE_ID:-n/a} | ${step} | ${status} |"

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
    --release-id)
      RELEASE_ID="${2:-}"
      shift 2
      ;;
    --change-id)
      CHANGE_ID="${2:-}"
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

if [[ -z "$RELEASE_ID" ]]; then
  echo "--release-id is required" >&2
  usage
  exit 1
fi

run_cmd "docker compose -f '${COMPOSE_BASE}' -f '${COMPOSE_PROD}' config >/dev/null"
append_log "preflight:compose-config" "pass"

run_cmd "cloudflared tunnel ingress validate -f '${CLOUDFLARED_CFG}' >/dev/null"
append_log "preflight:ingress-validate" "pass"

run_cmd "$MIGRATION_CMD"
append_log "data-gate:migration" "pass"

run_cmd "docker compose -f '${COMPOSE_BASE}' -f '${COMPOSE_PROD}' --profile app --profile data --profile edge up -d --remove-orphans"
append_log "rollout:compose-up" "pass"

if [[ -x "${ROOT_DIR}/scripts/ops/deploy-smoke.sh" ]]; then
  run_cmd "${ROOT_DIR}/scripts/ops/deploy-smoke.sh"
  append_log "post-gate:smoke" "pass"
else
  append_log "post-gate:smoke" "skipped(no-script)"
fi

echo "[OK] deploy workflow completed for release_id=${RELEASE_ID}"
