#!/usr/bin/env bash
set -euo pipefail

STATUS_FILE="${1:-docs/compliance/checklist-status.json}"
NOW_ISO="${NOW_ISO:-$(date -u +"%Y-%m-%dT%H:%M:%SZ")}" # test override

if [[ ! -f "$STATUS_FILE" ]]; then
  echo "[compliance-gate] checklist file not found: $STATUS_FILE" >&2
  exit 1
fi

node - "$STATUS_FILE" "$NOW_ISO" <<'NODE'
const fs = require('node:fs');

const [filePath, nowIso] = process.argv.slice(2);
const now = new Date(nowIso);
if (Number.isNaN(now.getTime())) {
  console.error(`[compliance-gate] invalid NOW_ISO: ${nowIso}`);
  process.exit(1);
}

const raw = fs.readFileSync(filePath, 'utf8');
let doc;
try {
  doc = JSON.parse(raw);
} catch (error) {
  console.error(`[compliance-gate] invalid json: ${error.message}`);
  process.exit(1);
}

const items = Array.isArray(doc.items) ? doc.items : [];
const blockingStatuses = new Set(['open', 'in_progress', 'blocked']);
const blocking = [];
const stale = [];

for (const item of items) {
  const severity = String(item.severity ?? '').toLowerCase();
  const status = String(item.status ?? '').toLowerCase();
  const itemId = item.itemId ?? '(unknown)';

  if ((severity === 'blocker' || severity === 'high') && blockingStatuses.has(status)) {
    blocking.push({ itemId, severity, status, owner: item.owner ?? '', notes: item.notes ?? '' });
  }

  if (item.next_review_at) {
    const due = new Date(item.next_review_at);
    if (!Number.isNaN(due.getTime()) && due.getTime() < now.getTime()) {
      stale.push({ itemId, next_review_at: item.next_review_at, owner: item.owner ?? '' });
    }
  }
}

console.log(`[compliance-gate] checked=${items.length} blocking=${blocking.length} stale=${stale.length}`);

if (blocking.length > 0) {
  console.log('[compliance-gate] blocking items (high/blocker unresolved):');
  for (const b of blocking) {
    console.log(`- ${b.itemId} severity=${b.severity} status=${b.status} owner=${b.owner}`);
  }
}

if (stale.length > 0) {
  console.log('[compliance-gate] stale reviews (next_review_at overdue):');
  for (const s of stale) {
    console.log(`- ${s.itemId} next_review_at=${s.next_review_at} owner=${s.owner}`);
  }
}

if (blocking.length > 0 || stale.length > 0) {
  process.exit(1);
}
NODE
