# Phase 7 walkthrough: health, chaos panel, observability

What was built:
- **The Health & resilience page:** service tiles, role tiles, a chaos panel, an event log,
  request metrics and the load-test card.
- **Request metrics middleware** with Prometheus `/metrics`, `/api/events` (the redacted event
  ring buffer) and `/api/metrics/summary`.
- **Chaos endpoints:** `/api/admin/chaos`, `/api/admin/chaos/db`, and role on/off.
- **Optional Prometheus + Grafana:** `docker compose --profile observability up -d`.

The walkthrough takes about 15 minutes.

## 1. Health page

Console → **Health** (http://localhost:8080/app/health).

| Expect | |
|---|---|
| Title "When something breaks, the platform says so and keeps going." | ☐ |
| Tiles: API v0.5.0 (uptime, state version); Database (Supabase connected, or memory only); Ingest (543 rows at baseline, rejected count, feed status); Ranker "Fusion ranker", policy fusion-1.0 | ☐ |
| Four role tiles, all OK, with versions (temporal v2.0.0) and run times | ☐ |

## 2. Take a role offline

Chaos panel → **Take a role offline** → Temporal / NRW anomaly.

| Expect | |
|---|---|
| The temporal tile turns red, and the ranker tile shows **Fallback ranker** | ☐ |
| The result line reads the real queue back: fallback, every row needs review | ☐ |
| Command center: red banner "Degraded mode: fallback ranker in use", all 8 need review, confidence 0.30, no crews | ☐ |
| Restore it → normal ranking returns | ☐ |
| Take **Hydraulic** offline → fusion continues, **F8** on every item, confidence ≤ 0.60, every row review required and no crew suggested (JTR-002's pressure disagreement can no longer be seen), GUL-014 still #1; restore | ☐ |

## 3. Database outage

**Simulate a database outage**.

| Expect | |
|---|---|
| The database tile reads "Supabase unreachable: running from memory", and health turns degraded | ☐ |
| Send the invalid file on Data & ingest: 6 of 6 rows rejected, kept in memory as pending | ☐ |
| Switch it off: "Database is connected; held rows were synced automatically." Cases opened during the outage are written too | ☐ |

Without Supabase configured, the page says the platform is already memory-only. ☐

## 4. Events and metrics

| Expect | |
|---|---|
| Event log: newest first; filter `chaos` shows your toggles; `fusion` shows `fusion.queue` (top 3, review count) and one `fusion.decision` per DMA | ☐ |
| Request metrics: per-route counts and latency; per-minute bars | ☐ |
| http://localhost:8080/metrics → Prometheus text (`probaho_http_requests_total`, role-run, queue-recompute, chaos and database gauges) | ☐ |

## 5. Grafana (optional)

`docker compose --profile observability up -d`, then open http://localhost:3000. The provisioned
"Probaho API" dashboard shows request rate, latency and queue recomputes. ☐

**Update 2026-12-04:** Grafana now opens at http://localhost:8080/grafana/, on the same address
as the app, so after the server deploy it is at the app's own domain followed by `/grafana`. No
second domain is needed.

| What to look at | Expected | ✓ |
|---|---|---|
| Open `/grafana/` with Grafana on | The "Probaho API" dashboard is listed and opens without logging in (view only) | ☐ |
| Open `/grafana/` with Grafana off | A short "Grafana is not running" message; the rest of the app works as normal | ☐ |
| Log in to Grafana as admin with the old default password | Refused; only the password set for the server works | ☐ |

Checked on 2026-12-04: all three behave as described. Prometheus's live reading of the app
showed it as up, and Grafana's and Prometheus's own ports answer only on the machine itself.

Tests: `pytest -q tests/test_observability.py` → all pass. ☐
