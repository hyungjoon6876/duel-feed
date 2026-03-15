#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

required_docs=(
  "docs/legal/terms-of-service.md"
  "docs/legal/privacy-policy.md"
  "docs/legal/community-guidelines.md"
  "docs/legal/dmca-policy.md"
)

fail() {
  echo "[legal-docs-gate] FAIL: $1" >&2
  exit 1
}

extract_last_reviewed_at() {
  local file="$1"
  awk '/^lastReviewedAt:/{print $2; exit}' "$file"
}

for doc in "${required_docs[@]}"; do
  abs="$ROOT_DIR/$doc"
  [[ -f "$abs" ]] || fail "required doc missing: $doc"
  reviewed_at="$(extract_last_reviewed_at "$abs")"
  [[ -n "$reviewed_at" ]] || fail "lastReviewedAt missing in $doc"

  python3 - "$reviewed_at" <<'PY' || fail "invalid lastReviewedAt format in $doc: $reviewed_at"
from datetime import datetime
import sys
s = sys.argv[1]
if s.endswith('Z'):
    s = s[:-1] + '+00:00'
_ = datetime.fromisoformat(s)
PY
done

python3 - "$ROOT_DIR" <<'PY' || fail "one or more legal docs are older than 90 days"
from datetime import datetime, timezone, timedelta
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
max_age = timedelta(days=90)
now = datetime.now(timezone.utc)
for rel in [
    "docs/legal/terms-of-service.md",
    "docs/legal/privacy-policy.md",
    "docs/legal/community-guidelines.md",
    "docs/legal/dmca-policy.md",
]:
    text = (root / rel).read_text(encoding="utf-8")
    m = re.search(r"^lastReviewedAt:\s*(\S+)\s*$", text, re.MULTILINE)
    if not m:
        raise SystemExit(f"lastReviewedAt not found: {rel}")
    value = m.group(1)
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    reviewed = datetime.fromisoformat(value)
    if now - reviewed > max_age:
        raise SystemExit(f"review date too old: {rel} ({m.group(1)})")
print("[legal-docs-gate] review date checks passed")
PY

grep -q "dmca@duelfeed.example" "$ROOT_DIR/docs/legal/dmca-policy.md" || fail "DMCA intake channel missing"
grep -q "24시간 이내" "$ROOT_DIR/docs/legal/dmca-policy.md" || fail "DMCA acknowledgement SLA missing"
grep -q "72시간 이내" "$ROOT_DIR/docs/legal/dmca-policy.md" || fail "DMCA first action SLA missing"

echo "[legal-docs-gate] PASS"
