#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ARTIFACT_DIR="${ARTIFACT_DIR:-$ROOT_DIR/artifacts/release-gate}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-$ARTIFACT_DIR/release-gate-report.json}"
ENV_FILE="${ENV_FILE:-}"
mkdir -p "$ARTIFACT_DIR"

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    echo "[release-gate] env file not found: $ENV_FILE" >&2
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

STEPS_JSON='[]'
FINAL_STATUS='pass'

json_escape() {
  python3 - <<'PY' "$1"
import json
import sys
print(json.dumps(sys.argv[1]))
PY
}

record_step() {
  local name="$1"
  local status="$2"
  local detail="${3:-}"
  local artifact_path="${4:-}"
  local report_path="${5:-}"
  local detail_json artifact_json report_json
  detail_json="$(json_escape "$detail")"
  artifact_json="$(json_escape "$artifact_path")"
  report_json="$(json_escape "$report_path")"
  STEPS_JSON="$(python3 - <<'PY' "$STEPS_JSON" "$name" "$status" "$detail_json" "$artifact_json" "$report_json"
import json
import sys
steps = json.loads(sys.argv[1])
name = sys.argv[2]
status = sys.argv[3]
detail = json.loads(sys.argv[4])
artifact_path = json.loads(sys.argv[5])
report_path = json.loads(sys.argv[6])
steps.append({
    "name": name,
    "status": status,
    "detail": detail or None,
    "artifactPath": artifact_path or None,
    "reportPath": report_path or None,
})
print(json.dumps(steps, separators=(',', ':')))
PY
)"
}

write_report() {
  python3 - <<'PY' "$REPORT_JSON_PATH" "$FINAL_STATUS" "$STEPS_JSON"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

path = Path(sys.argv[1])
status = sys.argv[2]
steps = json.loads(sys.argv[3])
report = {
    "check": "release-gate",
    "status": status,
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    "steps": steps,
}
path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
PY
}

run_step() {
  local name="$1"
  shift
  local detail="${RELEASE_GATE_STEP_DETAIL:-}"
  local artifact_path="${RELEASE_GATE_STEP_ARTIFACT_PATH:-}"
  local report_path="${RELEASE_GATE_STEP_REPORT_PATH:-}"
  echo "[release-gate] START $name"
  if "$@"; then
    echo "[release-gate] PASS  $name"
    record_step "$name" "pass" "$detail" "$artifact_path" "$report_path"
  else
    echo "[release-gate] FAIL  $name" >&2
    FINAL_STATUS='fail'
    record_step "$name" "fail" "$detail" "$artifact_path" "$report_path"
    write_report
    return 1
  fi
}

skip_step() {
  local name="$1"
  local detail="$2"
  local artifact_path="${3:-}"
  local report_path="${4:-}"
  echo "[release-gate] SKIP  $name ($detail)"
  record_step "$name" "skip" "$detail" "$artifact_path" "$report_path"
}

has_any_value() {
  local value
  for value in "$@"; do
    if [[ -n "$value" ]]; then
      return 0
    fi
  done
  return 1
}

run_step "env-validate-dev" bash "$ROOT_DIR/scripts/ops/env-validate.sh" --profile dev
run_step "env-validate-prod" bash "$ROOT_DIR/scripts/ops/env-validate.sh" --profile prod
run_step "env-drift-check" bash "$ROOT_DIR/scripts/ops/env-drift-check.sh"
run_step "legal-docs-gate" bash "$ROOT_DIR/scripts/ops/legal-docs-gate.sh"
run_step "api-quality-gate" bash "$ROOT_DIR/scripts/ops/api-quality-gate.sh"
run_step "fr-status-gate" bash "$ROOT_DIR/scripts/ops/fr-status-gate.sh" "$ROOT_DIR/docs/project/fr-status.md"
run_step "compliance-gate" bash "$ROOT_DIR/scripts/ops/compliance-gate.sh" "$ROOT_DIR/docs/compliance/checklist-status.json"
run_step "log-redaction" bash "$ROOT_DIR/scripts/security/log-redaction-check.sh" "$ROOT_DIR/artifacts" "$ARTIFACT_DIR/log-redaction-report.json"

if has_any_value "${API_BASE_URL:-}" "${API_BASE_URL_FILE:-}" "${API_BASE_URL_JSON:-}" || [[ -n "${API_BASE_URL_JSON_PATH:-}" && -n "${API_BASE_URL_FILE:-}" ]]; then
  has_api_base_url=true
else
  has_api_base_url=false
fi

