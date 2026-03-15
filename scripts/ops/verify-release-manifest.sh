#!/usr/bin/env bash
set -euo pipefail

MANIFEST_PATH="${1:-infra/docker/release-manifest.json}"

if [[ ! -f "$MANIFEST_PATH" ]]; then
  echo "[FAIL] manifest not found: $MANIFEST_PATH" >&2
  exit 1
fi

if ! command -v jq >/dev/null 2>&1; then
  echo "[FAIL] jq is required" >&2
  exit 1
fi

errors=0

release_id=$(jq -r '.releaseId // empty' "$MANIFEST_PATH")
if [[ -z "$release_id" ]]; then
  echo "[FAIL] missing releaseId"
  errors=$((errors+1))
fi

check_image() {
  local name="$1"
  local repo tag digest

  repo=$(jq -r ".images.$name.repository // empty" "$MANIFEST_PATH")
  tag=$(jq -r ".images.$name.tag // empty" "$MANIFEST_PATH")
  digest=$(jq -r ".images.$name.digest // empty" "$MANIFEST_PATH")

  if [[ -z "$repo" ]]; then
    echo "[FAIL] images.$name.repository missing"
    errors=$((errors+1))
  fi

  if [[ -z "$tag" || "$tag" == "latest" ]]; then
    echo "[FAIL] images.$name.tag missing or forbidden(latest)"
    errors=$((errors+1))
  fi

  if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo "[FAIL] images.$name.digest must be sha256:64hex"
    errors=$((errors+1))
  fi
}

check_image web
check_image api
check_image worker

if [[ "$errors" -gt 0 ]]; then
  echo "[FAIL] release manifest validation failed with $errors error(s)"
  exit 1
fi

echo "[OK] release manifest is valid: $release_id"
