#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/ops/backup-verify.sh --date YYYY-MM-DD [--backup-dir <dir>] [--dry-run]

Verifies:
- dump file exists
- sha256 checksum matches
- emits structured verification summary
EOF
}

DRY_RUN=false
BACKUP_DIR="${BACKUP_DIR:-/backup}"
DATE_STR=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --date) DATE_STR="${2:-}"; shift 2 ;;
    --backup-dir) BACKUP_DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage >&2; exit 1 ;;
  esac
done

fail() {
  echo "$*" >&2
  exit 1
}

[[ -n "$DATE_STR" ]] || fail "--date is required (YYYY-MM-DD)"
[[ "$DATE_STR" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || fail "--date must match YYYY-MM-DD"

DUMP_PATH="$BACKUP_DIR/duel_${DATE_STR}.dump"
SUM_PATH="$DUMP_PATH.sha256"

if $DRY_RUN; then
  echo "[DRY-RUN] verify backup artifact"
  echo "  dump     : $DUMP_PATH"
  echo "  checksum : $SUM_PATH"
  echo "  steps    : existence + sha256"
  exit 0
fi

[[ -f "$DUMP_PATH" ]] || fail "dump not found: $DUMP_PATH"
[[ -f "$SUM_PATH" ]] || fail "checksum not found: $SUM_PATH"

actual="$(shasum -a 256 "$DUMP_PATH" | awk '{print $1}')"
expected="$(awk '{print $1}' "$SUM_PATH")"

[[ -n "$expected" ]] || fail "checksum file is empty: $SUM_PATH"

if [[ "$actual" != "$expected" ]]; then
  fail "checksum mismatch: expected=$expected actual=$actual"
fi

size_bytes="$(wc -c < "$DUMP_PATH" | tr -d ' ')"
echo "{\"backup\":\"$DUMP_PATH\",\"size_bytes\":$size_bytes,\"checksum\":\"$actual\",\"verified\":true}"