if has_any_value "${APP_BASE_URL:-}" "${APP_BASE_URL_FILE:-}" "${APP_BASE_URL_JSON:-}" || [[ -n "${APP_BASE_URL_JSON_PATH:-}" && -n "${APP_BASE_URL_FILE:-}" ]]; then
  has_app_base_url=true
else
  has_app_base_url=false
fi

if [[ "$has_api_base_url" == true && "$has_app_base_url" == true ]]; then
  RELEASE_GATE_STEP_DETAIL="live recovery verification via API_BASE_URL/API_BASE_URL_FILE/API_BASE_URL_JSON + APP_BASE_URL/APP_BASE_URL_FILE/APP_BASE_URL_JSON" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/recovery-verify.log" \
  RELEASE_GATE_STEP_REPORT_PATH="$ARTIFACT_DIR/recovery-verify-report.json" \
  run_step "recovery-verify" env \
    ARTIFACT_PATH="$ARTIFACT_DIR/recovery-verify.log" \
    REPORT_JSON_PATH="$ARTIFACT_DIR/recovery-verify-report.json" \
    bash "$ROOT_DIR/scripts/ops/recovery-verify.sh"
else
  skip_step "recovery-verify" "set API_BASE_URL or API_BASE_URL_FILE or API_BASE_URL_JSON and APP_BASE_URL or APP_BASE_URL_FILE or APP_BASE_URL_JSON to enable recovery checks" "$ARTIFACT_DIR/recovery-verify.log" "$ARTIFACT_DIR/recovery-verify-report.json"
fi

if [[ -n "${DATABASE_URL:-${DATABASE_URL_FILE:-${DATABASE_URL_JSON:-}}}" ]]; then
  RELEASE_GATE_STEP_DETAIL="live auth runtime schema smoke via DATABASE_URL or DATABASE_URL_FILE" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/auth-runtime-smoke.log" \
  RELEASE_GATE_STEP_REPORT_PATH="$ARTIFACT_DIR/auth-runtime-smoke-report.json" \
  run_step "auth-runtime-smoke" env \
    ARTIFACT_PATH="$ARTIFACT_DIR/auth-runtime-smoke.log" \
    REPORT_JSON_PATH="$ARTIFACT_DIR/auth-runtime-smoke-report.json" \
    bash "$ROOT_DIR/scripts/ops/auth-runtime-smoke.sh"

  RELEASE_GATE_STEP_DETAIL="live PostgreSQL schema smoke via DATABASE_URL or DATABASE_URL_FILE" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/persistence-smoke.log" \
  RELEASE_GATE_STEP_REPORT_PATH="$ARTIFACT_DIR/persistence-smoke-report.json" \
  run_step "persistence-smoke" env \
    ARTIFACT_PATH="$ARTIFACT_DIR/persistence-smoke.log" \
    REPORT_JSON_PATH="$ARTIFACT_DIR/persistence-smoke-report.json" \
    bash "$ROOT_DIR/scripts/ops/persistence-smoke.sh"
else
  skip_step "auth-runtime-smoke" "set DATABASE_URL or DATABASE_URL_FILE to enable live auth runtime checks" "$ARTIFACT_DIR/auth-runtime-smoke.log" "$ARTIFACT_DIR/auth-runtime-smoke-report.json"
  skip_step "persistence-smoke" "set DATABASE_URL or DATABASE_URL_FILE to enable live PostgreSQL persistence checks" "$ARTIFACT_DIR/persistence-smoke.log" "$ARTIFACT_DIR/persistence-smoke-report.json"
fi

if [[ -n "${DATABASE_URL:-${DATABASE_URL_FILE:-${DATABASE_URL_JSON:-}}}" && -n "${BACKUP_RESTORE_DUMP_PATH:-}" ]]; then
  restore_verify_cmd=(env "ARTIFACT_PATH=$ARTIFACT_DIR/backup-restore-report.md" bash "$ROOT_DIR/scripts/ops/restore-verify.sh" --dump "$BACKUP_RESTORE_DUMP_PATH")
  if [[ -n "${BACKUP_RESTORE_CHECKSUM_PATH:-}" ]]; then
    restore_verify_cmd+=(--checksum "$BACKUP_RESTORE_CHECKSUM_PATH")
  fi
  RELEASE_GATE_STEP_DETAIL="backup restore verification against DATABASE_URL or DATABASE_URL_FILE" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/backup-restore-report.md" \
  run_step "backup-restore-verify" "${restore_verify_cmd[@]}"
