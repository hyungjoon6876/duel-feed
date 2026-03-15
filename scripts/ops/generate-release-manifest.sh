#!/usr/bin/env bash
set -euo pipefail

OUTPUT_PATH="${1:-infra/docker/release-manifest.json}"

if ! command -v jq >/dev/null 2>&1; then
  echo "[FAIL] jq is required" >&2
  exit 1
fi

release_id="${RELEASE_ID:-$(date -u +%Y%m%d%H%M%S)}"
generated_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

web_repo="${WEB_IMAGE_REPOSITORY:-ghcr.io/org/duel-web}"
api_repo="${API_IMAGE_REPOSITORY:-ghcr.io/org/duel-api}"
worker_repo="${WORKER_IMAGE_REPOSITORY:-ghcr.io/org/duel-worker}"

web_tag="${WEB_IMAGE_TAG:-0.0.0-dev}"
api_tag="${API_IMAGE_TAG:-0.0.0-dev}"
worker_tag="${WORKER_IMAGE_TAG:-0.0.0-dev}"

web_digest="${WEB_IMAGE_DIGEST:-sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
api_digest="${API_IMAGE_DIGEST:-sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb}"
worker_digest="${WORKER_IMAGE_DIGEST:-sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc}"

validate_digest() {
  local digest="$1"
  local field_name="$2"
  if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    echo "[FAIL] $field_name must be sha256:64hex" >&2
    exit 1
  fi
}

validate_digest "$web_digest" "WEB_IMAGE_DIGEST"
validate_digest "$api_digest" "API_IMAGE_DIGEST"
validate_digest "$worker_digest" "WORKER_IMAGE_DIGEST"

if [[ "$web_tag" == "latest" || "$api_tag" == "latest" || "$worker_tag" == "latest" ]]; then
  echo "[FAIL] image tags cannot be 'latest'" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUTPUT_PATH")"

jq -n \
  --arg releaseId "$release_id" \
  --arg generatedAt "$generated_at" \
  --arg webRepo "$web_repo" \
  --arg webTag "$web_tag" \
  --arg webDigest "$web_digest" \
  --arg apiRepo "$api_repo" \
  --arg apiTag "$api_tag" \
  --arg apiDigest "$api_digest" \
  --arg workerRepo "$worker_repo" \
  --arg workerTag "$worker_tag" \
  --arg workerDigest "$worker_digest" \
  '{
    releaseId: $releaseId,
    generatedAt: $generatedAt,
    images: {
      web: { repository: $webRepo, tag: $webTag, digest: $webDigest },
      api: { repository: $apiRepo, tag: $apiTag, digest: $apiDigest },
      worker: { repository: $workerRepo, tag: $workerTag, digest: $workerDigest }
    },
    policy: {
      requireDigest: true,
      forbidLatestTag: true
    }
  }' > "$OUTPUT_PATH"

echo "[OK] release manifest generated: $OUTPUT_PATH (releaseId=$release_id)"