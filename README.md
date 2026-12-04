# Probaho (প্রবাহ)

**Water Loss & Leak Prioritization Command Platform** — NSUCEC NeuraHack 2026 Final, Team GTA VII.

Probaho helps a water utility's control room decide what to investigate first. It ingests imperfect
feeds (DMA metrics, pressure events, work orders, citizen reports), reads them with four distinct
intelligence roles, fuses them through one named, versioned policy layer, and shows a ranked,
explained, confidence-rated queue. **The platform recommends; people decide.** It never dispatches
crews, operates valves, changes bills or calls anything theft.

## Quick start

```bash
docker compose up --build
```

Prerequisites: Docker Desktop (Windows / macOS) or Docker Engine with the Compose plugin (Linux).
About 3 GB of free disk for the images; the first build downloads Python and Node dependencies.

| What | Where |
|---|---|
| Landing page (live data) | http://localhost:8080 |
| Operator console | http://localhost:8080/app (Command center, Data & ingest, Intelligence, Cases, Scenarios, Health, Docs) |
| Health check | http://localhost:8080/api/health |
| API docs (OpenAPI) | http://localhost:8080/api/docs |

Change the public port with `WEB_PORT` in `.env`.

## Configuration (`.env`)

Copy `.env.example` to `.env`. It is git-ignored; nothing secret is in the repository. Variable names only:

| Name | Needed for | Without it |
|---|---|---|
| `WEB_PORT` | public port of the web UI (default 8080) | 8080 |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | persistent storage (the service-role key stays on the server; the browser never sees a key) | runs from memory, reloads the Data_Pack on every restart, and the console says so |
| `OPENROUTER_API_KEY` and any variable whose name contains `openrouter` | AI brief in English and Bangla; several keys form a failover pool | template brief only, labelled as such |
| `OPENROUTER_MODEL` | first model to try for the brief | built-in list of free models |
| `PROBAHO_LLM` | `off` switches the AI brief off (demo of the template fallback) | on |

### Supabase, one time

In the Supabase dashboard open **SQL Editor → New query**, paste all of `supabase/schema.sql`, **Run**.
The script is safe to run again. Within 30 s the API notices the schema and syncs everything held in
memory; the **Reconnect** button on `/app/ingest` does it at once. Without the schema the platform keeps
working from memory.

## Load the Data_Pack

The organizers' pack lives in `Data_Pack/Data_Pack/` and is mounted read-only into the API container at
`/data/pack`.

| Way | How |
|---|---|
| Automatic | At boot the API loads Supabase if it holds data, otherwise the Data_Pack baseline plus 60 days of generated history per DMA (labelled as generated). Nothing to do |
| Reset | **Reset to baseline** button on `/app/ingest`, or `POST /api/admin/reset` |
| Upload | `/app/ingest` → "Ingest a file" (CSV, JSON, GeoJSON; entity auto-detected), or `POST /api/ingest/upload` (multipart `file`, `entity=auto`) |
| CLI | `docker compose exec api python -m app.cli ingest /data/pack/samples/invalid_ingest.csv` (also `sample invalid\|holdout`, `summary`, `rejections`, `reset`, `scenario B C`) |

How rows are coerced, validated and rejected: [`docs/INGEST.md`](docs/INGEST.md).

## Confirm it is healthy

1. `http://localhost:8080/api/health` → `"status": "ok"`, `"data_pack": {"found": true, ...}`, four roles each `"status": "ok"`, `"db"` shows `connected` or `disabled` (memory only).
2. Console top bar: green **API** dot, the **platform clock** (the latest ingested event, 2025-12-01 22:14 BST at baseline) and the database pill.
3. `/app/ingest`: nine source cards with row counts, rejection log showing the 6 rows of `invalid_ingest.csv` after you replay it with the invalid-file button.
4. `/app/intelligence`: the four-role matrix for 8 DMAs.
5. `/app/health`: role tiles, database state, live event log, request metrics, load-test card.

## Scenarios (B and C are the ones to rehearse)

The files are in `Data_Pack/Data_Pack/scenarios/` (A billing spike, B report flood, C stale pressure, D combined stress, E case closure).
Every replay goes through the same validation as an upload, is idempotent, and composes on one baseline.

| Scenario | UI (`/app/scenarios`) | API | CLI (`docker compose exec api python -m app.cli ...`) |
|---|---|---|---|
| **B** report flood, metrics stable | **Replay B** | `POST /api/scenarios/replay` with `{"ids": ["B"]}` | `scenario B` |
| **C** stale pressure feed (GUL-014 stale since 14:32Z, MDP-007 offline since 10:05Z, DHN-003 live) | **Replay C** | `{"ids": ["C"]}` | `scenario C` |
| **B + C** together, either order gives the same state | **Replay B + C together** | `{"ids": ["B", "C"]}` | `scenario B C` |
| What is applied | — | `GET /api/scenarios`, `GET /api/scenarios/state` | `scenario` (no ids lists them) |
| Reset | **Reset to baseline** | `POST /api/admin/reset` | `reset` |