else
  skip_step "backup-restore-verify" "set DATABASE_URL or DATABASE_URL_FILE and BACKUP_RESTORE_DUMP_PATH to enable restore verification" "$ARTIFACT_DIR/backup-restore-report.md"
fi

if has_any_value "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL:-}" "${REDIS_URL:-}" "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE:-}" "${REDIS_URL_FILE:-}" "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON:-}" "${REDIS_URL_JSON:-}" || [[ -n "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH:-${REDIS_URL_JSON_PATH:-}}" && ( -n "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE:-}" || -n "${REDIS_URL_FILE:-}" || -n "${DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON:-}" || -n "${REDIS_URL_JSON:-}" ) ]]; then
  RELEASE_GATE_STEP_DETAIL="live BullMQ smoke via DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE/*_JSON inputs" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/worker-bullmq-smoke.log" \
  RELEASE_GATE_STEP_REPORT_PATH="$ARTIFACT_DIR/worker-bullmq-smoke-report.json" \
  run_step "worker-bullmq-smoke" env \
    ARTIFACT_PATH="$ARTIFACT_DIR/worker-bullmq-smoke.log" \
    REPORT_JSON_PATH="$ARTIFACT_DIR/worker-bullmq-smoke-report.json" \
    bash "$ROOT_DIR/scripts/ops/worker-bullmq-smoke.sh"
else
  skip_step "worker-bullmq-smoke" "set DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE/*_JSON inputs to enable worker smoke checks" "$ARTIFACT_DIR/worker-bullmq-smoke.log" "$ARTIFACT_DIR/worker-bullmq-smoke-report.json"
fi

if has_any_value "${CLOUDFLARE_ACCESS_JWKS_URL:-}" "${CLOUDFLARE_ACCESS_JWKS_URL_FILE:-}" "${CLOUDFLARE_ACCESS_JWKS_URL_JSON:-}" || [[ -n "${CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH:-}" && -n "${CLOUDFLARE_ACCESS_JWKS_URL_FILE:-}" ]]; then
  has_cloudflare_jwks=true
else
  has_cloudflare_jwks=false
fi

if has_any_value "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_FILE:-}" || [[ -n "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON_PATH:-}" && -n "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE:-}" ]]; then
  has_cloudflare_policy=true
else
  has_cloudflare_policy=false
fi

if has_any_value "${CLOUDFLARE_ACCESS_AUD:-}" "${CLOUDFLARE_ACCESS_AUD_FILE:-}" "${CLOUDFLARE_ACCESS_AUD_JSON:-}" || [[ -n "${CLOUDFLARE_ACCESS_AUD_JSON_PATH:-}" && -n "${CLOUDFLARE_ACCESS_AUD_FILE:-}" ]]; then
  has_cloudflare_aud=true
else
  has_cloudflare_aud=false
fi

if [[ "$has_cloudflare_jwks" == true && "$has_cloudflare_policy" == true && "$has_cloudflare_aud" == true ]]; then
  RELEASE_GATE_STEP_DETAIL="Cloudflare Access policy/JWKS evidence capture" \
  RELEASE_GATE_STEP_ARTIFACT_PATH="$ARTIFACT_DIR/cloudflare-access.log" \
  RELEASE_GATE_STEP_REPORT_PATH="$ARTIFACT_DIR/cloudflare-access-report.json" \
  run_step "cloudflare-access-evidence" env \
    ARTIFACT_DIR="$ARTIFACT_DIR/cloudflare-access" \
    ARTIFACT_PATH="$ARTIFACT_DIR/cloudflare-access.log" \
    REPORT_JSON_PATH="$ARTIFACT_DIR/cloudflare-access-report.json" \
    bash "$ROOT_DIR/scripts/ops/cloudflare-access-evidence.sh"
else
  skip_step "cloudflare-access-evidence" "set CLOUDFLARE_ACCESS_JWKS_URL/CLOUDFLARE_ACCESS_JWKS_URL_FILE/CLOUDFLARE_ACCESS_JWKS_URL_JSON + CLOUDFLARE_ACCESS_AUD/CLOUDFLARE_ACCESS_AUD_FILE/CLOUDFLARE_ACCESS_AUD_JSON + (CLOUDFLARE_ACCESS_POLICY_EXPORT_URL/CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE/CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON or CLOUDFLARE_ACCESS_POLICY_EXPORT_FILE) to collect Cloudflare Access evidence" "$ARTIFACT_DIR/cloudflare-access.log" "$ARTIFACT_DIR/cloudflare-access-report.json"
fi

write_report

echo "[release-gate] ALL PASSED"
