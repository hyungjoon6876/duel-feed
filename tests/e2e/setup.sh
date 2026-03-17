#!/usr/bin/env bash
# tests/e2e/setup.sh — Bring up E2E test environment via Docker Compose
#
# Usage:
#   ./tests/e2e/setup.sh          # start + run tests + tear down
#   ./tests/e2e/setup.sh up       # start only (leave running)
#   ./tests/e2e/setup.sh down     # tear down only
#   ./tests/e2e/setup.sh logs     # follow docker compose logs

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE_FILE="${REPO_ROOT}/infra/docker-compose.yml"
E2E_PROJECT_NAME="duel-feed-e2e"
API_PORT="${API_PORT:-18080}"
API_BASE="http://localhost:${API_PORT}/api/v1"

# Timeout for waiting on API readiness (seconds)
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"

log() { printf '\033[0;36m[e2e] %s\033[0m\n' "$*"; }
err() { printf '\033[0;31m[e2e] ERROR: %s\033[0m\n' "$*" >&2; }

# ---------------------------------------------------------------------------
# Docker Compose wrappers
# ---------------------------------------------------------------------------
compose() {
  if [ -f "$COMPOSE_FILE" ]; then
    docker compose -f "$COMPOSE_FILE" -p "$E2E_PROJECT_NAME" "$@"
  else
    err "Docker Compose file not found at ${COMPOSE_FILE}"
    err "Create infra/docker-compose.yml or set COMPOSE_FILE to override."
    exit 1
  fi
}

start_services() {
  log "Starting services (project=${E2E_PROJECT_NAME})..."
  compose up -d --build --wait 2>/dev/null || compose up -d --build

  log "Waiting for API readiness at ${API_BASE}/healthz ..."
  local elapsed=0
  while [ "$elapsed" -lt "$HEALTH_TIMEOUT" ]; do
    if curl -sf "${API_BASE}/healthz" >/dev/null 2>&1; then
      log "API is healthy."
      return 0
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done

  err "API did not become healthy within ${HEALTH_TIMEOUT}s."
  compose logs --tail=40
  return 1
}

stop_services() {
  log "Stopping services (project=${E2E_PROJECT_NAME})..."
  compose down -v --remove-orphans 2>/dev/null || true
}

run_e2e_tests() {
  log "Running E2E tests..."
  cd "$REPO_ROOT"

  E2E_ENABLED=1 \
  API_BASE="${API_BASE}" \
  node --import tsx --test tests/e2e/e2e-scenarios.test.ts

  local exit_code=$?
  if [ $exit_code -eq 0 ]; then
    log "E2E tests passed."
  else
    err "E2E tests failed (exit code ${exit_code})."
  fi
  return $exit_code
}

# ---------------------------------------------------------------------------
# Seed data (optional — applied after services are up)
# ---------------------------------------------------------------------------
apply_seed() {
  local seed_file="${REPO_ROOT}/tests/fixtures/seed.v1.sql"
  if [ -f "$seed_file" ]; then
    log "Applying seed data from ${seed_file}..."
    compose exec -T postgres psql -U duel_user -d duel_feed -f /dev/stdin <"$seed_file" 2>/dev/null || true
  else
    log "No seed file at ${seed_file} — skipping."
  fi
}

# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
case "${1:-run}" in
  up)
    start_services
    apply_seed
    log "Services are running. Use 'E2E_ENABLED=1 API_BASE=${API_BASE} node --import tsx --test tests/e2e/e2e-scenarios.test.ts' to run tests."
    ;;
  down)
    stop_services
    ;;
  logs)
    compose logs -f
    ;;
  run|"")
    trap stop_services EXIT
    start_services
    apply_seed
    run_e2e_tests
    ;;
  *)
    err "Unknown command: $1"
    echo "Usage: $0 {up|down|logs|run}" >&2
    exit 1
    ;;
esac
