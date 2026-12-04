# Probaho — Implementation Status

Live tracker for `IMPLEMENTATION_PLAN.md`. Updated at the end of every phase, in the same
commit as the code. **To resume work: read "Resume here" first.**

Last updated: 2026-12-04 · after Phase 0, revision 3 (design pass: type, Dhaka 3D city, richer sections)

---

## Resume here

- **Current state:** Phase 0 complete and pushed, including the team's first review round
  (light theme by default with a dark toggle, new typefaces, hero overflow fix). Waiting for
  approval to start Phase 1.
- **Ready for Phase 1 and 2:** generated live history and the feature module (see "What exists
  now"). Nothing in the API loads them yet.
- **Next action:** Phase 1 — Supabase schema, ingest + validation + rejection log, loading the
  generated history, platform clock, Ingest Monitor page (plan §4 and §9).
- **Blocked on:** nothing. Supabase and OpenRouter keys are in `.env` and verified. During
  Phase 1 someone must run `supabase/schema.sql` once in the Supabase SQL editor.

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
| Frontend | Vite + React 19 + TypeScript + Tailwind 4; react-three-fiber hero |
| Theme | Light by default; sun/moon toggle in the navbar; choice stored in `localStorage` (`probaho-theme`) and applied before first paint. All colours are CSS tokens in `frontend/src/index.css`; the 3D scene has one palette per theme in `HeroScene.tsx` |
| Typefaces | Bricolage Grotesque (headings), Plus Jakarta Sans (UI/body), JetBrains Mono (labels, IDs, metrics), Instrument Serif italic (accent words), Anek Bangla (Bangla) — self-hosted via `@fontsource`, no CDN |
| Landing page | 3D Dhaka scene (painted apartment blocks with rooftop water tanks, street grid with buses, CNGs and rickshaws, trees, river with embankment and boats, mosque, overhead water tanks; 8 DMAs snapped to street junctions, mains along streets, 2 flagged with droplet fountains; lit windows in dark theme) · motto marquee · signal cards with visuals drawn from Data_Pack rows · 4 role cards flowing into the fusion panel · interactive queue-item preview (live/stale feed, EN/বাংলা) · scenario cards A–E · personas, workflow stepper and guardrails · live terminal status panel |
| Live history | `backend/app/data/live_history.csv`: 60 generated normal days for each of the 8 DMAs, labelled `generated_v1` |
| Features | `backend/app/features.py`: per-DMA baselines and 13 features, shared by the app and the offline generator |
| Data generator | `Gemma-Bhai/generate_data.py`: rebuilds the live history and the offline training / shifted-test corpora, then runs 12 checks. Method in `Gemma-Bhai/DATA_NOTE.md` |
| Config | `.env.example` lists every variable; `.env` is git-ignored; nothing secret in the repo |

## Verified in Phase 0

- `docker compose up --build -d` builds both images; `api` reports healthy; `web` starts after it.
- `GET http://localhost:8080/api/health` → `status: ok`, `data_pack: {found: true, dmas: 8, scenarios: 5, schemas: 10}`.
- Frontend `tsc` + production build pass with no errors.
- Landing page checked in a real browser (Playwright, production Docker build) at 1440×900 and
  390×844: no console errors, no failed requests, no horizontal overflow, all four fonts loaded.
- Interactions exercised: Feed live/stale toggle, বাংলা toggle, hover tag on `DMA-DHN-003`.
- Revision 2, same browser checks on the production build: page opens in light theme; toggle
  switches to dark, is stored and survives a reload; all four typefaces load; the hero label
  clears the navbar by 40–233 px at 1280×600, 1366×768, 1440×900, 1520×700 and 1900×876; no
  console errors; no mobile overflow.
- Credentials checked with read-only calls (no values printed or logged): both OpenRouter keys
  answer 200 and are free-tier; Supabase REST answers 200 with the service-role key and has
  no tables yet.
- Revision 3, same browser checks on the production build: light default, toggle persists
  across reload, all five typefaces load, hero label clears the navbar at the same five
  window sizes (40–199 px), hover tag works, no console errors, no mobile overflow. The 3D
  scene stops rendering while scrolled out of view.
- Placeholder audit of the landing page: every figure traces to a Data_Pack row or the live
  API. One exception remains and is listed under known limitations (the preview card's
  confidence label).
- Not exercised by automation: step 7 of the walkthrough (stopping the API to see the red
  "API unreachable" state) — left for the manual walkthrough.

## Decisions log

| Date | Decision | Reason |
|---|---|---|
| 2026-12-04 | Product name **Probaho** (প্রবাহ, "flow") | Short, Bangla, on-theme. One constant to change if the team prefers another. |
| 2026-12-04 | Single FastAPI process, roles as guarded modules | Clear demonstrable behaviour over infrastructure; fewer things to fail in 7 hours |
| 2026-12-04 | In-memory working copy + Supabase write-through | Fast ranking path, survives venue network loss as read-only snapshot |
| 2026-12-04 | Platform replay clock = latest ingested event time | Data is dated 2025; wall-clock staleness would be meaningless |
| 2026-12-04 | LLM = OpenRouter `google/gemma-4-31b-it:free` with fallbacks, never on the ranking path | Free, multilingual; free tier is 20 req/min, 50 req/day (1000/day with ≥ $10 lifetime credit) |
| 2026-12-04 | Commits pushed straight to `main`, sole author (the machine's git identity, confirmed by the team), no co-author trailer | Team instruction |
| 2026-12-04 | **Light theme is the default**, dark is a toggle; applies to every future screen | Team instruction after first review |
| 2026-12-04 | Typefaces: Geist + Geist Mono + Instrument Serif italic + Anek Bangla | Team asked for more polished type. No source documents what hackathon winners use; current SaaS-gallery and pairing guides converge on Geist with Geist Mono for labels and Instrument Serif for accents |
| 2026-12-04 | **No placeholder data anywhere**: only Data_Pack rows, labelled generated history, or live computations; otherwise "not available" | Team instruction |
| 2026-12-04 | Design direction: vivid, colourful, Bangladesh-contextual; typefaces changed to Bricolage Grotesque + Plus Jakarta Sans + JetBrains Mono | Team found the minimal look and Geist "blunt"; judges see only the frontend |
| 2026-12-04 | OpenRouter key pool: every `.env` variable whose name contains `openrouter` is a key; rotate on 429/401 | Team supplied two free-tier keys under custom names; each key has its own daily cap |

## Open items for the team

1. ~~Product name~~ — "Probaho" approved.
2. ~~Supabase keys~~ — in `.env`, verified. Remaining: run `supabase/schema.sql` once (Phase 1).
3. ~~OpenRouter keys~~ — two free-tier keys in `.env`, verified. Optional: a one-time $10 top-up on one account raises its free-model cap to 1000 requests/day; worth it before demo day.
4. Contabo VPS IP + SSH key (Phase 9).
5. Approval to start Phase 1.

## Known limitations right now

- Only the landing page exists; "Command Center" and all intelligence are planned, not built.
- The landing page's queue-item preview uses real Data_Pack values for evidence and impact,
  but its confidence label ("High" / "Medium · review required") is not computed yet — it
  demonstrates rule F6. It is the one element not yet backed by data; Phase 3 rewires the card
  to the live top item of `/api/queue`.
- In the 3D hero, DMA ids, names, positions and notes are data; buildings, traffic, river and
  the routes of the mains are illustration (the pack has no network topology).
- No authentication. Planned as a role switcher only (statement allows simplified roles).
