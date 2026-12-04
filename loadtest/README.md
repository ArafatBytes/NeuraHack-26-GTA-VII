# Load test

k6 (`grafana/k6`) against the prioritization API: `GET /api/queue`, plus `/api/health` and `/api/intelligence`.
Ramps 10 -> 25 -> 50 virtual users over about 90 s. Thresholds: p95 < 300 ms, errors < 1 %.

    ./loadtest/run.sh                       # against the stack on http://localhost:8080 (via host.docker.internal)
    ./loadtest/run.sh http://host.docker.internal:8101
    SMOKE=1 ./loadtest/run.sh <url>         # 10 s, 5 VUs: only checks the script works
    docker compose --profile loadtest run --rm loadtest     # inside the compose network (targets http://web)

Output: `results/summary.json` (compact numbers) and `results/REPORT.md` (method, concurrency, requests, rps, p50/p90/p95/p99, error rate).
To show the result on the Health page, copy the file: `cp loadtest/results/summary.json backend/app/data/loadtest_summary.json`
(the API serves it at `GET /api/loadtest/latest`; until then the page says "not run yet").
Run it only on the final build: it drives the live API hard.
