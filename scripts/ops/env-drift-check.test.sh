#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/env-drift-check.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

cat > "$TMP_DIR/runtime.env" <<'EOF'
APP_TIMEZONE=Asia/Seoul
QUEUE_MATCH_EVAL=match-evaluation
EOF

cat > "$TMP_DIR/dev.env" <<'EOF'
NODE_ENV=development
DATABASE_URL=postgresql://dev
REDIS_URL=redis://dev
GOOGLE_CLIENT_ID=dev-client
GOOGLE_CALLBACK_URL=https://dev/callback
QUEUE_PREFIX=duel
QUEUE_ENV_SUFFIX=dev
QUEUE_CONCURRENCY=5
QUEUE_JOB_TIMEOUT_MS=45000
QUEUE_MATCH_EVAL_ATTEMPTS=5
QUEUE_TRIAGE_ATTEMPTS=6
QUEUE_TRIAGE_CONCURRENCY=4
NOTIFICATION_MAX_ATTEMPTS=8
NOTIFICATION_QUEUE_CONCURRENCY=10
NOTIFICATION_MAX_ATTEMPTS_IN_APP=4
NOTIFICATION_MAX_ATTEMPTS_EMAIL=6
NOTIFICATION_MAX_ATTEMPTS_WEBHOOK=3
AI_PROVIDER=openai
JWT_ACCESS_SECRET=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
JWT_REFRESH_SECRET=yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy
CURSOR_SIGNING_SECRET=zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz
AI_API_KEY=dev-key
APP_TIMEZONE=Asia/Seoul
QUEUE_MATCH_EVAL=match-evaluation
EOF

cat > "$TMP_DIR/prod.env" <<'EOF'
NODE_ENV=production
DATABASE_URL=postgresql://prod
REDIS_URL=redis://prod
GOOGLE_CLIENT_ID=prod-client
GOOGLE_CALLBACK_URL=https://prod/callback
QUEUE_PREFIX=duel
QUEUE_ENV_SUFFIX=prod
QUEUE_CONCURRENCY=5
QUEUE_JOB_TIMEOUT_MS=45000
QUEUE_MATCH_EVAL_ATTEMPTS=5
QUEUE_TRIAGE_ATTEMPTS=6
QUEUE_TRIAGE_CONCURRENCY=4
NOTIFICATION_MAX_ATTEMPTS=8
NOTIFICATION_QUEUE_CONCURRENCY=10
NOTIFICATION_MAX_ATTEMPTS_IN_APP=4
NOTIFICATION_MAX_ATTEMPTS_EMAIL=6
NOTIFICATION_MAX_ATTEMPTS_WEBHOOK=3
AI_PROVIDER=openai
JWT_ACCESS_SECRET_FILE=/run/secrets/access
JWT_REFRESH_SECRET_FILE=/run/secrets/refresh
CURSOR_SIGNING_SECRET_FILE=/run/secrets/cursor
AI_API_KEY_FILE=/run/secrets/ai
INTERNAL_JWT_SECRET_FILE=/run/secrets/internal
GOOGLE_CLIENT_SECRET_FILE=/run/secrets/google
CF_TUNNEL_TOKEN_FILE=/run/secrets/cf
APP_BASE_URL=https://duel.example.com
API_BASE_URL=https://duel-api.example.com
APP_TIMEZONE=Asia/Seoul
QUEUE_MATCH_EVAL=match-evaluation
EOF

"$SCRIPT" "$TMP_DIR/dev.env" "$TMP_DIR/prod.env" "$TMP_DIR/runtime.env" >/dev/null

# runtime template containing profile/secret key should fail
cat > "$TMP_DIR/runtime-bad.env" <<'EOF'
NODE_ENV=production
EOF
if "$SCRIPT" "$TMP_DIR/dev.env" "$TMP_DIR/prod.env" "$TMP_DIR/runtime-bad.env" >/dev/null 2>&1; then
  echo "expected runtime drift failure" >&2
  exit 1
fi

# optional per-channel retry keys must stay in sync across dev/prod templates
python3 - <<'PY' "$TMP_DIR/prod.env"
from pathlib import Path
path = Path(__import__('sys').argv[1])
lines = path.read_text().splitlines()
path.write_text('\n'.join(line for line in lines if line != 'NOTIFICATION_MAX_ATTEMPTS_WEBHOOK=3') + '\n')
PY
if "$SCRIPT" "$TMP_DIR/dev.env" "$TMP_DIR/prod.env" "$TMP_DIR/runtime.env" >/dev/null 2>&1; then
  echo "expected optional key sync failure" >&2
  exit 1
fi

# duplicate keys should fail
printf '\nNODE_ENV=dup\n' >> "$TMP_DIR/dev.env"
if "$SCRIPT" "$TMP_DIR/dev.env" "$TMP_DIR/prod.env" "$TMP_DIR/runtime.env" >/dev/null 2>&1; then
  echo "expected duplicate key failure" >&2
  exit 1
fi

echo "env-drift-check tests passed"
