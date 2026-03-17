#!/bin/bash
# harness-verify: Tier 2+3 Pre-Commit 검증
# 자동 생성됨 — /harness verify 재실행으로 재생성 가능

set -uo pipefail

# stdin에서 JSON 읽기
INPUT=$(cat)
COMMAND=$(echo "$INPUT" | jq -r '.tool_input.command // ""')

# git commit이 아니면 통과
case "$COMMAND" in
  git\ commit*|git\ -C\ *commit*) ;;
  *) exit 0 ;;
esac

REPO_ROOT="$(git rev-parse --show-toplevel 2>/dev/null || echo ".")"
EXIT_CODE=0

# === Tier 2: 타입체크 (api + worker + types + config) ===
echo "[harness-verify] Tier 2: typecheck (api, worker, types, config)"
cd "$REPO_ROOT" && pnpm turbo typecheck --filter=@duel-feed/api --filter=@duel-feed/worker --filter=@duel-feed/types --filter=@duel-feed/config 2>&1 | tail -20 || EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Tier 2 타입체크 실패. pnpm typecheck 에러를 수정하세요."}}'
  exit 0
fi

# === Tier 3: 테스트 ===
echo "[harness-verify] Tier 3: 단위 테스트"

# 통합 테스트(*.integration.test.ts)는 DB/Redis 필요하므로 제외
cd "$REPO_ROOT/apps/api" && node --import tsx --test $(ls src/**/*.test.ts | grep -v integration) 2>&1 | tail -20 || EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Tier 3 API 테스트 실패. 테스트를 수정하세요."}}'
  exit 0
fi

cd "$REPO_ROOT/apps/worker" && node --import tsx --test 'src/**/*.test.ts' 2>&1 | tail -20 || EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Tier 3 Worker 테스트 실패. 테스트를 수정하세요."}}'
  exit 0
fi

echo "[harness-verify] 모든 검증 통과"
exit 0
