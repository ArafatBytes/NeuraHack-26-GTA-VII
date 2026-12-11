# Probaho — Implementation Status

Live tracker for `IMPLEMENTATION_PLAN.md`. Updated at the end of every phase, in the same
commit as the code. **To resume work: read "Resume here" first.**

Last updated: 2026-12-12 · **Champion, NSUCEC NeuraHack 2026** · Phases 0–8 on `main` (183 tests); Signal Atlas served at `/atlas/`; README with recorded demos

---

## Resume here

- **Current state:** Phases 0–8 are on `main` (API v0.5.0, 183 tests): ingest, four roles with
  the `pattern_v2` ensemble, fusion and ranking, crews, Command Center, cases and audit, scenario
  replay A–E and B+C, grounded EN/BN briefs, Health page with chaos toggles, Prometheus metrics,
  k6 load test, docs. The team re-ran `supabase/schema.sql`; the API loads cases from Supabase.
- **Result:** Team GTA VII won NSUCEC NeuraHack 2026 (Champion).
- **Signal Atlas:** the pipeline simulator is part of the app at `/atlas/` (static files in
  `frontend/public/atlas/`, snapshot computed from `main` by `scripts/export_atlas_snapshot.py`),
  linked from the console page bar, the console search and the homepage. Walkthrough:
  `walkthroughs/SIGNAL_ATLAS_WALKTHROUGH.md`.
- **Next action:** on the server, `git pull && docker compose up -d --build` to publish the atlas;
  optionally a CI workflow.
- **Open from review:** none. The six frontend fixes from the post-merge review (NRW analyst as a
  case owner, reset confirm on Scenarios, brief panel reset on new evidence, data-driven load-test
  and role-count text) landed with the console redesign.
- **To see the redesign:** `docker compose up -d --build api web`, then follow
  `walkthroughs/FRONTEND_POLISH_WALKTHROUGH.md`.

## Phase board

| Phase | Scope | Status | Walkthrough |
|---|---|---|---|
| 0 | Scaffold, Docker Compose, `/api/health`, landing page, plan/status docs | **Done** | `walkthroughs/PHASE_0_WALKTHROUGH.md` |
| 1 | Ingest, validation, rejections, history extension, Supabase, Ingest Monitor | **Done** | `walkthroughs/PHASE_1_WALKTHROUGH.md` |
| 2 | Intelligence roles 1–4 + Intelligence page | **Done** (pattern_v2 landed with Phase 3) | `walkthroughs/PHASE_2_WALKTHROUGH.md` |
| 3 | Fusion, ranking, crew optimizer, Command Center | **Done** | `walkthroughs/PHASE_3_WALKTHROUGH.md` |
| 4 | Case workflow, audit, export | **Done** | `walkthroughs/PHASE_4_WALKTHROUGH.md` |
| 5 | Scenario replay A–E, B+C, degraded mode | **Done** | `walkthroughs/PHASE_5_WALKTHROUGH.md` |
| 6 | Grounded explanations EN/BN via OpenRouter | **Done** | `walkthroughs/PHASE_6_WALKTHROUGH.md` |
| 7 | Chaos panel, observability, Prometheus/Grafana | **Done** | `walkthroughs/PHASE_7_WALKTHROUGH.md` |
| 8 | Load test, docs, validation page (no CI workflow yet) | **Done** | `walkthroughs/PHASE_8_WALKTHROUGH.md` |
| 9 | Contabo VPS deploy, demo rehearsal | In progress: Grafana served at `/grafana/` through the web container | `walkthroughs/PHASE_7_WALKTHROUGH.md` §5 |
| 10 | Signal Atlas in the app, README with recorded demos, analysis charts | **Done** | `walkthroughs/SIGNAL_ATLAS_WALKTHROUGH.md` |

## What exists now

