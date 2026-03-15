#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/release-gate.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$TMP_DIR/bin" "$TMP_DIR/artifacts"
LOG_PATH="$TMP_DIR/steps.log"

cat > "$TMP_DIR/bin/bash" <<EOF
#!/bin/bash
set -euo pipefail
printf '%s\n' "\$*" >> "$LOG_PATH"
exit 0
EOF
chmod +x "$TMP_DIR/bin/bash"

run_gate() {
  PATH="$TMP_DIR/bin:$PATH" ARTIFACT_DIR="$TMP_DIR/artifacts" /bin/bash "$SCRIPT"
}

OUTPUT_BASE="$(run_gate)"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  recovery-verify"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  auth-runtime-smoke"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  persistence-smoke"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  backup-restore-verify"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  worker-bullmq-smoke"
printf '%s' "$OUTPUT_BASE" | grep -F "SKIP  cloudflare-access-evidence"

python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["check"] == "release-gate"
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["env-validate-dev"]["status"] == "pass"
assert steps["env-validate-dev"]["artifactPath"] is None
assert steps["env-validate-dev"]["reportPath"] is None
assert steps["recovery-verify"]["status"] == "skip"
assert "API_BASE_URL or API_BASE_URL_FILE or API_BASE_URL_JSON" in steps["recovery-verify"]["detail"]
assert "APP_BASE_URL or APP_BASE_URL_FILE or APP_BASE_URL_JSON" in steps["recovery-verify"]["detail"]
assert steps["recovery-verify"]["artifactPath"].endswith("/recovery-verify.log")
assert steps["recovery-verify"]["reportPath"].endswith("/recovery-verify-report.json")
assert steps["auth-runtime-smoke"]["status"] == "skip"
assert "DATABASE_URL or DATABASE_URL_FILE" in steps["auth-runtime-smoke"]["detail"]
assert steps["auth-runtime-smoke"]["artifactPath"].endswith("/auth-runtime-smoke.log")
assert steps["auth-runtime-smoke"]["reportPath"].endswith("/auth-runtime-smoke-report.json")
assert steps["persistence-smoke"]["status"] == "skip"
assert "DATABASE_URL or DATABASE_URL_FILE" in steps["persistence-smoke"]["detail"]
assert steps["persistence-smoke"]["artifactPath"].endswith("/persistence-smoke.log")
assert steps["persistence-smoke"]["reportPath"].endswith("/persistence-smoke-report.json")
assert steps["backup-restore-verify"]["status"] == "skip"
assert "DATABASE_URL or DATABASE_URL_FILE" in steps["backup-restore-verify"]["detail"]
assert "BACKUP_RESTORE_DUMP_PATH" in steps["backup-restore-verify"]["detail"]
assert steps["backup-restore-verify"]["artifactPath"].endswith("/backup-restore-report.md")
assert steps["backup-restore-verify"]["reportPath"] is None
assert steps["worker-bullmq-smoke"]["status"] == "skip"
assert "matching *_FILE/*_JSON inputs" in steps["worker-bullmq-smoke"]["detail"]
assert steps["worker-bullmq-smoke"]["artifactPath"].endswith("/worker-bullmq-smoke.log")
assert steps["worker-bullmq-smoke"]["reportPath"].endswith("/worker-bullmq-smoke-report.json")
assert steps["cloudflare-access-evidence"]["status"] == "skip"
assert steps["cloudflare-access-evidence"]["artifactPath"].endswith("/cloudflare-access.log")
assert steps["cloudflare-access-evidence"]["reportPath"].endswith("/cloudflare-access-report.json")
PY

grep -F 'scripts/ops/env-validate.sh --profile dev' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/env-validate.sh --profile prod' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/env-drift-check.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/legal-docs-gate.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/api-quality-gate.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/fr-status-gate.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/security/log-redaction-check.sh' "$LOG_PATH" >/dev/null

