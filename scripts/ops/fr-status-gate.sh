#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATUS_FILE="${1:-$ROOT_DIR/docs/project/fr-status.md}"

python3 - <<'PY' "$STATUS_FILE"
from pathlib import Path
import re
import sys

path = Path(sys.argv[1])
text = path.read_text(encoding='utf-8')
lines = text.splitlines()

try:
    start = next(i for i, line in enumerate(lines) if line.strip() == '## Critical FR Gate (must pass before release)')
except StopIteration:
    print('fr-status-gate: missing critical FR gate section', file=sys.stderr)
    raise SystemExit(1)

rows = []
in_table = False
for line in lines[start + 1:]:
    stripped = line.strip()
    if not stripped:
        if in_table:
            break
        continue
    if stripped.startswith('## '):
        break
    if not stripped.startswith('|'):
        continue
    if re.match(r'^\|\s*FR\s*\|\s*Status\s*\|', stripped):
        in_table = True
        continue
    if re.match(r'^\|[-\s|]+\|?$', stripped):
        continue
    parts = [part.strip() for part in stripped.strip('|').split('|')]
    if len(parts) < 4:
        print(f'fr-status-gate: malformed table row: {stripped}', file=sys.stderr)
        raise SystemExit(1)
    fr, status, ac, evidence = parts[:4]
    rows.append({"fr": fr, "status": status, "ac": ac, "evidence": evidence})

if not rows:
    print('fr-status-gate: no critical FR rows found', file=sys.stderr)
    raise SystemExit(1)

placeholders = {'', '-', 'tbd', 'todo', 'pending', 'n/a', 'na'}

blocking_status = [row for row in rows if row['status'] != 'Done']
if blocking_status:
    print('fr-status-gate: critical FRs not done:', file=sys.stderr)
    for row in blocking_status:
        print(f"  - {row['fr']}: {row['status']}", file=sys.stderr)
    raise SystemExit(1)

incomplete = []
for row in rows:
    ac = row['ac'].strip()
    evidence = row['evidence'].strip()
    if ac.lower() in placeholders or evidence.lower() in placeholders:
        incomplete.append(row)

if incomplete:
    print('fr-status-gate: critical FR rows missing AC/evidence:', file=sys.stderr)
    for row in incomplete:
        missing = []
        if row['ac'].strip().lower() in placeholders:
            missing.append('AC')
        if row['evidence'].strip().lower() in placeholders:
            missing.append('Evidence')
        print(f"  - {row['fr']}: missing {', '.join(missing)}", file=sys.stderr)
    raise SystemExit(1)

print(f"fr-status-gate: PASS ({len(rows)} critical FR rows are Done with AC/evidence)")
PY