| Area | Detail |
|---|---|
| Run command | `docker compose up --build` → http://localhost:8080 (landing) and http://localhost:8080/app/ingest (console) |
| Services | `web` (nginx: serves the SPA, proxies `/api`) · `api` (FastAPI, single process, v0.5.0, phase 8) |
| Ingest | `backend/app/ingest.py`: coercions driven by the organizers' schema field types, JSON Schema 2020-12 validation against `Data_Pack/schemas`, DMA reference checks, rejection codes, warnings, PII-redacted previews, ground truth split off. Documented in `docs/INGEST.md` |
| State | `backend/app/store.py`: in-memory working copy; Supabase system of record with write-through, load on boot, reset via `probaho_reset()`, bulk sync after the schema appears or after an outage; background DB check every 30 s; platform clock |
| Database | `supabase/schema.sql`: 12 tables, foreign keys, check constraints mirroring the schemas, RLS on with no policies (anon sees nothing), explicit `service_role` grants, `probaho_reset()` callable by `service_role` only |
| API | `GET /api/health` · `/api/ingest/summary` · `/api/ingest/batches` · `/api/ingest/rejections` · `POST /api/ingest/upload` · `POST /api/ingest/samples/{invalid,holdout}` · `POST /api/admin/reset` · `POST /api/admin/db/reconnect` · `GET /api/dmas` · `/api/dmas/{id}/metrics` · `/api/data/{entity}` · `/api/overview` · `/api/docs` |
| `/api/overview` | Per-DMA facts computed from ingested rows at the platform clock: night flow vs own baseline (via `features.py`), recent apparent loss, flagged rows, reports in 6 h and explicit duplicates, open work orders and their age, latest pressure event, distance to critical sites, available crews. Feeds the landing page and the hero |
| CLI | `docker compose exec api python -m app.cli ingest|sample|summary|rejections|reset` (talks to the running API) |
| Tests | 113 tests on the real Data_Pack (ingest, the four roles, fusion, crews, queue): `docker compose run --rm -e SUPABASE_URL= api pytest -q` |
| Console | `/app/ingest` "Data & ingest": stat tiles, 9 source cards with provenance bars, history explorer (chart with crosshair, keyboard and table view), rejection log, data quirks with counts, file upload with entity auto-detect, holdout self-test, DMA geometry tiles, batch log, Supabase banner with Reconnect |
| Landing page | Same design as Phase 0, now **every figure is live from the API**: hero DMA tags and which DMAs are highlighted (night flow vs own baseline ≥ +10% amber, ≥ +40% red), stat counts, all four signal cards, and the evidence card (EN and বাংলা). "Open console" button in the navbar |
| Live history | `backend/app/data/live_history.csv`: 60 generated normal days per DMA (`generated_v1`), loaded at boot before the organizer rows |
| Features | `backend/app/features.py` (team): per-DMA baselines and 13 features, shared by the app and the offline generator |
| Data generator | `Gemma-Bhai/generate_data.py` (team): rebuilds the live history and offline corpora, 12 checks. Method in `Gemma-Bhai/DATA_NOTE.md` |
| Fusion | `backend/app/fusion.py`, policy `fusion-1.0`: rules F1–F12 (corroborated loss, billing artifact, demand split, stale/offline feed caps, role-down caps, report-only review, …); four explicit factors (risk .40, impact .25, urgency .20, corroboration .15); priority = raw × (0.6 + 0.4 × confidence); hypotheses, disagreements, caveats, human decisions and the brief's evidence card per DMA; fallback ranker when the model role is down. Contract: `docs/QUEUE_CONTRACT.md` |
| Crews | `backend/app/crews.py`: Hungarian assignment (scipy `linear_sum_assignment`) over crew job slots, shift windows, crew type vs next step, home zone; suggestions only, with reasons for every exclusion |
| Queue API | `GET /api/queue`, `/api/queue/{dma_id}`; chaos toggles `GET /api/admin/roles`, `POST /api/admin/roles/{name}/disable|enable`; health carries `policy_version`, `ranker`, `global_ingest_status`. Cached per (store, state version, disabled roles): ~1.4 ms median, 3.3 ms p95 from cache |
| Command Center | `/app/command`, the console's first page: ranked queue (cards or table), 3D map of the DMAs (react-three-fiber), case detail (evidence card, policy trace, alternatives, disagreements, human decisions, factor breakdown, crew suggestion, four role readings), crew plan, degraded banner |
| Pattern model | `pattern_v2` (`backend/app/ensemble.py`, `features_extra.py`): equal-weight vote of ExtraTrees, XGBoost and a spline logistic regression over 13 base + 13 causal context features, temperature 0.8712, class-conditional split-conformal 90% sets, member disagreement in the confidence. `anomaly_v2`: IsolationForest, LOF, MCD, robust z, CUSUM as rank percentiles. Tournament: `backend/train/t_*.py`, results in `backend/train/LEADERBOARD.md` |
| Console shell and shared UI | `frontend/src/console/Console.tsx`: floating navbar in the homepage style, one status button (Live / Degraded / Offline with the platform time), page and DMA search on `Ctrl K`, bottom tab bar under 1024 px, each page loaded as its own chunk behind an error boundary. `frontend/src/console/ui.tsx`: PageHeader, Panel, StatTile, Button, Segmented, Badge, EmptyState, Skeleton, ErrorNote, AnimatedNumber, toasts; every page uses them. Selections live in the URL (`?dma=`, `?tab=`, `?case=`, `?doc=`) |
| Theme / type | Light by default with a dark toggle; Bricolage Grotesque, Plus Jakarta Sans, JetBrains Mono, Instrument Serif italic, Anek Bangla, self-hosted. Chart provenance colours validated with the dataviz palette validator in both themes |
| Config | `.env.example` lists every variable; `.env` is git-ignored; nothing secret in the repo |

