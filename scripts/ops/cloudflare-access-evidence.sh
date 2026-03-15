#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_FILE="${ENV_FILE:-}"
ARTIFACT_DIR="${ARTIFACT_DIR:-$ROOT_DIR/artifacts/cloudflare-access}"
ARTIFACT_PATH="${ARTIFACT_PATH:-$ARTIFACT_DIR/cloudflare-access-evidence.log}"
REPORT_JSON_PATH="${REPORT_JSON_PATH:-$ARTIFACT_DIR/cloudflare-access-evidence-report.json}"
mkdir -p "$(dirname "$ARTIFACT_PATH")" "$ARTIFACT_DIR" "$(dirname "$REPORT_JSON_PATH")"
: > "$ARTIFACT_PATH"

log() {
  printf '%s\n' "$1" | tee -a "$ARTIFACT_PATH"
}

write_report_json() {
  local status="$1"
  shift
  python3 - <<'PY' "$REPORT_JSON_PATH" "$status" "$ARTIFACT_PATH" "$@"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

report_path = Path(sys.argv[1])
status = sys.argv[2]
artifact_path = sys.argv[3]
checks = []
for raw in sys.argv[4:]:
    name, check_status, detail = raw.split('|', 2)
    checks.append({
        "name": name,
        "status": check_status,
        "detail": detail or None,
    })
report = {
    "check": "cloudflare-access-evidence",
    "status": status,
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    "artifactPath": artifact_path,
    "jwksPath": None,
    "policyPath": None,
    "checks": checks,
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding='utf-8')
PY
}

fail_config() {
  local message="$1"
  local detail="$2"
  log "$message"
  write_report_json "fail" "$detail"
  exit 1
}

if [[ -n "$ENV_FILE" ]]; then
  if [[ ! -f "$ENV_FILE" ]]; then
    fail_config "[cloudflare-access-evidence] env file not found: $ENV_FILE" "config|fail|env file not found: $ENV_FILE"
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
fi

resolve_json_value() {
  local json_input="${1:-}"
  local json_path="${2:-}"

  JSON_INPUT="$json_input" JSON_VALUE_PATH="$json_path" python3 - <<'PY'
import json
import os
import sys

json_path = [segment for segment in os.environ['JSON_VALUE_PATH'].split('.') if segment]
value = json.loads(os.environ['JSON_INPUT'])
for segment in json_path:
    if not isinstance(value, dict) or segment not in value:
        print(f"json path not found: {os.environ['JSON_VALUE_PATH']}", file=sys.stderr)
        sys.exit(1)
    value = value[segment]
if not isinstance(value, str) or not value.strip():
    print(f"json path must resolve to a non-empty string: {os.environ['JSON_VALUE_PATH']}", file=sys.stderr)
    sys.exit(1)
sys.stdout.write(value.strip())
PY
}

resolve_optional_value() {
  local inline_value="${1:-}"
  local file_path="${2:-}"
  local json_value="${3:-}"
  local json_path="${4:-}"
  local label="${5:-value}"

  if [[ -n "$inline_value" ]]; then
    printf '%s' "$inline_value"
    return 0
  fi

  if [[ -n "$json_value" ]]; then
    if [[ -z "$json_path" ]]; then
      fail_config "[cloudflare-access-evidence] ${label}_JSON_PATH is required when ${label}_JSON is set" "config|fail|${label}_JSON_PATH is required when ${label}_JSON is set"
    fi
    if ! resolve_json_value "$json_value" "$json_path"; then
      fail_config "[cloudflare-access-evidence] invalid json path $json_path in ${label}_JSON" "config|fail|invalid json path $json_path in ${label}_JSON"
    fi
    return 0
  fi

  if [[ -z "$file_path" ]]; then
    return 0
  fi

  if [[ ! -f "$file_path" ]]; then
    fail_config "[cloudflare-access-evidence] value file not found: $file_path" "config|fail|value file not found: $file_path"
  fi

  if [[ -n "$json_path" ]]; then
    local file_content
    file_content="$(cat "$file_path")"
    if ! resolve_json_value "$file_content" "$json_path"; then
      fail_config "[cloudflare-access-evidence] invalid json path $json_path in $file_path" "config|fail|invalid json path $json_path in $file_path"
    fi
    return 0
  fi

  tr -d '\r' < "$file_path" | head -n 1 | xargs printf '%s'
}