: > "$LOG_PATH"
OUTPUT_OPTIONAL="$(API_BASE_URL='https://api.example.com' APP_BASE_URL='https://app.example.com' DATABASE_URL='postgresql://example' BACKUP_RESTORE_DUMP_PATH='/tmp/duel.dump' BACKUP_RESTORE_CHECKSUM_PATH='/tmp/duel.dump.sha256' DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' CLOUDFLARE_ACCESS_AUD='cf-aud-admin' run_gate)"
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  recovery-verify'
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  auth-runtime-smoke'
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  persistence-smoke'
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  backup-restore-verify'
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  worker-bullmq-smoke'
printf '%s' "$OUTPUT_OPTIONAL" | grep -F '[release-gate] PASS  cloudflare-access-evidence'

grep -F 'scripts/ops/recovery-verify.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/auth-runtime-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/persistence-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/restore-verify.sh --dump /tmp/duel.dump --checksum /tmp/duel.dump.sha256' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/worker-bullmq-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/cloudflare-access-evidence.sh' "$LOG_PATH" >/dev/null

python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["recovery-verify"]["status"] == "pass"
assert steps["recovery-verify"]["detail"] == "live recovery verification via API_BASE_URL/API_BASE_URL_FILE/API_BASE_URL_JSON + APP_BASE_URL/APP_BASE_URL_FILE/APP_BASE_URL_JSON"
assert steps["recovery-verify"]["artifactPath"].endswith("/recovery-verify.log")
assert steps["recovery-verify"]["reportPath"].endswith("/recovery-verify-report.json")
assert steps["auth-runtime-smoke"]["status"] == "pass"
assert steps["auth-runtime-smoke"]["detail"] == "live auth runtime schema smoke via DATABASE_URL or DATABASE_URL_FILE"
assert steps["auth-runtime-smoke"]["artifactPath"].endswith("/auth-runtime-smoke.log")
assert steps["auth-runtime-smoke"]["reportPath"].endswith("/auth-runtime-smoke-report.json")
assert steps["persistence-smoke"]["status"] == "pass"
assert steps["persistence-smoke"]["detail"] == "live PostgreSQL schema smoke via DATABASE_URL or DATABASE_URL_FILE"
assert steps["persistence-smoke"]["artifactPath"].endswith("/persistence-smoke.log")
assert steps["persistence-smoke"]["reportPath"].endswith("/persistence-smoke-report.json")
assert steps["backup-restore-verify"]["status"] == "pass"
assert steps["backup-restore-verify"]["detail"] == "backup restore verification against DATABASE_URL or DATABASE_URL_FILE"
assert steps["backup-restore-verify"]["artifactPath"].endswith("/backup-restore-report.md")
assert steps["backup-restore-verify"]["reportPath"] is None
assert steps["worker-bullmq-smoke"]["status"] == "pass"
assert steps["worker-bullmq-smoke"]["detail"] == "live BullMQ smoke via DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE/*_JSON inputs"
assert steps["worker-bullmq-smoke"]["artifactPath"].endswith("/worker-bullmq-smoke.log")
assert steps["worker-bullmq-smoke"]["reportPath"].endswith("/worker-bullmq-smoke-report.json")
assert steps["cloudflare-access-evidence"]["status"] == "pass"
assert steps["cloudflare-access-evidence"]["detail"] == "Cloudflare Access policy/JWKS evidence capture"
assert steps["cloudflare-access-evidence"]["artifactPath"].endswith("/cloudflare-access.log")
assert steps["cloudflare-access-evidence"]["reportPath"].endswith("/cloudflare-access-report.json")
PY

