# Probaho — Implementation Status

Live tracker for `IMPLEMENTATION_PLAN.md`. Updated at the end of every phase, in the same
commit as the code. **To resume work: read "Resume here" first.**

Last updated: 2026-12-04 · after Phase 0

---

## Resume here

- **Current state:** Phase 0 complete and pushed. Waiting for team approval of the plan and
  the landing page before starting Phase 1.
- **Next action:** Phase 1 — Supabase schema, ingest + validation + rejection log, history
  generator, platform clock, Ingest Monitor page (plan §4 and §9).
- **Blocked on:** nothing for Phase 1 to start. Supabase keys are wanted during Phase 1
  (without them the platform runs memory-only and says so).

## Phase board

| Phase | Scope | Status | Walkthrough |
|---|---|---|---|
| 0 | Scaffold, Docker Compose, `/api/health`, landing page, plan/status docs | **Done** | `walkthroughs/PHASE_0_WALKTHROUGH.md` |
| 1 | Ingest, validation, rejections, history extension, Supabase, Ingest Monitor | Not started | — |
| 2 | Intelligence roles 1–4 + Intelligence page | Not started | — |
| 3 | Fusion, ranking, crew optimizer, Command Center | Not started | — |
| 4 | Case workflow, audit, export | Not started | — |
| 5 | Scenario replay A–E, B+C, degraded mode | Not started | — |
| 6 | Grounded explanations EN/BN via OpenRouter | Not started | — |
| 7 | Chaos panel, observability, Prometheus/Grafana | Not started | — |
| 8 | Load test, CI, docs, validation page | Not started | — |
| 9 | Contabo VPS deploy, demo rehearsal | Not started | — |

## What exists now (Phase 0)

| Area | Detail |
|---|---|
| Run command | `docker compose up --build` → http://localhost:8080 |
| Services | `web` (nginx: serves the SPA, proxies `/api`) · `api` (FastAPI, single process) |
| API | `GET /api/health` (status, version, phase, uptime, data-pack counts read from disk) · `GET /api/docs` |
| Data pack | Mounted read-only into the API at `/data/pack` from `Data_Pack/Data_Pack/` (organizers' files untouched) |
| Frontend | Vite + React 19 + TypeScript + Tailwind 4; react-three-fiber hero; fonts self-hosted |
| Landing page | 3D DMA network hero (8 DMAs at real centroids, 2 flagged), signals, 4 roles + fusion, interactive queue-item preview (live/stale feed, EN/বাংলা), scenarios A–E, case workflow, live system-status panel |
| Config | `.env.example` lists every variable; `.env` is git-ignored; nothing secret in the repo |

## Verified in Phase 0

- `docker compose up --build -d` builds both images; `api` reports healthy; `web` starts after it.
- `GET http://localhost:8080/api/health` → `status: ok`, `data_pack: {found: true, dmas: 8, scenarios: 5, schemas: 10}`.
- Frontend `tsc` + production build pass with no errors.
- Landing page checked in a real browser (Playwright, production Docker build) at 1440×900 and
  390×844: no console errors, no failed requests, no horizontal overflow, all four fonts loaded.
- Interactions exercised: Feed live/stale toggle, বাংলা toggle, hover tag on `DMA-DHN-003`.
- Not exercised by automation: step 6 of the walkthrough (stopping the API to see the red
  "API unreachable" state) — left for the manual walkthrough.

## Decisions log

| Date | Decision | Reason |
|---|---|---|
| 2026-12-04 | Product name **Probaho** (প্রবাহ, "flow") | Short, Bangla, on-theme. One constant to change if the team prefers another. |
| 2026-12-04 | Single FastAPI process, roles as guarded modules | Clear demonstrable behaviour over infrastructure; fewer things to fail in 7 hours |
| 2026-12-04 | In-memory working copy + Supabase write-through | Fast ranking path, survives venue network loss as read-only snapshot |
| 2026-12-04 | Platform replay clock = latest ingested event time | Data is dated 2025; wall-clock staleness would be meaningless |
| 2026-12-04 | LLM = OpenRouter `google/gemma-4-31b-it:free` with fallbacks, never on the ranking path | Free, multilingual; free tier is 20 req/min, 50 req/day (1000/day with ≥ $10 lifetime credit) |
| 2026-12-04 | Commits pushed straight to `main`, sole author, no co-author trailer | Team instruction |

## Open items for the team

1. Approve (or rename) the product name "Probaho".
2. Supabase project URL + service-role key in `.env` (Phase 1).
3. OpenRouter API key in `.env` (Phase 6). A one-time $10 top-up raises the free-model cap from 50 to 1000 requests/day — recommended before demo day.
4. Contabo VPS IP + SSH key (Phase 9).

## Known limitations right now

- Only the landing page exists; "Command Center" and all intelligence are planned, not built.
- The queue-item preview on the landing page is a static preview using data-pack values; the
  confidence labels in it are illustrative until the fusion layer (Phase 3) produces real ones.
- No authentication. Planned as a role switcher only (statement allows simplified roles).