## Verified in the frontend polish

- All eight pages rebuilt on the shared components by one agent per page, then checked together:
  TypeScript clean, oxlint 0 errors, production build passes, pages split into separate chunks.
- Browser, against an in-memory API: every console page at 1440 light, 1440 dark and 390 light
  with page width equal to the viewport and no console errors.
- Flows run on the combined build: open a case from Cases (card appears in Open, the Command
  center shows the active case); replay B (applied badge, before and after list, review required
  1 to 2, DHN-003 70% to 41%); replay `invalid_ingest.csv` (6 rejections logged); a role switch on
  Health turns the top-bar status to Degraded and Restore everything returns it to Live;
  `Ctrl K` then a DMA id opens the Command center on that DMA; the phone tab bar navigates.
- Wording: no dash used as punctuation in the UI; the API's next-step labels and report caveats
  use a colon (182 backend tests passed with that change before the review fixes were added).
- Not yet checked by hand: drag and drop of a real file onto the upload box, the Supabase
  reconnect buttons (the test API ran without a database), the 768 px width, and keyboard-only
  use of every page.

## Verified in Phases 4–8

- Integrated API: routers for cases, scenarios, explain and observability mounted; cases load on
  start, reset with the store and flush after an outage. 182 tests pass in the rebuilt image.
- Scenarios on the real queue with pattern_v2: B → DHN-003 #4, 0.41, F2 + F11, no crew;
  C → GUL-014 0.37 and MDP-007 0.37, both frozen and review-required, no crew, ingest degraded;
  B+C = C+B; A → JTR-002 data artifact (F3), meter/billing review; D → MDP-007 demand plus loss,
  no crew before the 08:00 BST day shift (stated in the plan); E → GUL-014 #1 → #3 with F10.
- Chaos: temporal down → fallback (all review, 0.30); hydraulic down → F8, confidence ≤ 0.60, every row review required.
- k6, 50 virtual users, 90 s, through nginx: 22,545 requests, 0.00% errors, p50 52.7 ms,
  p95 124.7 ms, p99 159 ms; `/api/queue` p95 106 ms. Every threshold passes.
- Browser: all 8 pages at 1440×900 light and 390×844 dark, no console errors, page width equals
  the viewport; the header fits 7 pages at 1440.
- Real Supabase: after the team re-ran `schema.sql`, the API restarts with "schema installed; reads
  and writes work", loads from Supabase and reads the `cases` tables with no errors.
