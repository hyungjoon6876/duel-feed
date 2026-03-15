#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/ops/cloudflare-access-evidence.sh"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

MOCK_BIN="$TMP_DIR/bin"
mkdir -p "$MOCK_BIN"

cat > "$MOCK_BIN/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
out=''
url=''
auth_header=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    -o)
      out="$2"
      shift 2
      ;;
    -H)
      auth_header="$2"
      shift 2
      ;;
    -fsSL)
      shift
      ;;
    *)
      url="$1"
      shift
      ;;
  esac
done

case "$url" in
  "https://team.cloudflareaccess.com/cdn-cgi/access/certs")
    if [[ -n "${EXPECT_JWKS_AUTH:-}" && "$auth_header" != "Authorization: Bearer ${EXPECT_JWKS_AUTH}" ]]; then
      echo "missing jwks auth header" >&2
      exit 1
    fi
    printf '%s' '{"keys":[{"kty":"RSA","kid":"cf-jwks-key","n":"abc","e":"AQAB"}]}' > "$out"
    ;;
  "https://team.cloudflareaccess.com/policy/export")
    if [[ -n "${EXPECT_POLICY_AUTH:-}" && "$auth_header" != "Authorization: Bearer ${EXPECT_POLICY_AUTH}" ]]; then
      echo "missing policy auth header" >&2
      exit 1
    fi
    printf '%s' '{"application":{"aud":"cf-aud-admin"},"policies":[{"name":"admin"}]}' > "$out"
    ;;
  "https://team.cloudflareaccess.com/policy/export-missing-aud")
    printf '%s' '{"application":{"aud":"different-aud"}}' > "$out"
    ;;
  "https://team.cloudflareaccess.com/policy/export-aud-array")
    printf '%s' '{"application":{"aud":["cf-aud-ops","cf-aud-admin"]},"policies":[{"name":"admin"}]}' > "$out"
    ;;
  "https://team.cloudflareaccess.com/policy/export-substring-only")
    printf '%s' '{"application":{"name":"cf-aud-admin dashboard"},"policies":[{"note":"mentions cf-aud-admin but no aud field"}]}' > "$out"
    ;;
  *)
    echo "unexpected url: $url" >&2
    exit 1
    ;;
esac
EOF
chmod +x "$MOCK_BIN/curl"

REPORT_JSON_PATH="$TMP_DIR/report.json"
ARTIFACT_PATH="$TMP_DIR/evidence.log"
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
ARTIFACT_DIR="$TMP_DIR/artifacts" \
ARTIFACT_PATH="$ARTIFACT_PATH" \
REPORT_JSON_PATH="$REPORT_JSON_PATH" \
"$SCRIPT" >/dev/null

python3 - <<'PY' "$REPORT_JSON_PATH" "$ARTIFACT_PATH"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["check"] == "cloudflare-access-evidence"
assert report["status"] == "pass"
assert report["artifactPath"] == sys.argv[2]
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

grep -q '\[CHECK\] jwks-has-kid-keys -> pass' "$ARTIFACT_PATH"
grep -q '\[CHECK\] policy-export-has-required-aud -> pass' "$ARTIFACT_PATH"
grep -q '\[REPORT\] ' "$ARTIFACT_PATH"

PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
CLOUDFLARE_ACCESS_AUD='cf-aud-primary, cf-aud-admin' \
ARTIFACT_DIR="$TMP_DIR/artifacts-multi-aud" \
ARTIFACT_PATH="$TMP_DIR/evidence-multi-aud.log" \
REPORT_JSON_PATH="$TMP_DIR/report-multi-aud.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-multi-aud.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["policy-export-has-required-aud"]["status"] == "pass"
assert "cf-aud-admin" in (checks["policy-export-has-required-aud"].get("detail") or "")
PY

PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export-aud-array' \
CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
ARTIFACT_DIR="$TMP_DIR/artifacts-aud-array" \
ARTIFACT_PATH="$TMP_DIR/evidence-aud-array.log" \
REPORT_JSON_PATH="$TMP_DIR/report-aud-array.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-aud-array.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
detail = checks["policy-export-has-required-aud"].get("detail") or ""
assert checks["policy-export-has-required-aud"]["status"] == "pass"
assert "discovered=['cf-aud-ops', 'cf-aud-admin']" in detail
PY

