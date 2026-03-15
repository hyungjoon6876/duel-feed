#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKUP_VERIFY="$ROOT_DIR/scripts/ops/backup-verify.sh"
RESTORE_VERIFY="$ROOT_DIR/scripts/ops/restore-verify.sh"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

# backup-verify dry-run and argument validation
if "$BACKUP_VERIFY" --dry-run >/dev/null 2>&1; then
  echo "expected backup-verify to fail without --date" >&2
  exit 1
fi

out="$($BACKUP_VERIFY --date 2026-03-05 --backup-dir "$tmp_dir" --dry-run)"
[[ "$out" == *"verify backup artifact"* ]] || { echo "expected dry-run output" >&2; exit 1; }

# restore-verify dry-run should not require live DB restore if dump exists
export DATABASE_URL="postgresql://dummy"
dump="$tmp_dir/duel_2026-03-05.dump"
: > "$dump"

out="$($RESTORE_VERIFY --dump "$dump" --artifact "$tmp_dir/report.md" --dry-run)"
[[ "$out" == *"status integrity SQL checks"* ]] || { echo "expected restore dry-run checks" >&2; exit 1; }

cat > "$tmp_dir/restore.env" <<'EOF'
DATABASE_URL=postgresql://env-file-host
EOF
out="$(ENV_FILE="$tmp_dir/restore.env" DATABASE_URL='' "$RESTORE_VERIFY" --dump "$dump" --artifact "$tmp_dir/report.md" --dry-run)"
[[ "$out" == *"pg_restore --clean --if-exists -d <DATABASE_URL> $dump"* ]] || { echo "expected ENV_FILE-backed restore dry-run" >&2; exit 1; }

printf '{"secrets":{"db":{"url":"postgresql://json-file-host"}}}\n' > "$tmp_dir/database-url.json"
out="$(DATABASE_URL='' DATABASE_URL_FILE="$tmp_dir/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.url' "$RESTORE_VERIFY" --dump "$dump" --artifact "$tmp_dir/report.md" --dry-run)"
[[ "$out" == *"write artifact: $tmp_dir/report.md"* ]] || { echo "expected JSON file-backed restore dry-run" >&2; exit 1; }

out="$(DATABASE_URL='' DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' DATABASE_URL_JSON_PATH='secrets.db.url' "$RESTORE_VERIFY" --dump "$dump" --artifact "$tmp_dir/report.md" --dry-run)"
[[ "$out" == *"status integrity SQL checks"* ]] || { echo "expected inline JSON-backed restore dry-run" >&2; exit 1; }

if DATABASE_URL='' DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' "$RESTORE_VERIFY" --dump "$dump" --artifact "$tmp_dir/report.md" --dry-run >"$tmp_dir/missing-json-path.out" 2>"$tmp_dir/missing-json-path.err"; then
  echo "expected missing DATABASE_URL_JSON_PATH to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set$' "$tmp_dir/missing-json-path.err"

echo "backup-restore tests passed"
