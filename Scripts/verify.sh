#!/usr/bin/env bash
# Runs every local verification step for AppProvisionKit.
# Usage: ./Scripts/verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> Swift build"
swift build

echo "==> Swift test"
swift test

echo "==> Console typecheck"
cd "$ROOT/Console"
npm run typecheck

echo "==> Console lint"
npm run lint

echo "==> Console tests"
npm test

echo "==> Console production build"
npm run build

echo "All checks passed."
echo "Not included: live Vercel Blob verification (requires BLOB_READ_WRITE_TOKEN) and a deployed smoke test."
