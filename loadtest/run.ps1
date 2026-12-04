# Usage: .\loadtest\run.ps1 [-Base http://host.docker.internal:8080] [-Smoke]
param([string]$Base = "http://host.docker.internal:8080", [switch]$Smoke)
$dir = $PSScriptRoot
New-Item -ItemType Directory -Force "$dir\results" | Out-Null
$envs = @("-e", "BASE_URL=$Base"); if ($Smoke) { $envs += @("-e", "SMOKE=1") }
docker run --rm -v "${dir}:/loadtest" @envs grafana/k6:latest run /loadtest/queue.js
"Wrote loadtest/results/summary.json and REPORT.md. For the Health page: copy summary.json to backend/app/data/loadtest_summary.json"
