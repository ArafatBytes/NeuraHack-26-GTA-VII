# Load test report

Tool: grafana/k6 | Target: http://host.docker.internal:8080 | Finished: 2026-12-04T08:01:20.112Z

**Method.** ramping VUs 10 -> 25 -> 50, 90 s; each iteration GETs /api/queue, /api/health, /api/intelligence, then sleeps 200 ms.

| Measure | Value |
|---|---|
| Peak concurrency | 50 virtual users |
| Duration | 90.2 s |
| Requests | 22545 (249.8 req/s) |
| Error rate (non-2xx or failed) | 0.00 % |
| Latency p50 / p90 / p95 / p99 | 52.7 / 108 / 124.7 / 159 ms (max 243.5 ms) |

| Endpoint | p50 ms | p95 ms | p99 ms |
|---|---|---|---|
| queue | 42.9 | 106.3 | 138.3 |
| health | 70.1 | 143.4 | 174 |
| intelligence | 48.2 | 109.7 | 145.8 |

| Threshold | Result |
|---|---|
| http_req_failed: rate<0.01 | pass |
| http_req_duration{endpoint:queue}: p(95)<300 | pass |
| http_req_duration: p(95)<300 | pass |
| checks: rate>0.99 | pass |
| http_req_duration{endpoint:intelligence}: p(95)<300 | pass |
| http_req_duration{endpoint:health}: p(95)<300 | pass |
