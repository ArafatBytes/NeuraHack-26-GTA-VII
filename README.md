# Probaho (প্রবাহ)

**Water Loss & Leak Prioritization Command Platform** — NSUCEC NeuraHack 2026 Final, Team GTA VII.

Probaho helps a water utility's control room decide what to investigate first. It fuses DMA
metrics, pressure events, work orders and citizen reports into one ranked, explained queue,
states how confident it is, and leaves every decision with a person.

> Build status: **Phase 0** (foundation and landing page). See `IMPLEMENTATION_STATUS.md`.

## Run it

Prerequisite: Docker Desktop (or Docker Engine with the Compose plugin).

```bash
docker compose up --build
```

| What | Where |
|---|---|
| Web UI | http://localhost:8080 |
| Health check | http://localhost:8080/api/health |
| API docs | http://localhost:8080/api/docs |

Optional configuration: copy `.env.example` to `.env`. The stack runs without it.

The organizers' data pack is read from `Data_Pack/Data_Pack/` and mounted read-only into the
API container; `/api/health` reports whether it was found.

## Repository map

| Path | Contents |
|---|---|
| `IMPLEMENTATION_PLAN.md` | Analysis of the problem and data, architecture, intelligence design, phases |
| `IMPLEMENTATION_STATUS.md` | What is built, what is next, decisions made |
| `walkthroughs/` | Step-by-step test scripts with expected results, one per phase |
| `backend/` | FastAPI service, feature module and generated live history |
| `Gemma-Bhai/` | Synthetic data generator, data note and data-pack analysis (offline only) |
| `frontend/` | React + Vite app (landing page now; operator app in later phases) |
| `Data_Pack/` | Organizers' schemas, samples and scenarios (unchanged) |
| `docker-compose.yml` | The whole platform |

## Frontend development (optional)

```bash
docker compose up -d          # API + built site on :8080
cd frontend && npm install && npm run dev   # hot reload on :5173, proxies /api to :8080
```

All data is synthetic. Nothing here maps to real utility assets or customers.
