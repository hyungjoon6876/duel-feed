#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/ops/recovery-log-render.sh <recovery-verify-report.json>

Renders the recovery verification JSON report into the same markdown checklist
labels used by docs/ops/recovery-log.md so operators can paste evidence into an
incident entry without manually translating each check.
USAGE
}

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  usage
  exit 0
fi

if [[ "$#" -ne 1 ]]; then
  usage >&2
  exit 1
fi

REPORT_JSON_PATH="$1"
if [[ ! -f "$REPORT_JSON_PATH" ]]; then
  echo "report json not found: $REPORT_JSON_PATH" >&2
  exit 1
fi

python3 - <<'PY' "$REPORT_JSON_PATH"
import json
import sys
from pathlib import Path

report = json.loads(Path(sys.argv[1]).read_text())
if report.get("check") != "recovery-verify":
    raise SystemExit("expected recovery-verify report")

checks = {item["name"]: item for item in report.get("checks", [])}
labels = [
    ("api-readyz", "`api /readyz` 3회 연속 200"),
    ("web-home", "`web /` 3회 연속 200"),
    ("queue-active-consumers", "queue active consumer >= 1"),
    ("external-healthz", "외부 `/healthz` 200"),
    ("external-metrics", "외부 `/metrics` 403/404"),
    ("admin-unauthorized", "admin 경로 비인가 403"),
]

status = report.get("status", "unknown")
recorded_at = report.get("recordedAt", "unknown")
artifact_path = report.get("artifactPath") or "(none)"
print(f"- Verification snapshot: {status} @ {recorded_at}")
print(f"- Evidence artifact: `{artifact_path}`")
for key, label in labels:
    item = checks.get(key)
    passed = item is not None and item.get("status") == "pass"
    detail = item.get("detail") if item else "missing"
    mark = "x" if passed else " "
    print(f"- [{mark}] {label} — {detail}")
PY
