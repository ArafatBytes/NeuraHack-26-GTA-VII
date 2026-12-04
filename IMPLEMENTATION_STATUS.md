# Probaho — Implementation Status

Live tracker for `IMPLEMENTATION_PLAN.md`. Updated at the end of every phase, in the same
commit as the code. **To resume work: read "Resume here" first.**

Last updated: 2026-12-04 · Phase 2 roles landed; model tournament and Phase 3 running

---

## Resume here

- **Current state:** Phase 2's four roles, validation and the Intelligence page are committed
  (53 tests). The Phase 1 adversarial review (42 confirmed findings) is fixed.
- **Running in background:** (1) the pattern-model tournament (HGB, LightGBM, XGBoost, RF/ET,
  logistic/MLP, context features, soft-vote/stacking ensembles, calibration, conformal sets,
  anomaly ensemble; protocol in `backend/train/common.py`); (2) Phase 3 (fusion + ranking,
  crews, `/api/queue`, Command Center) with sonnet builders and opus checkers, contract in
  `docs/QUEUE_CONTRACT.md`.
- **Next action:** integrate the tournament winner into `roles/temporal.py` (confidence from
  calibration, conformal set size and member disagreement), review and merge Phase 3, write the
  Phase 3 walkthrough.
- **Open from review:** PER-10 (duplicate rejection rows after a partially failed DB insert)
  needs a unique index; bundle with the next schema change.

## Phase board

| Phase | Scope | Status | Walkthrough |
|---|---|---|---|
| 0 | Scaffold, Docker Compose, `/api/health`, landing page, plan/status docs | **Done** | `walkthroughs/PHASE_0_WALKTHROUGH.md` |
| 1 | Ingest, validation, rejections, history extension, Supabase, Ingest Monitor | **Done** | `walkthroughs/PHASE_1_WALKTHROUGH.md` |
| 2 | Intelligence roles 1–4 + Intelligence page | **Roles done**; model ensemble pending | `walkthroughs/PHASE_2_WALKTHROUGH.md` |
| 3 | Fusion, ranking, crew optimizer, Command Center | In progress (workflow) | — |
| 4 | Case workflow, audit, export | Not started | — |
| 5 | Scenario replay A–E, B+C, degraded mode | Not started | — |
| 6 | Grounded explanations EN/BN via OpenRouter | Not started | — |
| 7 | Chaos panel, observability, Prometheus/Grafana | Not started | — |
| 8 | Load test, CI, docs, validation page | Not started | — |
| 9 | Contabo VPS deploy, demo rehearsal | Not started | — |

## What exists now

| Area | Detail |
|---|---|
| Run command | `docker compose up --build` → http://localhost:8080 (landing) and http://localhost:8080/app/ingest (console) |
| Services | `web` (nginx: serves the SPA, proxies `/api`) · `api` (FastAPI, single process, v0.2.0, phase 1) |
| Ingest | `backend/app/ingest.py`: coercions driven by the organizers' schema field types, JSON Schema 2020-12 validation against `Data_Pack/schemas`, DMA reference checks, rejection codes, warnings, PII-redacted previews, ground truth split off. Documented in `docs/INGEST.md` |
| State | `backend/app/store.py`: in-memory working copy; Supabase system of record with write-through, load on boot, reset via `probaho_reset()`, bulk sync after the schema appears or after an outage; background DB check every 30 s; platform clock |
| Database | `supabase/schema.sql`: 12 tables, foreign keys, check constraints mirroring the schemas, RLS on with no policies (anon sees nothing), explicit `service_role` grants, `probaho_reset()` callable by `service_role` only |
| API | `GET /api/health` · `/api/ingest/summary` · `/api/ingest/batches` · `/api/ingest/rejections` · `POST /api/ingest/upload` · `POST /api/ingest/samples/{invalid,holdout}` · `POST /api/admin/reset` · `POST /api/admin/db/reconnect` · `GET /api/dmas` · `/api/dmas/{id}/metrics` · `/api/data/{entity}` · `/api/overview` · `/api/docs` |
| `/api/overview` | Per-DMA facts computed from ingested rows at the platform clock: night flow vs own baseline (via `features.py`), recent apparent loss, flagged rows, reports in 6 h and explicit duplicates, open work orders and their age, latest pressure event, distance to critical sites, available crews. Feeds the landing page and the hero |
| CLI | `docker compose exec api python -m app.cli ingest|sample|summary|rejections|reset` (talks to the running API) |
| Tests | `backend/tests/test_ingest.py`, 10 tests on the real Data_Pack: `docker compose run --rm -e SUPABASE_URL= api pytest -q` |
| Console | `/app/ingest` "Data & ingest": stat tiles, 9 source cards with provenance bars, history explorer (chart with crosshair, keyboard and table view), rejection log, data quirks with counts, file upload with entity auto-detect, holdout self-test, DMA geometry tiles, batch log, Supabase banner with Reconnect |
| Landing page | Same design as Phase 0, now **every figure is live from the API**: hero DMA tags and which DMAs are highlighted (night flow vs own baseline ≥ +10% amber, ≥ +40% red), stat counts, all four signal cards, and the evidence card (EN and বাংলা). "Open console" button in the navbar |
| Live history | `backend/app/data/live_history.csv`: 60 generated normal days per DMA (`generated_v1`), loaded at boot before the organizer rows |
| Features | `backend/app/features.py` (team): per-DMA baselines and 13 features, shared by the app and the offline generator |
| Data generator | `Gemma-Bhai/generate_data.py` (team): rebuilds the live history and offline corpora, 12 checks. Method in `Gemma-Bhai/DATA_NOTE.md` |
| Theme / type | Light by default with a dark toggle; Bricolage Grotesque, Plus Jakarta Sans, JetBrains Mono, Instrument Serif italic, Anek Bangla, self-hosted. Chart provenance colours validated with the dataviz palette validator in both themes |
| Config | `.env.example` lists every variable; `.env` is git-ignored; nothing secret in the repo |