if PATH="$MOCK_BIN:$PATH" \
  CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
  CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export-substring-only' \
  CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
  ARTIFACT_DIR="$TMP_DIR/artifacts-substring-only" \
  ARTIFACT_PATH="$TMP_DIR/evidence-substring-only.log" \
  REPORT_JSON_PATH="$TMP_DIR/report-substring-only.json" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected substring-only policy evidence to fail" >&2
  exit 1
fi
python3 - <<'PY' "$TMP_DIR/report-substring-only.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
checks = {item["name"]: item for item in report["checks"]}
detail = checks["policy-export-has-required-aud"].get("detail") or ""
assert checks["policy-export-has-required-aud"]["status"] == "fail"
assert "discovered=[]" in detail
PY

if PATH="$MOCK_BIN:$PATH" \
  CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
  CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export-missing-aud' \
  CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
  ARTIFACT_DIR="$TMP_DIR/artifacts-fail" \
  ARTIFACT_PATH="$TMP_DIR/evidence-fail.log" \
  REPORT_JSON_PATH="$TMP_DIR/report-fail.json" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing aud evidence to fail" >&2
  exit 1
fi
python3 - <<'PY' "$TMP_DIR/report-fail.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
checks = {item["name"]: item for item in report["checks"]}
assert checks["policy-export-has-required-aud"]["status"] == "fail"
PY
grep -q '\[CHECK\] policy-export-has-required-aud -> fail' "$TMP_DIR/evidence-fail.log"

JWKS_TOKEN_FILE="$TMP_DIR/jwks-token.txt"
POLICY_TOKEN_FILE="$TMP_DIR/policy-token.txt"
AUD_FILE="$TMP_DIR/aud.txt"
printf '%s\n' 'jwks-secret' > "$JWKS_TOKEN_FILE"
printf '%s\n' 'policy-secret' > "$POLICY_TOKEN_FILE"
printf '%s\n' 'cf-aud-admin' > "$AUD_FILE"
EXPECT_JWKS_AUTH='jwks-secret' \
EXPECT_POLICY_AUTH='policy-secret' \
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_FILE="$JWKS_TOKEN_FILE" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_FILE="$POLICY_TOKEN_FILE" \
CLOUDFLARE_ACCESS_AUD_FILE="$AUD_FILE" \
ARTIFACT_DIR="$TMP_DIR/artifacts-auth" \
ARTIFACT_PATH="$TMP_DIR/evidence-auth.log" \
REPORT_JSON_PATH="$TMP_DIR/report-auth.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-auth.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

SECRET_JSON="$TMP_DIR/cloudflare-secret.json"
cat > "$SECRET_JSON" <<'EOF'
{
  "secrets": {
    "jwks": { "token": "jwks-secret" },
    "policy": { "token": "policy-secret" },
    "access": { "aud": "cf-aud-admin" }
  }
}
EOF
EXPECT_JWKS_AUTH='jwks-secret' \
EXPECT_POLICY_AUTH='policy-secret' \
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_FILE="$SECRET_JSON" \
CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_JSON_PATH='secrets.jwks.token' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_FILE="$SECRET_JSON" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_JSON_PATH='secrets.policy.token' \
CLOUDFLARE_ACCESS_AUD_FILE="$SECRET_JSON" \
CLOUDFLARE_ACCESS_AUD_JSON_PATH='secrets.access.aud' \
ARTIFACT_DIR="$TMP_DIR/artifacts-auth-json" \
ARTIFACT_PATH="$TMP_DIR/evidence-auth-json.log" \
REPORT_JSON_PATH="$TMP_DIR/report-auth-json.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-auth-json.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

