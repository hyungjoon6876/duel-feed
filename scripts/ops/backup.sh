#!/usr/bin/env bash
set -euo pipefail

DRY_RUN=false
DATE_STR="$(date +%F)"
OUT_DIR="${BACKUP_DIR:-/backup}"
DB_URL="${DATABASE_URL:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --date) DATE_STR="$2"; shift 2 ;;
    --out-dir) OUT_DIR="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$DB_URL" ]]; then
  echo "DATABASE_URL is required" >&2
  exit 1
fi

DUMP_PATH="$OUT_DIR/duel_${DATE_STR}.dump"
SUM_PATH="$DUMP_PATH.sha256"

if $DRY_RUN; then
  echo "[DRY-RUN] mkdir -p $OUT_DIR"
  echo "[DRY-RUN] pg_dump -Fc -f $DUMP_PATH <DATABASE_URL>"
  echo "[DRY-RUN] shasum -a 256 $DUMP_PATH > $SUM_PATH"
  exit 0
fi

ARTIFACT_DIR="${ARTIFACT_DIR:-artifacts}"
REPORT_PATH="${ARTIFACT_DIR}/backup-report.json"
mkdir -p "$OUT_DIR" "$ARTIFACT_DIR"

START_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
pg_dump -Fc -f "$DUMP_PATH" "$DB_URL"
shasum -a 256 "$DUMP_PATH" > "$SUM_PATH"
DUMP_SIZE="$(wc -c < "$DUMP_PATH" | tr -d ' ')"
CHECKSUM="$(cut -d' ' -f1 < "$SUM_PATH")"
END_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

cat > "$REPORT_PATH" <<REPORT
{"check":"backup","status":"pass","startedAt":"${START_TS}","completedAt":"${END_TS}","dumpPath":"${DUMP_PATH}","dumpSizeBytes":${DUMP_SIZE},"sha256":"${CHECKSUM}"}
REPORT

echo "[OK] backup created: $DUMP_PATH ($DUMP_SIZE bytes)"
echo "[OK] report: $REPORT_PATH"
