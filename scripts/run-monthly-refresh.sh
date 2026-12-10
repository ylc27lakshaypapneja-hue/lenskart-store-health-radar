#!/usr/bin/env bash
set -euo pipefail

# Standalone monthly refresh pipeline for Lenskart Store Health Radar.
# Pulls fresh dated snapshots into /data/snapshots/ and rebuilds /data/dashboard-data.json.
# Requires Node.js 20+ and .env with GOOGLE_PLACES_API_KEY (and optional GEMINI_API_KEY).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "${REPO_ROOT}"

export SNAPSHOT_DATE="${SNAPSHOT_DATE:-$(date -u +%Y-%m-%d)}"
echo "=== Lenskart Store Health Radar — Monthly Snapshot (${SNAPSHOT_DATE}) ==="

node scripts/1-scrape-stores.mjs
node --env-file=.env scripts/2-fetch-google-reviews.mjs
node --env-file=.env scripts/3-tag-and-compute.mjs
node scripts/4-verify-privacy-and-data.mjs

echo "=== Snapshot ${SNAPSHOT_DATE} complete. Commit /data and push to deploy to GitHub Pages. ==="
