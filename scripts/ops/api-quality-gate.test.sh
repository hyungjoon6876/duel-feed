#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/api-quality-gate.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

mkdir -p "$TMP_DIR/bin" "$TMP_DIR/apps/worker/src"
LOG_PATH="$TMP_DIR/commands.log"
export LOG_PATH

cat > "$TMP_DIR/bin/pnpm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'pnpm %s\n' "$*" >> "$LOG_PATH"
if [[ "$*" == *"typecheck"* && "${PNPM_FAIL_TYPECHECK:-0}" == "1" ]]; then
  exit 1
fi
if [[ "$*" == *"test"* && "${PNPM_FAIL_TEST:-0}" == "1" ]]; then
  exit 1
fi
exit 0
EOF
chmod +x "$TMP_DIR/bin/pnpm"

cat > "$TMP_DIR/bin/rg" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'rg %s\n' "$*" >> "$LOG_PATH"
if [[ "${RG_MATCH_STUB:-0}" == "1" ]]; then
  echo '1:MockAiProvider'
  exit 0
fi
exit 1
EOF
chmod +x "$TMP_DIR/bin/rg"

touch "$TMP_DIR/apps/worker/src/main.ts"

run_gate() {
  PATH="$TMP_DIR/bin:$PATH" ROOT_DIR="$TMP_DIR" /bin/bash "$SCRIPT"
}

PASS_OUTPUT="$(run_gate)"
printf '%s' "$PASS_OUTPUT" | grep -F '[api-quality-gate] PASS' >/dev/null

grep -F 'pnpm --filter @duel-feed/api typecheck' "$LOG_PATH" >/dev/null
grep -F 'pnpm --filter @duel-feed/api test' "$LOG_PATH" >/dev/null
grep -F 'rg -n stub:|MockAiProvider apps/worker/src/main.ts' "$LOG_PATH" >/dev/null

if PATH="$TMP_DIR/bin:$PATH" ROOT_DIR="$TMP_DIR" RG_MATCH_STUB=1 /bin/bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'expected stub scan failure' >&2
  exit 1
fi

if PATH="$TMP_DIR/bin:$PATH" ROOT_DIR="$TMP_DIR" PNPM_FAIL_TEST=1 /bin/bash "$SCRIPT" >/dev/null 2>&1; then
  echo 'expected test failure' >&2
  exit 1
fi

echo 'api-quality-gate tests passed'
