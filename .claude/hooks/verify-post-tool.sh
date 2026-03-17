#!/bin/bash
# harness-verify: Tier 1 린트/포맷 검증
# 자동 생성됨 — /harness verify 재실행으로 재생성 가능

set -euo pipefail
FILE="${CLAUDE_FILE:-}"

# 확장자 필터
case "$FILE" in
  *.js|*.jsx|*.ts|*.tsx|*.mjs|*.cjs) ;;
  *) exit 0 ;;
esac

# node_modules, dist, .next 제외
case "$FILE" in
  */node_modules/*|*/dist/*|*/.next/*|*/.claude/*) exit 0 ;;
esac

EXIT_CODE=0

# Tier 1a: ESLint (자동수정)
npx eslint --fix "$FILE" 2>&1 | tail -20 || EXIT_CODE=$?

# Tier 1b: Prettier (자동수정)
npx prettier --write "$FILE" 2>&1 | tail -20 || EXIT_CODE=$?

if [ $EXIT_CODE -ne 0 ]; then
  echo "[harness-verify] Tier 1 린트/포맷 실패: $FILE"
fi

exit $EXIT_CODE