JWKS_URL="$(resolve_optional_value "${CLOUDFLARE_ACCESS_JWKS_URL:-}" "${CLOUDFLARE_ACCESS_JWKS_URL_FILE:-}" "${CLOUDFLARE_ACCESS_JWKS_URL_JSON:-}" "${CLOUDFLARE_ACCESS_JWKS_URL_JSON_PATH:-}" 'CLOUDFLARE_ACCESS_JWKS_URL')"
JWKS_BEARER_TOKEN="$(resolve_optional_value "${CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN:-}" "${CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_FILE:-}" "${CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_JSON:-}" "${CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN_JSON_PATH:-}" 'CLOUDFLARE_ACCESS_JWKS_BEARER_TOKEN')"
POLICY_EXPORT_URL="$(resolve_optional_value "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_FILE:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_URL_JSON_PATH:-}" 'CLOUDFLARE_ACCESS_POLICY_EXPORT_URL')"
POLICY_EXPORT_FILE="${CLOUDFLARE_ACCESS_POLICY_EXPORT_FILE:-}"
POLICY_EXPORT_BEARER_TOKEN="$(resolve_optional_value "${CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_FILE:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_JSON:-}" "${CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN_JSON_PATH:-}" 'CLOUDFLARE_ACCESS_POLICY_EXPORT_BEARER_TOKEN')"
REQUIRED_AUD="$(resolve_optional_value "${CLOUDFLARE_ACCESS_AUD:-}" "${CLOUDFLARE_ACCESS_AUD_FILE:-}" "${CLOUDFLARE_ACCESS_AUD_JSON:-}" "${CLOUDFLARE_ACCESS_AUD_JSON_PATH:-}" 'CLOUDFLARE_ACCESS_AUD')"

if [[ -z "$JWKS_URL" ]]; then
  fail_config "[cloudflare-access-evidence] CLOUDFLARE_ACCESS_JWKS_URL is required" "config|fail|missing CLOUDFLARE_ACCESS_JWKS_URL"
fi

if [[ -z "$POLICY_EXPORT_URL" && -z "$POLICY_EXPORT_FILE" ]]; then
  fail_config "[cloudflare-access-evidence] CLOUDFLARE_ACCESS_POLICY_EXPORT_URL or CLOUDFLARE_ACCESS_POLICY_EXPORT_FILE is required" "config|fail|missing policy export url/file"
fi

if [[ -z "$REQUIRED_AUD" ]]; then
  fail_config "[cloudflare-access-evidence] CLOUDFLARE_ACCESS_AUD is required" "config|fail|missing CLOUDFLARE_ACCESS_AUD"
fi

POLICY_SOURCE="$POLICY_EXPORT_URL"
if [[ -n "$POLICY_EXPORT_FILE" ]]; then
  POLICY_SOURCE="$POLICY_EXPORT_FILE"
fi

JWKS_JSON_PATH="$ARTIFACT_DIR/cloudflare-access-jwks.json"
POLICY_JSON_PATH="$ARTIFACT_DIR/cloudflare-access-policy.json"

fetch_json() {
  local url="$1"
  local output_path="$2"
  local bearer_token="${3:-}"

  if [[ -n "$bearer_token" ]]; then
    curl -fsSL -H "Authorization: Bearer $bearer_token" "$url" -o "$output_path"
  else
    curl -fsSL "$url" -o "$output_path"
  fi
}

if [[ -n "$POLICY_EXPORT_URL" ]]; then
  fetch_json "$JWKS_URL" "$JWKS_JSON_PATH" "$JWKS_BEARER_TOKEN"
  fetch_json "$POLICY_EXPORT_URL" "$POLICY_JSON_PATH" "$POLICY_EXPORT_BEARER_TOKEN"
else
  fetch_json "$JWKS_URL" "$JWKS_JSON_PATH" "$JWKS_BEARER_TOKEN"
  cp "$POLICY_EXPORT_FILE" "$POLICY_JSON_PATH"