: > "$LOG_PATH"
printf 'cf-aud-admin\n' > "$TMP_DIR/cloudflare-aud.secret"
cat > "$TMP_DIR/release.env" <<'EOF'
API_BASE_URL=https://api.env.example.com
APP_BASE_URL=https://app.env.example.com
DATABASE_URL=postgresql://env-file-db
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL=redis://127.0.0.1:6379/9
CLOUDFLARE_ACCESS_JWKS_URL=https://team.cloudflareaccess.com/cdn-cgi/access/certs
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL=https://team.cloudflareaccess.com/policy/export
EOF
OUTPUT_ENV_FILE="$(ENV_FILE="$TMP_DIR/release.env" CLOUDFLARE_ACCESS_AUD_FILE="$TMP_DIR/cloudflare-aud.secret" run_gate)"
printf '%s' "$OUTPUT_ENV_FILE" | grep -F '[release-gate] PASS  recovery-verify'
printf '%s' "$OUTPUT_ENV_FILE" | grep -F '[release-gate] PASS  auth-runtime-smoke'
printf '%s' "$OUTPUT_ENV_FILE" | grep -F '[release-gate] PASS  persistence-smoke'
printf '%s' "$OUTPUT_ENV_FILE" | grep -F '[release-gate] PASS  worker-bullmq-smoke'
printf '%s' "$OUTPUT_ENV_FILE" | grep -F '[release-gate] PASS  cloudflare-access-evidence'

grep -F 'scripts/ops/recovery-verify.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/auth-runtime-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/persistence-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/worker-bullmq-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/cloudflare-access-evidence.sh' "$LOG_PATH" >/dev/null

python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["recovery-verify"]["status"] == "pass"
assert steps["auth-runtime-smoke"]["status"] == "pass"
assert steps["persistence-smoke"]["status"] == "pass"
assert steps["worker-bullmq-smoke"]["status"] == "pass"
assert steps["cloudflare-access-evidence"]["status"] == "pass"
PY

: > "$LOG_PATH"
printf 'postgresql://secret-db\n' > "$TMP_DIR/database-url.secret"
OUTPUT_DB_FILE="$(API_BASE_URL='https://api.example.com' APP_BASE_URL='https://app.example.com' DATABASE_URL_FILE="$TMP_DIR/database-url.secret" BACKUP_RESTORE_DUMP_PATH='/tmp/duel.dump' run_gate)"
printf '%s' "$OUTPUT_DB_FILE" | grep -F '[release-gate] PASS  auth-runtime-smoke'
printf '%s' "$OUTPUT_DB_FILE" | grep -F '[release-gate] PASS  persistence-smoke'
printf '%s' "$OUTPUT_DB_FILE" | grep -F '[release-gate] PASS  backup-restore-verify'
grep -F 'scripts/ops/auth-runtime-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/persistence-smoke.sh' "$LOG_PATH" >/dev/null
grep -F 'scripts/ops/restore-verify.sh --dump /tmp/duel.dump' "$LOG_PATH" >/dev/null

: > "$LOG_PATH"
printf '%s\n' 'https://alt-api.example.com' > "$TMP_DIR/api-base-url.secret"
printf '%s\n' 'https://app.example.com' > "$TMP_DIR/app-base-url.secret"
OUTPUT_RECOVERY_FILES="$(API_BASE_URL_FILE="$TMP_DIR/api-base-url.secret" APP_BASE_URL_FILE="$TMP_DIR/app-base-url.secret" run_gate)"
printf '%s' "$OUTPUT_RECOVERY_FILES" | grep -F '[release-gate] PASS  recovery-verify'
grep -F 'scripts/ops/recovery-verify.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["recovery-verify"]["status"] == "pass"
assert steps["recovery-verify"]["detail"] == "live recovery verification via API_BASE_URL/API_BASE_URL_FILE/API_BASE_URL_JSON + APP_BASE_URL/APP_BASE_URL_FILE/APP_BASE_URL_JSON"
PY

: > "$LOG_PATH"
printf '%s\n' 'redis://127.0.0.1:6379/5' > "$TMP_DIR/worker-redis.secret"
OUTPUT_WORKER_FILE="$(DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE="$TMP_DIR/worker-redis.secret" run_gate)"
printf '%s' "$OUTPUT_WORKER_FILE" | grep -F '[release-gate] PASS  worker-bullmq-smoke'
grep -F 'scripts/ops/worker-bullmq-smoke.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["worker-bullmq-smoke"]["status"] == "pass"
assert steps["worker-bullmq-smoke"]["detail"] == "live BullMQ smoke via DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE/*_JSON inputs"
PY

