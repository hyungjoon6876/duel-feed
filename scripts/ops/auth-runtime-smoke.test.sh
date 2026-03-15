#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/auth-runtime-smoke.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat >"$TMP_DIR/psql" <<'EOS'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${AUTH_RUNTIME_SMOKE_MODE:-pass}" == "pass" ]]; then
  printf '3|28|0\n'
else
  printf '3|28|2\nauth_sessions|refresh_token_hash\nusers|oauth_subject\n'
fi
EOS
chmod +x "$TMP_DIR/psql"

PASS_LOG="$TMP_DIR/pass.log"
PASS_JSON="$TMP_DIR/pass.json"
FAIL_JSON="$TMP_DIR/fail.json"
DRY_JSON="$TMP_DIR/dry.json"

PASS_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' ARTIFACT_PATH="$PASS_LOG" REPORT_JSON_PATH="$PASS_JSON" bash "$SCRIPT")"
printf '%s' "$PASS_OUTPUT" | grep -F '[OK] auth runtime smoke passed (3 tables, 28 required columns)'
python3 - <<'PY' "$PASS_JSON" "$PASS_LOG"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['check'] == 'auth-runtime-smoke'
assert report['status'] == 'pass'
assert report['exitCode'] == 0
assert report['artifactPath'] == sys.argv[2]
assert report['recordedAt'].endswith('Z')
assert report['missingColumns'] == 0
assert report['missing'] == []
PY
grep -F '3|28|0' "$PASS_LOG" >/dev/null

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' AUTH_RUNTIME_SMOKE_MODE=fail REPORT_JSON_PATH="$FAIL_JSON" bash "$SCRIPT" >"$TMP_DIR/fail.out" 2>"$TMP_DIR/fail.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F '[FAIL] auth runtime smoke detected missing columns:' "$TMP_DIR/fail.err" >/dev/null
grep -F 'auth_sessions|refresh_token_hash' "$TMP_DIR/fail.err" >/dev/null
grep -F 'users|oauth_subject' "$TMP_DIR/fail.err" >/dev/null
python3 - <<'PY' "$FAIL_JSON"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'fail'
assert report['exitCode'] == 1
assert report['missingColumns'] == 2
assert report['missing'][0] == {'table': 'auth_sessions', 'column': 'refresh_token_hash'}
assert report['missing'][1] == {'table': 'users', 'column': 'oauth_subject'}
PY

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://example' REPORT_JSON_PATH="$TMP_DIR/placeholder.json" bash "$SCRIPT" >"$TMP_DIR/placeholder.out" 2>"$TMP_DIR/placeholder.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F 'refusing placeholder DATABASE_URL: postgresql://example' "$TMP_DIR/placeholder.err" >/dev/null
python3 - <<'PY' "$TMP_DIR/placeholder.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'fail'
assert report['exitCode'] == 1
assert report['expectedTables'] == 0
assert report['expectedColumns'] == 0
PY

cat >"$TMP_DIR/live.env" <<'EOF'
DATABASE_URL=postgresql://env-file-host
EOF
ENV_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" ENV_FILE="$TMP_DIR/live.env" REPORT_JSON_PATH="$TMP_DIR/env-file.json" bash "$SCRIPT")"
printf '%s' "$ENV_FILE_OUTPUT" | grep -F '[OK] auth runtime smoke passed (3 tables, 28 required columns)'
python3 - <<'PY' "$TMP_DIR/env-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

printf 'postgresql://file-host\n' > "$TMP_DIR/database-url.secret"
DB_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.secret" REPORT_JSON_PATH="$TMP_DIR/db-file.json" bash "$SCRIPT")"
printf '%s' "$DB_FILE_OUTPUT" | grep -F '[OK] auth runtime smoke passed (3 tables, 28 required columns)'
python3 - <<'PY' "$TMP_DIR/db-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