fi

PYTHON_OUTPUT_FILE="$ARTIFACT_DIR/cloudflare-access-python.out"
set +e
python3 - <<'PY' "$JWKS_JSON_PATH" "$POLICY_JSON_PATH" "$REQUIRED_AUD" "$REPORT_JSON_PATH" "$ARTIFACT_PATH" "$JWKS_URL" "$POLICY_SOURCE" >"$PYTHON_OUTPUT_FILE"
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

jwks_path = Path(sys.argv[1])
policy_path = Path(sys.argv[2])
required_aud = sys.argv[3]
report_path = Path(sys.argv[4])
artifact_path = sys.argv[5]
jwks_url = sys.argv[6]
policy_source = sys.argv[7]

checks = []
status = 'pass'


def parse_required_audiences(raw):
    raw = (raw or '').strip()
    if not raw:
        return []
    if raw.startswith('['):
        try:
            parsed = json.loads(raw)
        except Exception:
            return [raw]
        if isinstance(parsed, list):
            return [value.strip() for value in parsed if isinstance(value, str) and value.strip()]
        return [raw]
    return [part.strip() for part in raw.split(',') if part.strip()]

def record(name, ok, detail=None):
    global status
    checks.append({"name": name, "status": 'pass' if ok else 'fail', "detail": detail})
    if not ok:
        status = 'fail'

try:
    jwks = json.loads(jwks_path.read_text())
except Exception as error:
    record('jwks-json-parse', False, f'invalid json: {error}')
    jwks = None
else:
    keys = jwks.get('keys') if isinstance(jwks, dict) else None
    valid_keys = [key for key in keys or [] if isinstance(key, dict) and isinstance(key.get('kid'), str) and key.get('kid', '').strip()]
    record('jwks-has-kid-keys', bool(valid_keys), f'keys={len(valid_keys)} from {jwks_url}')

try:
    policy = json.loads(policy_path.read_text())
except Exception as error:
    record('policy-json-parse', False, f'invalid json: {error}')
    policy = None
else:
    required_audiences = parse_required_audiences(required_aud)

    def collect_policy_audiences(value):
        found = []
        if isinstance(value, dict):
            for key, nested in value.items():
                if key == 'aud':
                    if isinstance(nested, str) and nested.strip():
                        found.append(nested.strip())
                    elif isinstance(nested, list):
                        found.extend(
                            item.strip()
                            for item in nested
                            if isinstance(item, str) and item.strip()
                        )
                found.extend(collect_policy_audiences(nested))
        elif isinstance(value, list):
            for item in value:
                found.extend(collect_policy_audiences(item))
        return found

    discovered_audiences = []
    for aud in collect_policy_audiences(policy):
        if aud not in discovered_audiences:
            discovered_audiences.append(aud)
    matched_audiences = [aud for aud in required_audiences if aud in discovered_audiences]
    record(
        'policy-export-has-required-aud',
        bool(matched_audiences),
        f"required={required_audiences or [required_aud]} matched={matched_audiences} discovered={discovered_audiences} source={policy_source}"
    )

report = {
    "check": "cloudflare-access-evidence",
    "status": status,
    "recordedAt": datetime.now(timezone.utc).isoformat().replace('+00:00', 'Z'),
    "artifactPath": artifact_path,
    "jwksPath": str(jwks_path),
    "policyPath": str(policy_path),
    "checks": checks,
}
report_path.write_text(json.dumps(report, indent=2) + "\n", encoding='utf-8')

for item in checks:
    print(f"[CHECK] {item['name']} -> {item['status']} ({item.get('detail') or ''})")
print(f"[ARTIFACT] jwks={jwks_path}")
print(f"[ARTIFACT] policy={policy_path}")
print(f"[REPORT] {report_path}")

if status != 'pass':
    raise SystemExit(1)
PY
python_status=$?
set -e
cat "$PYTHON_OUTPUT_FILE" | tee -a "$ARTIFACT_PATH"
rm -f "$PYTHON_OUTPUT_FILE"
exit "$python_status"
