#!/usr/bin/env bash
# Usage: loadtest/run.sh [base_url]   (default http://host.docker.internal:8080, the web container's published port)
# SMOKE=1 loadtest/run.sh http://host.docker.internal:8101   -> 10 s script check
set -euo pipefail
cd "$(dirname "$0")"
BASE="${1:-http://host.docker.internal:8080}"
mkdir -p results
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W 2>/dev/null || pwd):/loadtest" \
  -e BASE_URL="$BASE" ${SMOKE:+-e SMOKE=1} grafana/k6:latest run /loadtest/queue.js
echo "Wrote loadtest/results/summary.json and REPORT.md. For the Health page: cp loadtest/results/summary.json backend/app/data/loadtest_summary.json"
