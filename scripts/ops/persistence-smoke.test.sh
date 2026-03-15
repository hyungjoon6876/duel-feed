#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/persistence-smoke.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat >"$TMP_DIR/psql" <<'EOS'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${PERSISTENCE_SMOKE_MODE:-pass}" == "pass" ]]; then
  printf '4|32|0\n'
else
  printf '4|32|2\nreport_reviews|audit_id\noauth_states|redirect_uri\n'
fi
EOS
chmod +x "$TMP_DIR/psql"

PASS_LOG="$TMP_DIR/pass.log"
PASS_JSON="$TMP_DIR/pass.json"
FAIL_JSON="$TMP_DIR/fail.json"
DRY_JSON="$TMP_DIR/dry.json"

PASS_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' ARTIFACT_PATH="$PASS_LOG" REPORT_JSON_PATH="$PASS_JSON" bash "$SCRIPT")"
printf '%s' "$PASS_OUTPUT" | grep -F '[OK] persistence smoke passed (4 tables, 32 required columns)'
python3 - <<'PY' "$PASS_JSON" "$PASS_LOG"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['check'] == 'persistence-smoke'
assert report['status'] == 'pass'
assert report['exitCode'] == 0
assert report['artifactPath'] == sys.argv[2]
assert report['recordedAt'].endswith('Z')
assert report['missingColumns'] == 0
assert report['missing'] == []
PY
grep -F '4|32|0' "$PASS_LOG" >/dev/null

set +e
PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://smoke-host' PERSISTENCE_SMOKE_MODE=fail REPORT_JSON_PATH="$FAIL_JSON" bash "$SCRIPT" >"$TMP_DIR/fail.out" 2>"$TMP_DIR/fail.err"
STATUS=$?
set -e
[[ "$STATUS" -eq 1 ]]
grep -F '[FAIL] persistence smoke detected missing columns:' "$TMP_DIR/fail.err" >/dev/null
grep -F 'report_reviews|audit_id' "$TMP_DIR/fail.err" >/dev/null
grep -F 'oauth_states|redirect_uri' "$TMP_DIR/fail.err" >/dev/null
python3 - <<'PY' "$FAIL_JSON"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'fail'
assert report['exitCode'] == 1
assert report['missingColumns'] == 2
assert report['missing'][0] == {'table': 'report_reviews', 'column': 'audit_id'}
assert report['missing'][1] == {'table': 'oauth_states', 'column': 'redirect_uri'}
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
printf '%s' "$ENV_FILE_OUTPUT" | grep -F '[OK] persistence smoke passed (4 tables, 32 required columns)'
python3 - <<'PY' "$TMP_DIR/env-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

printf 'postgresql://file-host\n' > "$TMP_DIR/database-url.secret"
DB_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.secret" REPORT_JSON_PATH="$TMP_DIR/db-file.json" bash "$SCRIPT")"
printf '%s' "$DB_FILE_OUTPUT" | grep -F '[OK] persistence smoke passed (4 tables, 32 required columns)'
python3 - <<'PY' "$TMP_DIR/db-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

cat >"$TMP_DIR/database-url.json" <<'EOF'
{"secrets":{"db":{"url":"postgresql://json-host"}}}
EOF
DB_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.url' REPORT_JSON_PATH="$TMP_DIR/db-json-file.json" bash "$SCRIPT")"
printf '%s' "$DB_JSON_OUTPUT" | grep -F '[OK] persistence smoke passed (4 tables, 32 required columns)'
python3 - <<'PY' "$TMP_DIR/db-json-file.json"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

DB_JSON_ENV_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-env-host"}}}' DATABASE_URL_JSON_PATH='secrets.db.url' REPORT_JSON_PATH="$TMP_DIR/db-json-env.json" bash "$SCRIPT")"
printf '%s' "$DB_JSON_ENV_OUTPUT" | grep -F '[OK] persistence smoke passed (4 tables, 32 required columns)'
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
printf '%s' "$DRY_OUTPUT" | grep -F '[DRY-RUN] would verify oauth/report persistence tables and required columns'
python3 - <<'PY' "$DRY_JSON"
import json, sys
with open(sys.argv[1], 'r', encoding='utf-8') as f:
    report = json.load(f)
assert report['status'] == 'pass'
assert report['exitCode'] == 0
assert report['expectedTables'] == 4
assert report['expectedColumns'] == 32
PY

echo 'persistence-smoke tests passed'