Click-by-click: [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

## Tests

```bash
docker compose run --rm -e SUPABASE_URL= -e SUPABASE_SERVICE_ROLE_KEY= api pytest -q
```

Empty Supabase variables keep tests memory-only: no test calls the network. The suite covers ingest
(including the six rejection codes of `invalid_ingest.csv`), each of the four roles, fusion, the crew
optimizer, cases, scenario replay, the AI-brief validators and observability, run against the real Data_Pack.
Frontend type check and build: `cd frontend && npx tsc -b && npm run build`.

## Load test

k6 (`grafana/k6`) against the prioritization path `GET /api/queue`, plus `/api/health` and `/api/intelligence`.
It ramps 10 → 25 → 50 virtual users over about 90 s with thresholds p95 < 300 ms and errors < 1 %. Ranking is
computed once per data version and cached, so the run measures serving, not recomputation.

```bash
./loadtest/run.sh                                       # against the stack on :8080 (Windows: loadtest/run.ps1)
docker compose --profile loadtest run --rm loadtest     # inside the compose network
cp loadtest/results/summary.json backend/app/data/loadtest_summary.json   # show it on the Health page
```

Results: `loadtest/results/REPORT.md` (method, concurrency, requests, p50 / p90 / p95 / p99, error rate) and the
**Health** page load-test card (`GET /api/loadtest/latest`), which says "not run yet" until a result is copied.
Details: [`loadtest/README.md`](loadtest/README.md).

## Observability

- Structured JSON logs on stdout, one event per line (`api.started`, `ingest.*`, `db.*`, `scenario.replayed`, `case.*`, `chaos.*`, role failures), with PII redacted; the latest events on `GET /api/events` and the **Health** page.
- `GET /metrics` in Prometheus format (requests and latency per route, ingest rows accepted and rejected, role runs and failures, queue recomputes and ranker, database state, chaos flags); `GET /api/metrics/summary` for the Health page.
- `/api/health`: per-role status and latency, database state, data-pack check.
- Prometheus + Grafana, optional: `docker compose --profile observability up -d`, then Grafana on http://localhost:8080/grafana/ (served by the web container, so on a server it shares the app's domain and HTTPS) and Prometheus on http://localhost:9090 (localhost only; configuration in `monitoring/`). On a server set `GRAFANA_ROOT_URL` and `GRAFANA_ADMIN_PASSWORD` in `.env`.

## Deploy on a VPS (Ubuntu)

```bash
# 1. Docker
curl -fsSL https://get.docker.com | sudo sh && sudo usermod -aG docker $USER   # log out and in once
# 2. Code and configuration
git clone <repository-url> probaho && cd probaho
cp .env.example .env && nano .env        # Supabase keys; set WEB_PORT=80 for plain http
# 3. Start, detached; services restart automatically
docker compose up -d --build
# 4. Open the port
sudo ufw allow 80/tcp                    # or the WEB_PORT you chose; also open it in the provider's firewall
curl http://localhost/api/health
```

The mutating endpoints (reset, upload, samples, scenario replay, case actions, chaos switches) are unauthenticated, which is fine for a closed demo and
must be limited before exposing the instance to strangers (see `docs/RESPONSIBLE_DESIGN.md`).

## Repository map

| Path | Contents |
|---|---|
| `backend/app/` | FastAPI service: `ingest.py`, `store.py`, `db.py`, `features.py`, `roles/` (4 intelligence roles), `fusion.py`, `crews.py`, `cases.py`, `scenarios.py`, `explain.py` (AI brief), `observability.py`, `validation.py`, `main.py` |
| `backend/tests/` | pytest suites on the real Data_Pack |
| `backend/train/` | Offline pattern-model tournament (protocol in `common.py`); never part of the running app |
| `frontend/src/` | React + Vite landing page and the operator console (`console/`) |
| `loadtest/`, `monitoring/` | k6 script and results; Prometheus and Grafana configuration |
| `supabase/schema.sql` | Database schema, run once |
| `Data_Pack/` | Organizers' schemas, samples and scenarios (unchanged) |
| `Gemma-Bhai/` | Synthetic data generator and its note (offline) |
| `docs/` | `ARCHITECTURE.md`, `DATA_NOTE.md`, `RESPONSIBLE_DESIGN.md`, `DEMO_SCRIPT.md`, `INGEST.md`, `QUEUE_CONTRACT.md` |
| `walkthroughs/` | Per-phase test scripts with expected results |
| `IMPLEMENTATION_PLAN.md`, `IMPLEMENTATION_STATUS.md` | Design contract and live status |

## Documentation

- [Architecture and data flow](docs/ARCHITECTURE.md)
- [Data note](docs/DATA_NOTE.md) (generated data, scenarios, model protocol, assumptions, limitations)
- [Responsible-design note](docs/RESPONSIBLE_DESIGN.md) (human review boundaries, guardrails, false positives)
- [Demo script](docs/DEMO_SCRIPT.md) (5 minutes, Scenarios B and C)
- [Ingest rules](docs/INGEST.md) · [Queue contract](docs/QUEUE_CONTRACT.md)
- In the app: **Docs** page (`/app/docs`) renders these files.

All data is synthetic. Nothing here maps to real utility assets or customers.

## Frontend development (optional)

```bash
docker compose up -d                          # API + built site on :8080
cd frontend && npm install && npm run dev     # hot reload on :5173, proxies /api to :8080
```
