# Probaho (প্রবাহ)

**Water Loss & Leak Prioritization Command Platform** — NSUCEC NeuraHack 2026 Final, Team GTA VII.

Probaho helps a water utility's control room decide what to investigate first. It fuses DMA
metrics, pressure events, work orders and citizen reports into one ranked, explained queue,
states how confident it is, and leaves every decision with a person.

> Build status: **Phase 1** (data ingest and the Ingest Monitor). See `IMPLEMENTATION_STATUS.md`.

## Run it

Prerequisite: Docker Desktop (or Docker Engine with the Compose plugin).

```bash
docker compose up --build
```

| What | Where |
|---|---|
| Web UI | http://localhost:8080 |
| Operator console | http://localhost:8080/app/ingest |
| Health check | http://localhost:8080/api/health |
| API docs | http://localhost:8080/api/docs |

Configuration: copy `.env.example` to `.env` and fill in the Supabase URL and service-role key.
The stack also runs without them, from memory, and says so in the console.

**Database (once):** in the Supabase dashboard open SQL Editor → New query, paste the whole of
`supabase/schema.sql`, Run. The script is safe to run again. Without it the platform runs from
memory and reloads the Data_Pack on every restart.

**Tests:** `docker compose run --rm -e SUPABASE_URL= api pytest -q`

**CLI ingest:** `docker compose exec api python -m app.cli ingest /data/pack/samples/invalid_ingest.csv`
(also `sample invalid|holdout`, `summary`, `rejections`, `reset`). How ingest works: `docs/INGEST.md`.

The organizers' data pack is read from `Data_Pack/Data_Pack/` and mounted read-only into the
API container; `/api/health` reports whether it was found.

## Repository map

| Path | Contents |
|---|---|
| `IMPLEMENTATION_PLAN.md` | Analysis of the problem and data, architecture, intelligence design, phases |
| `IMPLEMENTATION_STATUS.md` | What is built, what is next, decisions made |
| `walkthroughs/` | Step-by-step test scripts with expected results, one per phase |
| `docs/` | Ingest rules and other technical notes |
| `supabase/schema.sql` | Database schema, run once in the Supabase SQL editor |
| `backend/` | FastAPI service, feature module and generated live history |
| `Gemma-Bhai/` | Synthetic data generator, data note and data-pack analysis (offline only) |
| `frontend/` | React + Vite app: landing page and the operator console (`/app`) |
| `Data_Pack/` | Organizers' schemas, samples and scenarios (unchanged) |
| `docker-compose.yml` | The whole platform |

## Frontend development (optional)

```bash
docker compose up -d          # API + built site on :8080
cd frontend && npm install && npm run dev   # hot reload on :5173, proxies /api to :8080
```

All data is synthetic. Nothing here maps to real utility assets or customers.