INLINE_SECRET_JSON='{"access":{"jwks":"https://team.cloudflareaccess.com/cdn-cgi/access/certs","policy":"https://team.cloudflareaccess.com/policy/export","aud":"cf-aud-admin","jwksToken":"jwks-secret","policyToken":"policy-secret"}}'
EXPECT_JWKS_AUTH='jwks-secret' \
EXPECT_POLICY_AUTH='policy-secret' \
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL_JSON="$INLINE_SECRET_JSON" \
CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH='access.jwks' \
CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_JSON="$INLINE_SECRET_JSON" \
CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_JSON_PATH='access.jwksToken' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON="$INLINE_SECRET_JSON" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON_PATH='access.policy' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_JSON="$INLINE_SECRET_JSON" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_JSON_PATH='access.policyToken' \
CLOUDFLARE_ACCESS_AUD_JSON="$INLINE_SECRET_JSON" \
CLOUDFLARE_ACCESS_AUD_JSON_PATH='access.aud' \
ARTIFACT_DIR="$TMP_DIR/artifacts-inline-json" \
ARTIFACT_PATH="$TMP_DIR/evidence-inline-json.log" \
REPORT_JSON_PATH="$TMP_DIR/report-inline-json.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-inline-json.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

MISSING_INLINE_JSON_PATH_REPORT="$TMP_DIR/report-missing-inline-json-path.json"
if PATH="$MOCK_BIN:$PATH" \
  CLOUDFLARE_ACCESS_JWKS_URL_JSON='{"access":{"jwks":"https://team.cloudflareaccess.com/cdn-cgi/access/certs"}}' \
  CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
  CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
  ARTIFACT_DIR="$TMP_DIR/artifacts-missing-inline-json-path" \
  ARTIFACT_PATH="$TMP_DIR/evidence-missing-inline-json-path.log" \
  REPORT_JSON_PATH="$MISSING_INLINE_JSON_PATH_REPORT" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing inline json path to fail" >&2
  exit 1
fi
python3 - <<'PY' "$MISSING_INLINE_JSON_PATH_REPORT"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
assert report["checks"][0]["name"] == "config"
assert "CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH is required when CLOUDFLARE_ACCESS_JWKS_URL_JSON is set" in report["checks"][0]["detail"]
PY

grep -q 'CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH is required when CLOUDFLARE_ACCESS_JWKS_URL_JSON is set' "$TMP_DIR/evidence-missing-inline-json-path.log"

MISSING_VALUE_FILE_REPORT="$TMP_DIR/report-missing-value-file.json"
if PATH="$MOCK_BIN:$PATH" \
  CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
  CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
  CLOUDFLARE_ACCESS_AUD_FILE="$TMP_DIR/missing-aud.txt" \
  ARTIFACT_DIR="$TMP_DIR/artifacts-missing-value-file" \
  ARTIFACT_PATH="$TMP_DIR/evidence-missing-value-file.log" \
  REPORT_JSON_PATH="$MISSING_VALUE_FILE_REPORT" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing value file to fail" >&2
  exit 1
fi
python3 - <<'PY' "$MISSING_VALUE_FILE_REPORT"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
assert report["checks"][0]["name"] == "config"
assert "value file not found" in report["checks"][0]["detail"]
PY

grep -q 'value file not found' "$TMP_DIR/evidence-missing-value-file.log"

MISSING_JSON_PATH_REPORT="$TMP_DIR/report-missing-json-path.json"
if PATH="$MOCK_BIN:$PATH" \
  CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
  CLOUDFLARE_ACCESS_POLICY_EXPORT_URL='https://team.cloudflareaccess.com/policy/export' \
  CLOUDFLARE_ACCESS_AUD_FILE="$SECRET_JSON" \
  CLOUDFLARE_ACCESS_AUD_JSON_PATH='secrets.access.missing' \
  ARTIFACT_DIR="$TMP_DIR/artifacts-missing-json-path" \
  ARTIFACT_PATH="$TMP_DIR/evidence-missing-json-path.log" \
  REPORT_JSON_PATH="$MISSING_JSON_PATH_REPORT" \
  "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing json path to fail" >&2
  exit 1
fi
python3 - <<'PY' "$MISSING_JSON_PATH_REPORT"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
assert report["checks"][0]["name"] == "config"
assert "invalid json path secrets.access.missing" in report["checks"][0]["detail"]
PY

grep -q 'invalid json path secrets.access.missing' "$TMP_DIR/evidence-missing-json-path.log"


JWKS_URL_FILE="$TMP_DIR/jwks-url.txt"
POLICY_URL_FILE="$TMP_DIR/policy-url.txt"
printf '%s
' 'https://team.cloudflareaccess.com/cdn-cgi/access/certs' > "$JWKS_URL_FILE"
printf '%s
' 'https://team.cloudflareaccess.com/policy/export' > "$POLICY_URL_FILE"
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL_FILE="$JWKS_URL_FILE" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE="$POLICY_URL_FILE" \
CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
ARTIFACT_DIR="$TMP_DIR/artifacts-url-file" \
ARTIFACT_PATH="$TMP_DIR/evidence-url-file.log" \
REPORT_JSON_PATH="$TMP_DIR/report-url-file.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-url-file.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

