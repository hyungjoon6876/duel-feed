#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-.}"
OUT="${2:-artifacts/log-redaction-report.json}"

mkdir -p "$(dirname "$OUT")"

if ! command -v rg >/dev/null 2>&1; then
  echo "ripgrep (rg) is required" >&2
  exit 1
fi

patterns=(
  "Authorization:[[:space:]]*Bearer[[:space:]]+[A-Za-z0-9._-]+"
  "eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
  "[?&](code|oauth_verifier|refresh_token)=[^&[:space:]]+"
  "[A-Za-z0-9._%+-]{2,}@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"
)

violations=0
checked_lines=0
report_items="[]"

for p in "${patterns[@]}"; do
  matches=$(rg -n --no-heading --pcre2 -g '*.log' -g '*.txt' -g '*.jsonl' -g '*.ndjson' "$p" "$TARGET" || true)
  sample=$(printf "%s\n" "$matches" | head -n 5 | jq -R -s 'split("\n") | map(select(length>0))')
  count=$(jq 'length' <<<"$sample")
  violations=$((violations + count))
  checked_lines=$((checked_lines + 1))
  report_items=$(jq -c --arg pattern "$p" --argjson count "$count" --argjson sample "$sample" '. + [{pattern:$pattern,count:$count,sample:$sample}]' <<<"$report_items")
done

jq -n \
  --arg target "$TARGET" \
  --arg generatedAt "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  --argjson checkedLines "$checked_lines" \
  --argjson violations "$violations" \
  --argjson topPatterns "$report_items" \
  '{target:$target,generatedAt:$generatedAt,checked_lines:$checkedLines,violations:$violations,top_patterns:$topPatterns}' > "$OUT"

if [[ "$violations" -gt 0 ]]; then
  echo "[FAIL] redaction violations detected: $violations"
  echo "report: $OUT"
  exit 1
fi

echo "[OK] no redaction violations"
echo "report: $OUT"
