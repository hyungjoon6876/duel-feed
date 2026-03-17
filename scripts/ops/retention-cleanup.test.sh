#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/retention-cleanup.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

DRY_RUN_OUTPUT="$($SCRIPT --dry-run)"
printf '%s' "$DRY_RUN_OUTPUT" | grep -q '^\[DRY-RUN\] retention cleanup configuration$'
printf '%s' "$DRY_RUN_OUTPUT" | grep -q '^  batch_size=500$'
printf '%s' "$DRY_RUN_OUTPUT" | grep -q '^\[DRY-RUN\] target=idempotency_keys$'
printf '%s' "$DRY_RUN_OUTPUT" | grep -q '^\[DRY-RUN\] target=report_targets_drift_repair$'

IDEMP_COUNT_FILE="$TMP_DIR/idempotency-count"
AUTH_COUNT_FILE="$TMP_DIR/auth-count"
printf '0' > "$IDEMP_COUNT_FILE"
printf '0' > "$AUTH_COUNT_FILE"

cat > "$TMP_DIR/psql" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if printf '%s\n' "\$@" | grep -q 'report_targets'; then
  # drift repair: return 0 discrepancies found (no drift)
  printf '0\n'
elif printf '%s\n' "\$@" | grep -q 'idempotency_keys'; then
  count=\$(cat "$IDEMP_COUNT_FILE")
  if [[ "\$count" == "0" ]]; then
    printf '1' > "$IDEMP_COUNT_FILE"
    printf '2|2026-03-01 00:00:00+00\n'
  else
    printf '0|null\n'
  fi
else
  count=\$(cat "$AUTH_COUNT_FILE")
  if [[ "\$count" == "0" ]]; then
    printf '1' > "$AUTH_COUNT_FILE"
    printf '1|2026-02-01 00:00:00+00\n'
  else
    printf '0|null\n'
  fi
fi
EOF
chmod +x "$TMP_DIR/psql"

reset_mock_counts() {
  printf '0' > "$IDEMP_COUNT_FILE"
  printf '0' > "$AUTH_COUNT_FILE"
}

reset_mock_counts
RUN_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL='postgresql://inline-host' "$SCRIPT")"
printf '%s' "$RUN_OUTPUT" | grep -q '"target":"idempotency_keys","deleted_rows":2'
printf '%s' "$RUN_OUTPUT" | grep -q '"target":"auth_sessions","deleted_rows":1'
printf '%s' "$RUN_OUTPUT" | grep -q '"target":"report_targets_drift_repair","discrepancies_found":0'

cat > "$TMP_DIR/live.env" <<'EOF'
DATABASE_URL=postgresql://env-file-host
EOF
reset_mock_counts
ENV_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" ENV_FILE="$TMP_DIR/live.env" "$SCRIPT")"
printf '%s' "$ENV_FILE_OUTPUT" | grep -q '"target":"idempotency_keys","deleted_rows":2'
printf '%s' "$ENV_FILE_OUTPUT" | grep -q '"target":"auth_sessions","deleted_rows":1'

printf 'postgresql://db-file-host\n' > "$TMP_DIR/database-url.secret"
reset_mock_counts
DB_FILE_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.secret" "$SCRIPT")"
printf '%s' "$DB_FILE_OUTPUT" | grep -q '"target":"idempotency_keys","deleted_rows":2'
printf '%s' "$DB_FILE_OUTPUT" | grep -q '"target":"auth_sessions","deleted_rows":1'

cat > "$TMP_DIR/database-url.json" <<'EOF'
{"secrets":{"db":{"url":"postgresql://json-host"}}}
EOF
reset_mock_counts
DB_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.url' "$SCRIPT")"
printf '%s' "$DB_JSON_OUTPUT" | grep -q '"target":"idempotency_keys","deleted_rows":2'
printf '%s' "$DB_JSON_OUTPUT" | grep -q '"target":"auth_sessions","deleted_rows":1'

reset_mock_counts
INLINE_JSON_OUTPUT="$(PATH="$TMP_DIR:$PATH" DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' DATABASE_URL_JSON_PATH='secrets.db.url' "$SCRIPT")"
printf '%s' "$INLINE_JSON_OUTPUT" | grep -q '"target":"idempotency_keys","deleted_rows":2'
printf '%s' "$INLINE_JSON_OUTPUT" | grep -q '"target":"auth_sessions","deleted_rows":1'

set +e
ENV_FILE="$TMP_DIR/missing.env" "$SCRIPT" >"$TMP_DIR/missing-env.out" 2>"$TMP_DIR/missing-env.err"
missing_env_status=$?
set -e
if [[ "$missing_env_status" -eq 0 ]]; then
  echo "expected missing env file to fail" >&2
  exit 1
fi
grep -q '^env file not found: ' "$TMP_DIR/missing-env.err"

set +e
DATABASE_URL_FILE="$TMP_DIR/missing.secret" "$SCRIPT" >"$TMP_DIR/missing-db-file.out" 2>"$TMP_DIR/missing-db-file.err"
missing_db_file_status=$?
set -e
if [[ "$missing_db_file_status" -eq 0 ]]; then
  echo "expected missing DATABASE_URL_FILE to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_FILE not found: ' "$TMP_DIR/missing-db-file.err"

set +e
DATABASE_URL_JSON='{"secrets":{"db":{"url":"postgresql://json-inline-host"}}}' "$SCRIPT" >"$TMP_DIR/missing-inline-json-path.out" 2>"$TMP_DIR/missing-inline-json-path.err"
missing_inline_json_path_status=$?
set -e
if [[ "$missing_inline_json_path_status" -eq 0 ]]; then
  echo "expected missing DATABASE_URL_JSON_PATH for inline JSON to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_JSON_PATH is required when DATABASE_URL_JSON is set$' "$TMP_DIR/missing-inline-json-path.err"

set +e
DATABASE_URL_FILE="$TMP_DIR/database-url.json" DATABASE_URL_JSON_PATH='secrets.db.missing' "$SCRIPT" >"$TMP_DIR/missing-db-json.out" 2>"$TMP_DIR/missing-db-json.err"
missing_db_json_status=$?
set -e
if [[ "$missing_db_json_status" -eq 0 ]]; then
  echo "expected missing DATABASE_URL_JSON_PATH to fail" >&2
  exit 1
fi
grep -q '^DATABASE_URL_JSON_PATH not found or not a non-empty string: secrets.db.missing$' "$TMP_DIR/missing-db-json.err"

echo "retention-cleanup tests passed"