URL_SECRET_JSON="$TMP_DIR/cloudflare-url-secret.json"
cat > "$URL_SECRET_JSON" <<'EOF'
{
  "urls": {
    "jwks": "https://team.cloudflareaccess.com/cdn-cgi/access/certs",
    "policy": "https://team.cloudflareaccess.com/policy/export"
  },
  "access": {
    "aud": "cf-aud-admin"
  }
}
EOF
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL_FILE="$URL_SECRET_JSON" \
CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH='urls.jwks' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE="$URL_SECRET_JSON" \
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON_PATH='urls.policy' \
CLOUDFLARE_ACCESS_AUD_FILE="$URL_SECRET_JSON" \
CLOUDFLARE_ACCESS_AUD_JSON_PATH='access.aud' \
ARTIFACT_DIR="$TMP_DIR/artifacts-url-json" \
ARTIFACT_PATH="$TMP_DIR/evidence-url-json.log" \
REPORT_JSON_PATH="$TMP_DIR/report-url-json.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-url-json.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

POLICY_FILE="$TMP_DIR/policy-file.json"
printf '%s' '{"policies":[{"include":{"aud":"cf-aud-admin"}}]}' > "$POLICY_FILE"
PATH="$MOCK_BIN:$PATH" \
CLOUDFLARE_ACCESS_JWKS_URL='https://team.cloudflareaccess.com/cdn-cgi/access/certs' \
CLOUDFLARE_ACCESS_POLICY_EXPORT_FILE="$POLICY_FILE" \
CLOUDFLARE_ACCESS_AUD='cf-aud-admin' \
ARTIFACT_DIR="$TMP_DIR/artifacts-file" \
ARTIFACT_PATH="$TMP_DIR/evidence-file.log" \
REPORT_JSON_PATH="$TMP_DIR/report-file.json" \
"$SCRIPT" >/dev/null

ENV_FILE_PATH="$TMP_DIR/cloudflare-access.env"
cat > "$ENV_FILE_PATH" <<'EOF'
CLOUDFLARE_ACCESS_JWKS_URL=https://team.cloudflareaccess.com/cdn-cgi/access/certs
CLOUDFLARE_ACCESS_POLICY_EXPORT_URL=https://team.cloudflareaccess.com/policy/export
CLOUDFLARE_ACCESS_AUD=cf-aud-admin
EOF
PATH="$MOCK_BIN:$PATH" \
ENV_FILE="$ENV_FILE_PATH" \
ARTIFACT_DIR="$TMP_DIR/artifacts-env" \
ARTIFACT_PATH="$TMP_DIR/evidence-env.log" \
REPORT_JSON_PATH="$TMP_DIR/report-env.json" \
"$SCRIPT" >/dev/null
python3 - <<'PY' "$TMP_DIR/report-env.json"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "pass"
checks = {item["name"]: item for item in report["checks"]}
assert checks["jwks-has-kid-keys"]["status"] == "pass"
assert checks["policy-export-has-required-aud"]["status"] == "pass"
PY

MISSING_ENV_REPORT="$TMP_DIR/report-missing-env.json"
if ENV_FILE="$TMP_DIR/missing.env" REPORT_JSON_PATH="$MISSING_ENV_REPORT" ARTIFACT_PATH="$TMP_DIR/evidence-missing-env.log" "$SCRIPT" >/dev/null 2>&1; then
  echo "expected missing env file to fail" >&2
  exit 1
fi
python3 - <<'PY' "$MISSING_ENV_REPORT"
import json
import sys
from pathlib import Path
report = json.loads(Path(sys.argv[1]).read_text())
assert report["status"] == "fail"
assert report["checks"][0]["name"] == "config"
assert report["checks"][0]["status"] == "fail"
assert "env file not found" in report["checks"][0]["detail"]
PY
grep -q 'env file not found' "$TMP_DIR/evidence-missing-env.log"

echo 'cloudflare-access-evidence tests passed'