: > "$LOG_PATH"
OUTPUT_WORKER_JSON="$(DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON='{"worker":{"redis":"redis://127.0.0.1:6379/6"}}' DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH='worker.redis' run_gate)"
printf '%s' "$OUTPUT_WORKER_JSON" | grep -F '[release-gate] PASS  worker-bullmq-smoke'
grep -F 'scripts/ops/worker-bullmq-smoke.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["worker-bullmq-smoke"]["status"] == "pass"
assert steps["worker-bullmq-smoke"]["detail"] == "live BullMQ smoke via DUEL_FEED_WORKER_REDIS_INTEGRATION_URL/REDIS_URL or matching *_FILE/*_JSON inputs"
PY

: > "$LOG_PATH"
printf '%s
' 'https://team.cloudflareaccess.com/cdn-cgi/access/certs' > "$TMP_DIR/cloudflare-jwks-url.secret"
printf '%s
' 'https://team.cloudflareaccess.com/policy/export' > "$TMP_DIR/cloudflare-policy-url.secret"
printf '%s
' 'cf-aud-admin' > "$TMP_DIR/cloudflare-aud.secret"
OUTPUT_CLOUDFLARE_FILES="$(CLOUDFLARE_ACCESS_JWKS_URL_FILE="$TMP_DIR/cloudflare-jwks-url.secret" CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE="$TMP_DIR/cloudflare-policy-url.secret" CLOUDFLARE_ACCESS_AUD_FILE="$TMP_DIR/cloudflare-aud.secret" run_gate)"
printf '%s' "$OUTPUT_CLOUDFLARE_FILES" | grep -F '[release-gate] PASS  cloudflare-access-evidence'
grep -F 'scripts/ops/cloudflare-access-evidence.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
steps = {step["name"]: step for step in report["steps"]}
assert steps["cloudflare-access-evidence"]["status"] == "pass"
assert steps["cloudflare-access-evidence"]["detail"] == "Cloudflare Access policy/JWKS evidence capture"
PY

: > "$LOG_PATH"
OUTPUT_RECOVERY_JSON="$(API_BASE_URL_JSON='{"api":{"baseUrl":"https://json-api.example.com"}}' API_BASE_URL_JSON_PATH='api.baseUrl' APP_BASE_URL_JSON='{"app":{"baseUrl":"https://json-app.example.com"}}' APP_BASE_URL_JSON_PATH='app.baseUrl' run_gate)"
printf '%s' "$OUTPUT_RECOVERY_JSON" | grep -F '[release-gate] PASS  recovery-verify'
grep -F 'scripts/ops/recovery-verify.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
steps = {step["name"]: step for step in report["steps"]}
assert steps["recovery-verify"]["status"] == "pass"
assert steps["recovery-verify"]["detail"] == "live recovery verification via API_BASE_URL/API_BASE_URL_FILE/API_BASE_URL_JSON + APP_BASE_URL/APP_BASE_URL_FILE/APP_BASE_URL_JSON"
PY

: > "$LOG_PATH"
OUTPUT_CLOUDFLARE_JSON="$(CLOUDFLARE_ACCESS_JWKS_URL_JSON='{"access":{"jwks":"https://team.cloudflareaccess.com/cdn-cgi/access/certs"}}' CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH='access.jwks' CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON='{"access":{"policy":"https://team.cloudflareaccess.com/policy/export"}}' CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON_PATH='access.policy' CLOUDFLARE_ACCESS_AUD_JSON='{"access":{"aud":"cf-aud-admin"}}' CLOUDFLARE_ACCESS_AUD_JSON_PATH='access.aud' run_gate)"
printf '%s' "$OUTPUT_CLOUDFLARE_JSON" | grep -F '[release-gate] PASS  cloudflare-access-evidence'
grep -F 'scripts/ops/cloudflare-access-evidence.sh' "$LOG_PATH" >/dev/null
python3 - <<'PY' "$TMP_DIR/artifacts/release-gate-report.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
steps = {step["name"]: step for step in report["steps"]}
assert steps["cloudflare-access-evidence"]["status"] == "pass"
assert steps["cloudflare-access-evidence"]["detail"] == "Cloudflare Access policy/JWKS evidence capture"
PY

echo 'release-gate tests passed'