## Verified in Phase 1

- Team generator run inside the API image (pinned numpy 2.5.5 / pandas 3.1.2): 12/12 checks
  pass in 14 s and `live_history.csv` is reproduced byte-for-byte.
- `features.py` on generated history + organizer rows: GUL-014 +17.9 % on 1 Dec (the brief's
  "+18 %"), MDP-007 +55 %, DHN-003 30 Nov metered +37 % with flat inflow and negative loss.
- 10/10 ingest tests pass, including all six `invalid_ingest.csv` rejections with the exact
  codes, holdout completion, upload auto-detect, unreadable upload, PII redaction.
- Supabase path tested end to end against a local stand-in (Postgres 16 + PostgREST + a
  `/rest/v1` gateway, Supabase's API roles): schema missing → memory mode; `schema.sql`
  applies twice cleanly; Reconnect syncs 543 rows; write-through of rejections and holdout
  rows; restart reloads identical metrics, rejections, batches (same order), summary and clock;
  reset empties and refills; repeated sync never duplicates rejections; the anon role reads
  nothing and cannot call `probaho_reset`; grants work on a project without default privileges.
- Real Supabase project: reachable; after the team's first `schema.sql` run it answered 403
  "permission denied for table" for `service_role` (newer projects no longer grant privileges
  to new tables automatically). The script now grants them; the API reports this state as
  "schema_missing" with a clear message until the script is re-run.
- Browser checks on the production build (1440×900 and 390×844, both themes): console page
  width exactly the viewport, no console errors, replay of `invalid_ingest.csv` shows 6/6
  rejected, holdout adds estimated rows, chart axis encloses negative values, mobile header fits.
- Placeholder audit: landing page and console carry no hard-coded figures; every number is
  fetched from the API (grep of the frontend for numeric facts finds none).

## Decisions log

| Date | Decision | Reason |
|---|---|---|
| 2026-12-04 | Product name **Probaho** (প্রবাহ, "flow") | Short, Bangla, on-theme |
| 2026-12-04 | Single FastAPI process, roles as guarded modules | Clear demonstrable behaviour over infrastructure |
| 2026-12-04 | In-memory working copy + Supabase write-through | Fast ranking path; keeps serving if the venue network drops |
| 2026-12-04 | Platform replay clock = latest ingested event time | Data is dated 2025; wall-clock staleness would be meaningless |
| 2026-12-04 | LLM = OpenRouter `google/gemma-4-31b-it:free` with fallbacks, never on the ranking path | Free, multilingual |
| 2026-12-04 | Commits pushed straight to `main`, sole author, no co-author trailer | Team instruction |
| 2026-12-04 | **Light theme is the default**, dark is a toggle | Team instruction |
| 2026-12-04 | **No placeholder data anywhere**: only Data_Pack rows, labelled generated history, or live computations; otherwise "not available" | Team instruction; enforced in Phase 1 by `/api/overview` |
| 2026-12-04 | Design: vivid, colourful, Bangladesh-contextual; Bricolage Grotesque + Plus Jakarta Sans + JetBrains Mono | Team found the minimal look "blunt" |
| 2026-12-04 | OpenRouter key pool from every `.env` variable whose name contains `openrouter` | Two free-tier keys, each with its own daily cap |
| 2026-12-04 | Live history is normal-only; labelled events live in an offline corpus; baselines end 8 days before the scored day | Team design (merged from `develop`); a leak cannot become its own baseline |
| 2026-12-04 | Ingest coercions derived from the organizers' schema field types, not per-entity code | One rule set for all eight entities; matches the schemas exactly |
| 2026-12-04 | Metric key `(dma_id, ts, obs_kind)` | Scenario B's 18:00Z point-in-time check must not overwrite the day's row; Scenario C flag-only overlays get their own kind |
| 2026-12-04 | Holdout rows completed from the last known row and flagged `estimated` | The file lacks required fields; the brief asks to supply them for a documented test |
| 2026-12-04 | Landing evidence card shows no confidence value until the fusion layer computes one | No placeholder data; the stale toggle is labelled a simulation of rule F6 |

## Open items for the team

1. **Re-run the latest `supabase/schema.sql`** in the Supabase SQL editor (safe to run again).
   It adds the `service_role` grants and a `seq` column. Within 30 s the API notices and syncs
   everything; or press Reconnect on `/app/ingest`.
2. Contabo VPS IP + SSH key (Phase 9).
3. Optional: a one-time $10 OpenRouter top-up raises one key's free-model cap to 1000 requests/day.

## Known limitations right now

- No intelligence, ranking, cases or scenario replay yet (Phases 2–5). The console has one page.
- Reports are tied to DMAs only by `dma_id_hint`; landmark matching and similarity dedup come
  with the citizen-report role (Phase 2). The landing card says "after explicit duplicates".
- The mutating endpoints (reset, upload, samples) are unauthenticated: fine for a local demo,
  to be limited before the public VPS deploy (Phase 9).
- In the 3D hero, DMA ids, positions, highlight levels and tags are data; buildings, traffic,
  river and the routes of the mains are illustration (the pack has no network topology).
- No authentication; roles will be a switcher (the brief allows simplified roles).