- Opus checkers reviewed each track (cases, scenarios, explain, observe, docs) after its sonnet
  builder; their fixes are in.
- Post-merge review of a clean clone (reproduced by independent skeptics), fixed:
  case numbering waits until the stored cases are read (503 instead of overwriting CASE-0001
  after a boot outage); case writes wait for an owed reset; `sync_all` no longer holds the store
  lock while it talks to Supabase (health stays responsive); rejection rows are inserted with
  `on_conflict … ignore-duplicates`, so a retried resync cannot stall on a 409; F8 (a role down)
  now requires review on every row, so losing the hydraulic role can no longer clear JTR-002's
  review or raise its confidence; reset also clears the chaos switches; the database chaos
  switch flushes held case writes; Prometheus method labels are whitelisted; nginx proxies
  `/metrics` and waits 200 s for a brief; `/api/explain/status` reports `llm_enabled` false when
  no key is found. 183 tests pass.

## Verified in Phase 3

- Tournament: 15 members, 36 ensemble configurations, one protocol (`backend/train/common.py`):
  train/val/test from the team generator (seed 42), shifted_A for selection, shifted_B (seed 7)
  reported only. Leakage and determinism checks passed. Winner `vote_eq:top3`: test macro-F1 0.960,
  shifted_B 0.877 (v1 0.808), shifted_B false alarms 0.37% (v1 2.42%), ECE 0.009, 90% conformal
  coverage 0.953 with mean set size 1.03, member-disagreement AUROC 0.75 for errors.
- Organizer tags: 4 of 5 called; the 90% set contains all 5. The miss is MDP-007 on 29 Nov
  (`heat_demand_surge`, metered and inflow +7%): the model says normal 77%, demand surge 23%.
- Baseline queue: GUL-014 #1 (priority 0.79, confidence 0.85, F1, acoustic survey), MDP-007 #2
  (F5 demand/loss split + F1), JTR-002 #3 needs review (F11, remote verification). CREW-N1 gets
  GUL-014 then MDP-007; the rest are excluded with reasons.
- Chaos: temporal down → fallback ranker, all 8 need review, confidence ≤ 0.40; reports down →
  fusion with F8, confidence capped at 0.60. A crew-planner or fusion exception never takes the
  queue down (tests).
