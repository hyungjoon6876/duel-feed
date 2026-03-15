#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../packages/db"
echo "[migrate] Checking migration status..."
npx prisma migrate status
echo "[migrate] Deploying migrations..."
npx prisma migrate deploy
echo "[migrate] Done."