cat >"$TMP_DIR/database-url.json" <<'EOF'
{"secrets":{"db":{"url":"postgresql://json-file-host"}}}
EOF
DB_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.url' REPORT_JSON_PATH="$TMP_DIR/db-json-file.json" bash "$SCRIPT")"
printf '%s' "$DB_JSON_OUTPUT" | grep -F '[OK] auth runtime smoke passed (3 tables, 28 required columns)'
python3 - <<'PY' "$TMP_DIR/db-json-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

DB_JSON_ENV_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-env-host"}}}' DATABASE_URL_JSON_PATH='secrets.db.url' REPORT_JSON_PATH="$TMP_DIR/db-json-env.json" bash "$SCRIPT")"
printf '%s' "$DB_JSON_ENV_OUTPUT" | grep -F '[OK] auth runtime smoke passed (3 tables, 28 required columns)'
python3 - <<'PY' "$TMP_DIR/db-json-env.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-env-host"}}}' REPORT_JSON_PATH="$TMP_DIR/db-json-env-missing-path.json" bash "$SCRIPT" >"$TMP_DIR/db-json-env-missing-path.out" 2>"$TMP_DIR/db-json-env-missing-path.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F 'DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set' "$TMP_DIR/db-json-env-missing-path.err" >/dev/null

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.missing' REPORT_JSON_PATH="$TMP_DIR/db-json-missing.json" bash "$SCRIPT" >"$TMP_DIR/db-json-missing.out" 2>"$TMP_DIR/db-json-missing.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F 'DATABASE_URL_JSON_PATH not found or not a non-empty string: secrets.db.missing' "$TMP_DIR/db-json-missing.err" >/dev/null
python3 - <<'PY' "$TMP_DIR/db-json-missing.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'fail'
assert report['exitCode'] == 1
assert report['expectedTables'] == 0
assert report['expectedColumns'] == 0
PY

DRY_OUTPUT="$(REPORT_JSON_PATH="$DRY_JSON" bash "$SCRIPT" --dry-run)"
printf '%s' "$DRY_OUTPUT" | grep -F '[DRY-RUN] would verify auth runtime tables and required columns'
python3 - <<'PY' "$DRY_JSON"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
assert report['expectedTables'] == 3
assert report['expectedColumns'] == 28
PY


REPORT_JSON_FROM_FILE="$TMP_DIR/report-from-file.json"
printf '%s
' "$REPORT_JSON_FROM_FILE" > "$TMP_DIR/report-json-path.txt"
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' REPORT_JSON_PATH_FILE="$TMP_DIR/report-json-path.txt" bash "$SCRIPT" >/dev/null
python3 - <<'PY' "$REPORT_JSON_FROM_FILE"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

REPORT_JSON_FROM_JSON="$TMP_DIR/report-from-json.json"
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' REPORT_JSON_PATH_JSON='{"ops":{"reports":{"auth":"'"$REPORT_JSON_FROM_JSON"'"}}}' REPORT_JSON_PATH_JSON_PATH='ops.reports.auth' bash "$SCRIPT" >/dev/null
python3 - <<'PY' "$REPORT_JSON_FROM_JSON"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' REPORT_JSON_PATH_JSON='{"ops":{"reports":{"auth":"'$REPORT_JSON_FROM_JSON'"}}}' bash "$SCRIPT" >"$TMP_DIR/report-json-missing-path.out" 2>"$TMP_DIR/report-json-missing-path.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F 'REPORT_JSON_PATH_JSON_PATH is required when REPORT_JSON_PATH_JSON is set' "$TMP_DIR/report-json-missing-path.err" >/dev/null

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' REPORT_JSON_PATH_FILE="$TMP_DIR/database-url.json" REPORT_JSON_PATH_JSON_PATH='ops.reports.missing' bash "$SCRIPT" >"$TMP_DIR/report-json-file-missing.out" 2>"$TMP_DIR/report-json-file-missing.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F 'REPORT_JSON_PATH_JSON_PATH not found or not a non-empty string: ops.reports.missing' "$TMP_DIR/report-json-file-missing.err" >/dev/null

echo 'auth-runtime-smoke tests passed'