- Opus checkers reviewed fusion, crews, the integration and the UI (1440 and 390 wide, both
  themes, Bangla card, palette validator) after each sonnet builder.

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
| 2026-12-12 | Atlas network view: full cards cover at most 42 % of the pane (was 75 %), cards glide to their de-overlapped spot, chips stay chips across a scenario change | The view shook (cards jumped up to 177 px between frames) and, after any scenario switch, drew about 60 full cards at once. Now 11 full cards and at most 1 px of movement per frame |
| 2026-12-12 | Signal Atlas ships as static files under `frontend/public/atlas/`, not as a console route | It was built framework-free and works without the API; nginx serves it as is, so the simulator stays up even when the API is down |
| 2026-12-12 | README demo block sits between `showcase` markers and the Docs page drops it | GitHub readers get recordings; inside the app the same file stays a setup guide |
| 2026-12-12 | `absolute_redirect off` in nginx | `/atlas` and `/grafana` redirected to port 80 and lost the public port |
| 2026-12-04 | Product name **Probaho** (প্রবাহ, "flow") | Short, Bangla, on-theme |
| 2026-12-04 | Single FastAPI process, roles as guarded modules | Clear demonstrable behaviour over infrastructure |
| 2026-12-04 | In-memory working copy + Supabase write-through | Fast ranking path; keeps serving if the venue network drops |
| 2026-12-04 | Platform replay clock = latest ingested event time | Data is dated 2025; wall-clock staleness would be meaningless |
| 2026-12-04 | LLM = OpenRouter `google/gemma-4-31b-it:free` with fallbacks, never on the ranking path | Free, multilingual |
| 2026-12-04 | Commits pushed to `main` as the sole author, no co-author trailer; larger batches go through a feature branch and are merged after the team approves | Team instruction |
| 2026-12-04 | **Light theme is the default**, dark is a toggle | Team instruction |
| 2026-12-04 | **No placeholder data anywhere**: only Data_Pack rows, labelled generated history, or live computations; otherwise "not available" | Team instruction; enforced in Phase 1 by `/api/overview` |
| 2026-12-04 | Design: vivid, colourful, Bangladesh-contextual; Bricolage Grotesque + Plus Jakarta Sans + JetBrains Mono | Team found the minimal look "blunt" |
| 2026-12-04 | OpenRouter key pool from every `.env` variable whose name contains `openrouter` | Two free-tier keys, each with its own daily cap |
| 2026-12-04 | Live history is normal-only; labelled events live in an offline corpus; baselines end 8 days before the scored day | Team design (merged from `develop`); a leak cannot become its own baseline |
| 2026-12-04 | Ingest coercions derived from the organizers' schema field types, not per-entity code | One rule set for all eight entities; matches the schemas exactly |
| 2026-12-04 | Metric key `(dma_id, ts, obs_kind)` | Scenario B's 18:00Z point-in-time check must not overwrite the day's row; Scenario C flag-only overlays get their own kind |
| 2026-12-04 | Holdout rows completed from the last known row and flagged `estimated` | The file lacks required fields; the brief asks to supply them for a documented test |
| 2026-12-04 | Landing evidence card shows no confidence value until the fusion layer computes one | No placeholder data; the stale toggle is labelled a simulation of rule F6 |
| 2026-12-04 | Model selection by a fixed rule on shifted_A; shifted_B only reported | An honest out-of-distribution number |
| 2026-12-04 | `vote_eq:top3` over the single best member (ExtraTrees) | Highest selection score (0.716); members disagree on hard rows, which feeds confidence |
| 2026-12-04 | The platform recommends, never dispatches; crews are suggestions with reasons | Brief's human-in-the-loop requirement |
| 2026-12-04 | Console page names in their own bar under the top bar (from 1024 px); header height kept in one CSS variable, `--header-h` | The top bar ran out of room for search and the status button; every sticky offset now follows the header |
| 2026-12-04 | Console redesign on shared components, homepage left as it is apart from links into the console | Team asked for a console that matches the homepage and reads plainly |
| 2026-12-04 | Next-step labels and report caveats use a colon, the brief's plain-text card keeps " - " | No dash as punctuation in operator text; the card format follows the brief |
| 2026-12-04 | Grafana at `/grafana/` behind the web nginx (variable upstream, 503 text when off); Grafana and Prometheus ports bound to 127.0.0.1; admin password from `GRAFANA_ADMIN_PASSWORD` | One domain and certificate on the VPS; Docker port publishing bypasses the host firewall, so localhost binding is what keeps them private |

## Open items for the team

1. Done: `supabase/schema.sql` re-run (cases tables, PER-10 index). Re-run it after any future schema change; it is safe to run again. Within 30 s the API notices and syncs
   everything; or press Reconnect on `/app/ingest`.
2. Contabo VPS IP + SSH key (Phase 9).
3. Optional: a one-time $10 OpenRouter top-up raises one key's free-model cap to 1000 requests/day.

## Known limitations right now

- Scenario state (sensors, global ingest status, work-order audit) is memory only: replay C and E again after an API restart.
- Free OpenRouter models are often rate-limited or slow; with the 12 s limit a cold click usually shows the template brief. For the demo set `PROBAHO_LLM_TIMEOUT_S=90` and pre-generate the briefs.
- Reports are tied to DMAs only by `dma_id_hint`; landmark matching and similarity dedup come
  with the citizen-report role (Phase 2). The landing card says "after explicit duplicates".
- The mutating endpoints (reset, upload, samples) are unauthenticated: fine for a local demo,
  to be limited before the public VPS deploy (Phase 9).
- In the 3D hero, DMA ids, positions, highlight levels and tags are data; buildings, traffic,
  river and the routes of the mains are illustration (the pack has no network topology).
- No authentication; roles will be a switcher (the brief allows simplified roles).
