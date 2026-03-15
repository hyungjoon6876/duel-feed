#!/usr/bin/env bash
set -euo pipefail

API_BASE_URL="${API_BASE_URL:-}"
APP_BASE_URL="${APP_BASE_URL:-}"

if [[ -z "$API_BASE_URL" || -z "$APP_BASE_URL" ]]; then
  echo "API_BASE_URL and APP_BASE_URL are required" >&2
  exit 1
fi

check_status() {
  local name="$1" url="$2" expected="$3"
  local status
  status=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$url")
  echo "[CHECK] $name -> $url (status=$status, expected=$expected)"
  if [[ "$status" != "$expected" ]]; then
    echo "[FAIL] $name expected $expected but got $status" >&2
    return 1
  fi
}

check_ok() {
  check_status "$1" "$2" "200"
}

# Required baseline checks (always on)
check_ok "web-home" "$APP_BASE_URL/"
check_ok "api-healthz" "$API_BASE_URL/healthz"
check_ok "api-readyz" "$API_BASE_URL/readyz"

# Security/edge checks from PLAN
metrics_status=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$API_BASE_URL/metrics" || true)
echo "[CHECK] api-metrics-external -> $API_BASE_URL/metrics (status=$metrics_status, expected=403|404)"
if [[ "$metrics_status" != "403" && "$metrics_status" != "404" ]]; then
  echo "[FAIL] api-metrics-external expected 403 or 404 but got $metrics_status" >&2
  exit 1
fi

admin_status=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$API_BASE_URL/api/v1/admin/reports" || true)
echo "[CHECK] admin-unauthorized-block -> $API_BASE_URL/api/v1/admin/reports (status=$admin_status, expected=401|403)"
if [[ "$admin_status" != "401" && "$admin_status" != "403" ]]; then
  echo "[FAIL] admin-unauthorized-block expected 401 or 403 but got $admin_status" >&2
  exit 1
fi

# Optional endpoint checks (enabled if AUTH_ACCESS_TOKEN is provided)
if [[ -n "${AUTH_ACCESS_TOKEN:-}" ]]; then
  echo "[INFO] AUTH_ACCESS_TOKEN provided: running authenticated smoke checks"
  auth_status=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 -H "Authorization: Bearer ${AUTH_ACCESS_TOKEN}" "$API_BASE_URL/api/v1/me")
  echo "[CHECK] auth-me -> $API_BASE_URL/api/v1/me (status=$auth_status, expected=200)"
  [[ "$auth_status" == "200" ]] || { echo "[FAIL] auth-me expected 200 but got $auth_status" >&2; exit 1; }
else
  echo "[INFO] AUTH_ACCESS_TOKEN not set: skipping authenticated smoke checks (/api/v1/me)"
fi

echo "[OK] smoke checks passed"
