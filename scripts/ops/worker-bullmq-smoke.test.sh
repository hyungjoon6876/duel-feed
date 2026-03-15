#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/worker-bullmq-smoke.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

PASS_LOG="$TMP_DIR/pass.log"
PASS_JSON="$TMP_DIR/pass.json"
FAIL_JSON="$TMP_DIR/fail.json"
ENV_FILE="$TMP_DIR/worker.env"

cat > "$TMP_DIR/mock-runner.sh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${MOCK_RUNNER_FAIL:-0}" == "1" ]]; then
  echo "mock runner failure"
  exit 7
fi
echo "mock runner success"
EOF
chmod +x "$TMP_DIR/mock-runner.sh"

DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
ARTIFACT_PATH="$PASS_LOG" \
REPORT_JSON_PATH="$PASS_JSON" \
bash "$SCRIPT" >/dev/null

python3 - <<'PY' "$PASS_JSON" "$PASS_LOG"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['check'] == 'worker-bullmq-smoke'
assert report['status'] == 'pass'
assert report['exitCode'] == 0
assert report['artifactPath'] == sys.argv[2]
assert report['recordedAt'].endswith('Z')
PY

grep -q 'mock runner success' "$PASS_LOG"

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
  RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
  MOCK_RUNNER_FAIL=1 \
  REPORT_JSON_PATH="$FAIL_JSON" \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected mock runner failure to propagate" >&2
  exit 1
fi

python3 - <<'PY' "$FAIL_JSON"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'fail'
assert report['exitCode'] == 7
PY

cat > "$ENV_FILE" <<'EOF'
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6380/1'
EOF

ENV_FILE="$ENV_FILE" \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
ARTIFACT_PATH="$TMP_DIR/env-file.log" \
REPORT_JSON_PATH="$TMP_DIR/env-file.json" \
bash "$SCRIPT" >/dev/null

python3 - <<'PY' "$TMP_DIR/env-file.json"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

grep -q 'mock runner success' "$TMP_DIR/env-file.log"

printf '%s\n' 'redis://127.0.0.1:6381/2' > "$TMP_DIR/redis-url.secret"
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE="$TMP_DIR/redis-url.secret" \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
ARTIFACT_PATH="$TMP_DIR/file.log" \
REPORT_JSON_PATH="$TMP_DIR/file.json" \
bash "$SCRIPT" >/dev/null

python3 - <<'PY' "$TMP_DIR/file.json"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

grep -q 'mock runner success' "$TMP_DIR/file.log"

cat > "$TMP_DIR/redis-config.json" <<'EOF'
{"redis":{"integrationUrl":"redis://127.0.0.1:6382/3"}}
EOF
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE="$TMP_DIR/redis-config.json" \
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH='redis.integrationUrl' \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
ARTIFACT_PATH="$TMP_DIR/json-file.log" \
REPORT_JSON_PATH="$TMP_DIR/json-file.json" \
bash "$SCRIPT" >/dev/null

python3 - <<'PY' "$TMP_DIR/json-file.json"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

grep -q 'mock runner success' "$TMP_DIR/json-file.log"

INLINE_JSON='{"redis":{"integrationUrl":"redis://127.0.0.1:6383/4"}}'
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON="$INLINE_JSON" \
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH='redis.integrationUrl' \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
ARTIFACT_PATH="$TMP_DIR/json-inline.log" \
REPORT_JSON_PATH="$TMP_DIR/json-inline.json" \
bash "$SCRIPT" >/dev/null

python3 - <<'PY' "$TMP_DIR/json-inline.json"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

grep -q 'mock runner success' "$TMP_DIR/json-inline.log"

if ENV_FILE="$TMP_DIR/missing.env" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing env file to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://integration-placeholder' bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected placeholder redis url to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE="$TMP_DIR/missing-redis.secret" bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing redis url file to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_FILE="$TMP_DIR/redis-config.json" \
  DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH='redis.missing' \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing redis json path to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON="$INLINE_JSON" \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected inline redis json without path to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON='{"redis":{"integrationUrl":""}}' \
  DUEL_FEED_WORKER_REDIS_INTEGRATION_URL_JSON_PATH='redis.integrationUrl' \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected blank inline redis json value to fail" >&2
  exit 1
fi


REPORT_JSON_PATH_FROM_FILE="$TMP_DIR/report-from-file.json"
printf '%s
' "$REPORT_JSON_PATH_FROM_FILE" > "$TMP_DIR/report-json-path.txt"
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
REPORT_JSON_PATH_FILE="$TMP_DIR/report-json-path.txt" \
bash "$SCRIPT" >/dev/null
python3 - <<'PY' "$REPORT_JSON_PATH_FROM_FILE"
import json, sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

REPORT_JSON_PATH_FROM_JSON="$TMP_DIR/report-from-json.json"
DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
REPORT_JSON_PATH_JSON='{"ops":{"reports":{"worker":"'"$REPORT_JSON_PATH_FROM_JSON"'"}}}' \
REPORT_JSON_PATH_JSON_PATH='ops.reports.worker' \
bash "$SCRIPT" >/dev/null
python3 - <<'PY' "$REPORT_JSON_PATH_FROM_JSON"
import json, sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
assert report['status'] == 'pass'
assert report['exitCode'] == 0
PY

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
  RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
  REPORT_JSON_PATH_JSON='{"ops":{"reports":{"worker":"'$TMP_DIR/unused.json'"}}}' \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected REPORT_JSON_PATH_JSON without path to fail" >&2
  exit 1
fi

if DUEL_FEED_WORKER_REDIS_INTEGRATION_URL='redis://127.0.0.1:6379/0' \
  RUNNER_BIN="$TMP_DIR/mock-runner.sh" \
  REPORT_JSON_PATH_FILE="$TMP_DIR/redis-config.json" \
  REPORT_JSON_PATH_JSON_PATH='ops.reports.missing' \
  bash "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing REPORT_JSON_PATH json path to fail" >&2
  exit 1
fi

echo "worker-bullmq-smoke tests passed"
