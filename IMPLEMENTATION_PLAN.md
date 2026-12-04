# Probaho (প্রবাহ) — Implementation Plan

**Water Loss & Leak Prioritization Command Platform** · NSUCEC NeuraHack 2026 Final · Team GTA VII

> This file is the build contract. Every phase below is implemented in order, and
> `IMPLEMENTATION_STATUS.md` records what is done. If something here turns out wrong during
> the build, fix this file in the same commit — never let code and plan disagree.

---

## 1. What we are building, and how it is scored

A decision-support platform for a city water utility's control room. It ingests imperfect
feeds (DMA metrics, pressure events, work orders, citizen reports), runs several distinct
intelligence roles, fuses them through one policy layer, and produces a **ranked, explained,
confidence-rated investigation queue** that humans turn into owned cases. It must stay
honest when data is stale, missing or contradictory.

| Rubric dimension | Weight | Where we win it | Phase |
|---|---:|---|---|
| Intelligence and fusion | 25 | 4 roles + explanation role, all visibly moving rank; named fusion rules; `confidence` + `review_required` on every item | 2, 3, 6 |
| Operator app and case workflow | 20 | Command Center (queue + 3D map + evidence drawer), case board, audit timeline + export | 3, 4 |
| Data ingest and scenarios | 15 | Schema-validated ingest from the organizers' own schemas, rejection log, extended labelled history, one-click A–E replay | 1, 5 |
| Resilience and safe behavior | 15 | Per-DMA degraded mode, fallback ranker, chaos panel, no auto-dispatch, wording linter | 5, 7 |
| Deployment, observability, load test | 15 | `docker compose up`, `/health` `/metrics`, Prometheus + Grafana, k6 report shown in-app | 0, 7, 8, 9 |
| Documentation and understanding | 10 | README, architecture diagram, data note, responsible-design note, in-app Docs page | 8 |

**Judging reality:** judges look at the screen, not the terminal. Every phase therefore ends
with something new and visible in the UI, and every backend behaviour (rejections, fusion
rules, role health, logs, load-test numbers) has a frontend surface.

---

## 2. Findings from reading the problem statement and the data pack

### 2.1 The illustrative example is derived from the real data (use it as an acceptance test)

The "PRIORITY CASE: DMA-GUL-014" card in section 8 is not random. Checked against the pack:

| Card line | Data-pack origin |
|---|---|
| `+18% vs 28d baseline` | night flow 18.2 → 21.5 kL/h = **+18.1%** (Nov 28 → Dec 1) |
| `WO-8831 open 13d` | opened 2025-11-18, platform clock 2025-12-01 = **13 days** |
| `NRW band 42-55 kL/day` | apparent loss on Nov 29 = **42**, Nov 30 = **55** (inflow − metered) |
| `clinic within 400m` | SITE-001 clinic is ~150 m from the DMA centroid (haversine) |
| `rank frozen 14:32` | Scenario C: `SNS-GUL-14A` `last_live_at` = **14:32Z** |
| `7 reports in 6h` | report window is 6 h; baseline has 3 GUL reports (1 a duplicate) |

Consequence: the generated baseline for GUL-014 must sit at ~18.2 kL/h so the uplift reads
+18%, and our evidence card must reproduce this card's shape from stored values only.

### 2.2 Hidden problems and traps (each has a planned answer)

| # | Trap | Answer |
|---|---|---|
| 1 | Data is dated Nov–Dec 2025; today is Dec 2026. Wall-clock staleness would mark everything stale. | **Platform replay clock** = latest ingested event time (baseline ≈ 2025-12-01 16:30Z = 22:30 BST). All ages, SLAs and staleness are computed against it. Shown in the top bar. |
| 2 | Tie-break: judges may ask for **B and C together on the same baseline**. | Scenario replays are idempotent upserts and composable; `Reset to baseline` restores a clean state; a `B + C` button exists. |
| 3 | `ground_truth_tag` must never reach ranking. | Stripped at the ingest boundary into a validation-only table that no role module can import. Used only by the Validation page/tests. |
| 4 | Scenario B overlay is at 18:00Z — an **intraday point-in-time check**, not a new day. | Stored as `obs_kind = intraday_check`; refreshes freshness, does not enter the daily baseline. |
| 5 | Scenario C overlay rows carry **flags but no values**. | Carry forward last known values with their **original** observation timestamps; overlay `ts` is recorded as `flags_applied_at`. |
| 6 | Scenario A hits `DMA-JTR-002`, which has **one day** of starter history, an open suspected-leak WO and a hospital. | Extended history gives it a baseline. Fusion classifies the spike as a billing artifact, *freezes the loss estimate at the last clean day*, and keeps the existing WO's urgency untouched — the artifact is neither evidence for nor against the leak. |
| 7 | "Mirpur" alone matches two DMAs (`MDP-007`, `MDP-019`); README says flag, don't guess. | Longest-alias match first; multi-DMA or no match → `geo_status = needs_review`, excluded from DMA evidence until a human resolves it. |
| 8 | Zone codes are not area names (`GUL` = Mohammadpur). | Never infer geography from `zone_code`; only gazetteer, `dma_id_hint`, lat/lon. |
| 9 | Cross-lingual duplicates: `ধানমন্ডি ২৭-এ পানি নেই` ≡ `Dhanmondi 27 no water` (marked `duplicate_of` in the pack). Plain TF-IDF cannot see this. | Canonicalize BN / Banglish / EN to shared concept tokens (issue + place) before similarity. |
| 10 | `language` labels are wrong (Banglish labelled `en`, e.g. `Mirpur 10 e shower e pani kom`). | Detect language ourselves (script + Banglish lexicon); keep the supplied label, store `language_detected`, show the mismatch. |
| 11 | `duplicate_of` set on only some duplicates. | Explicit links are honoured; the rest come from text + time + place similarity. |
| 12 | `RPT-B-0006` says "waterlogging or no water" — self-contradictory report. | Category `ambiguous`; counts toward volume, not toward the "no water" cluster's strength. |
| 13 | A viral post: 8 of 10 burst reports are `social`, 4 share one text. | **Effective independent reports** = clusters weighted by channel diversity and source credibility, not raw count. |
| 14 | `assignee_role` is the literal string `null`; flags are a string in CSV, array in schema; empty `ts_end` = ongoing event. | Normalized at ingest (documented coercions), then validated against the schema. |
| 15 | Billing batch: consumption ↑, inflow flat, loss negative. | Detected from the **signature**, with the `billing_batch` flag as corroboration (works even if the flag is missing). |
| 16 | Scenario D: demand surge on top of a leak. | Decompose Δinflow into Δdemand + Δloss; night flow stays elevated under the surge → two-cause narrative. |
| 17 | Scenario E: WO update has no owner field. | Merge by `wo_id`, preserve `assignee_role`, write status / `closed_at` / resolution / notes to audit; linked case closes; rank refreshes. |
| 18 | Only CREW-N1 (acoustic, 2 jobs) is available; CREW-N2 busy; day crews off shift. | Crew-constrained assignment: next-step type must match `crew_type`; queue shows "dispatchable now" vs "waits for day shift". Recommendation only — a human assigns. |
| 19 | Only 2 of 8 DMA polygons. | Generate labelled square polygons around the other 6 centroids (same size as the provided ones), drawn dashed with a "generated" legend. |
| 20 | Overconfidence on stale data is an explicit must-not. | Hard confidence caps per freshness state (see §5.5). |
| 21 | LLM must not invent readings. | Numeric grounding validator: every number in LLM text must exist in the evidence payload, else fall back to the template. |
| 22 | `illegal_connection_review` is a category, never a verdict; no theft claims. | Display as "connection review (category only)"; output wording linter blocks `theft / illegal / fraud / proof`. |
| 23 | README: night flow < inflow/24 in every row. | Ingest plausibility check (warn + flag, since the schema does not forbid it). |
| 24 | Venue network and free-tier LLM limits can fail mid-demo. | In-memory working copy + Supabase write-through; LLM output cached by evidence hash; template fallback; self-hosted fonts. |
| 25 | `holdout_injection.csv` has only `night_flow_kl_h`. | Impute the missing fields from the last known row, flag `estimated`, run as a documented validation test. |
| 26 | `invalid_ingest.csv`: negative value, bad timestamp, unknown DMA, unknown flag, non-numeric, empty id. | All 6 rejected with a per-row reason, logged, and listed on the Ingest Monitor page. |

### 2.3 Domain grounding (research)

- A DMA water balance computes loss as **net inflow − consumption taken from billing data**, so
  billing errors flow straight into the loss estimate — the reason Scenario A exists.
- **Minimum night flow (MNF)** is the standard physical-loss indicator: legitimate use is
  lowest overnight, so a sustained MNF rise against the DMA's own baseline points to leakage.
- Non-revenue water = real losses (leaks) + apparent losses (metering/billing); separating the
  components is what makes action plans targeted.
- Dhaka WASA's programme divides the network into DMAs (plans for ~156); press-reported
  unbilled water is still around 22%, attributed to meter reading, leakage and illegal
  connections. This is the operational setting we design for.

Sources: [Frontiers in Water 2025 — MNF/night consumption](https://www.frontiersin.org/journals/water/articles/10.3389/frwa.2025.1693893/epub) ·
[Bentley — MNFs and DMAs](https://blog.bentley.com/software/mnfs-and-dmas-new-concepts) ·
[Xylem — optimizing leak detection](https://www.xylem.com/siteassets/support/white-papers/white-paper-resources/wp_optimizingleakdetection_final.pdf) ·
[Esri — nighttime flow analysis](https://www.esri.com/about/newsroom/announcements/esri-releases-nighttime-flow-analysis-solution-to-identify-water-loss) ·
[UN / Canal de Isabel II NRW case study](https://www.un.org/sites/un2.un.org/files/management_of_nrw_at_canal_de_isabel_ii._a_case_study_feb_2024.pdf) ·
[TBS — Wasa water bill loss](https://www.tbsnews.net/bangladesh/wasa-suffers-water-bill-loss-consumers-made-pay-836821) ·
[ADB — Dhaka water supply](https://www.adb.org/news/adb-275-million-loan-help-dhaka-continue-water-supply-upgrades) ·
[OpenRouter — limits](https://openrouter.ai/docs/api-reference/limits)

---

## 3. Architecture

```
 Data_Pack (CSV / JSON / GeoJSON)      UI upload · REST · CLI
            │                                   │
            ▼                                   ▼
 ┌────────────────────── INGEST ──────────────────────────┐
 │ normalize quirks → JSON-Schema validate → accept/reject │──► rejection log
 │ strip ground_truth_tag → validation-only store          │
 └───────────────────────────┬────────────────────────────┘
                             ▼
        STATE: in-memory working copy  ⇄  Supabase (system of record)
                             │
     ┌───────────────┬───────┴────────┬──────────────────┐
     ▼               ▼                ▼                  ▼
 ROLE 1          ROLE 2           ROLE 3             ROLE 4
 Temporal/NRW    Hydraulic/       Citizen-report     Impact ranker +
 anomaly         stress           NLP                crew optimizer
     └───────────────┴───────┬────────┴──────────────────┘
                             ▼
              FUSION POLICY LAYER (named, versioned rules)
       pattern · confidence · review_required · next safe step
                             ▼
        RANKED QUEUE ──► ROLE 5 Explanation (template + grounded LLM, EN/BN)
                             ▼
   OPERATOR APP: queue · 3D map · evidence · cases · audit · scenarios
                             ▼
   MONITORING: /health · /metrics · JSON logs · Prometheus · Grafana · k6
```

### 3.1 Stack (chosen for build speed and demo reliability)

| Layer | Choice | Why |
|---|---|---|
| Frontend | React + Vite + TypeScript + Tailwind, `three` / react-three-fiber (3D), MapLibre GL (3D extruded DMA map), Recharts, `motion` | Fast to build, 3D without tokens or paid tiles |
| Theme and type | **Light by default**, dark via a toggle (remembered per browser); all colours are CSS tokens, so every screen follows the theme. Bricolage Grotesque (headings), Plus Jakarta Sans (UI and body), JetBrains Mono (labels, IDs, metrics), Instrument Serif italic (accent words), Anek Bangla (Bangla) — all self-hosted. Four tone colours used the same way everywhere: flow (blue), pressure (teal), operations (orange), citizen voice (violet) | Team decisions 2026-12-04: vivid and colourful rather than minimal |
| Backend | Python 3.12 + FastAPI + uvicorn (single process) | ML ecosystem; one service to keep alive |
| Intelligence | numpy, scikit-learn, scipy (CPU only) | Statement asks for CPU-friendly techniques |
| Validation | `jsonschema` against the organizers' schema files | Reuse the given schemas instead of re-typing them |
| Database | Supabase cloud (PostgREST over `httpx`, service-role key server-side only) | User requirement; one-time `supabase/schema.sql` |
| LLM | OpenRouter: `google/gemma-4-31b-it:free` → `google/gemma-4-26b-a4b-it:free` → `openrouter/free`; **key pool** built from every `.env` variable whose name contains `openrouter`, rotating to the next key on 429/401 | Free, strong multilingual (Bangla); checked against the live model list 2026-12-04; two free-tier keys double the daily cap |
| Edge | nginx (serves the SPA, proxies `/api`) | One public port |
| Observability | prometheus-client, JSON logs, Prometheus + Grafana (provisioned) | "Recommended" tooling in §11 |
| Load test | k6 in a compose profile | Standard, reportable p50/p95/error rate |
| CI | GitHub Actions: tests + image build | "Recommended" in §11 |

### 3.2 Key design decisions

1. **One backend process, roles as isolated modules.** Each role runs inside a guard that
   records status, latency and errors, so a failing role is contained and surfaced. The
   statement says clear behaviour beats exotic infrastructure.
2. **In-memory working copy, Supabase write-through.** Data is tiny (hundreds of rows), so
   ranking runs from memory and is cached per state version (fast load-test path). If Supabase
   is unreachable the app serves the cached snapshot **read-only** with a banner — that is the
   "DB issue" resilience behaviour. With no Supabase keys it runs memory-only and says so.
3. **The LLM is never on the ranking path.** It writes narrative from a fixed evidence
   payload and assists report parsing; both have deterministic fallbacks.
4. **Frontend talks only to our API.** No keys in the browser.
5. **Everything the judge needs is one click away**: scenario buttons, chaos toggles, reset.

---

## 4. Data layer

### 4.1 Ingest

- Entry points (all documented): `POST /api/ingest/{entity}` (file upload),
  `POST /api/scenarios/{A..E}/replay`, `POST /api/admin/reset`, CLI
  `python -m app.cli ingest <file>` / `replay B C`, and the UI Scenario Console / upload box.
- Pipeline per row: coerce documented quirks → validate against the pack's JSON Schema →
  referential checks (DMA exists in master, WO exists for updates) → plausibility warnings →
  upsert by natural key (`report_id`, `wo_id`, `(dma_id, ts, obs_kind)`).
- Rejections: stored with file, row number, reason codes and a **PII-redacted** row preview;
  emitted as structured log lines and Prometheus counters.
- Baseline auto-loads on first boot, so `docker compose up` yields a working system.

### 4.2 Schema extensions (documented in the data note)

| Entity | Added fields |
|---|---|
| dma_metrics | `source` (`starter` / `generated_v1` / `scenario_X` / `upload`), `is_generated`, `obs_kind` (`daily` / `intraday_check` / `flag_overlay`), `flags_applied_at`, `values_observed_at` |
| citizen_reports | `language_detected`, `resolved_dma_id`, `geo_status`, `cluster_id`, `dup_of_inferred`, `category` |
| work_orders | audit trail rows on every change |
| sensors | `feed_status`, `last_live_at` (from pressure events + Scenario C) |
| dma_boundaries | `generated` boolean on the 6 synthesized polygons |
| new | `cases`, `case_audit`, `ingest_rejections`, `fusion_events`, `validation_truth` |

### 4.3 History extension (required)

- 60 days of generated daily rows per DMA **before** each DMA's first starter row; starter
  rows untouched; generated rows carry `is_generated = true`, `source = generated_v1`.
- Level anchored to each DMA's first clean starter row; weekly seasonality + small Gaussian
  noise; fixed seed (reproducible); night flow kept below inflow/24.
- The live history contains **normal behaviour only**. Labelled events for the pattern
  classifier live in a separate corpus of fictional DMAs (`Gemma-Bhai/generate_data.py`) that is
  never loaded into the app. Those labels are **ours**, used for training; the organizers'
  `ground_truth_tag` is used for validation only.
- Baselines use median/MAD over 28 clean days ending 8 days before the scored day. Flagged rows
  and days that already look like a suspected loss are skipped, so a long-running leak cannot
  become its own baseline.
- Files: `backend/app/data/live_history.csv` (data), `backend/app/features.py` (baselines and
  features, shared by training and the app), `Gemma-Bhai/DATA_NOTE.md` (method).
- Charts draw generated history in a different style with a legend.

---

## 5. Intelligence design

Every role returns the same envelope: `score (0–1)`, `confidence (0–1)`, `status`
(`ok / degraded / down`), `evidence[]` (field, value, baseline, source row ids), `caveats[]`.

### 5.1 Role 1 — Temporal / NRW anomaly (statistics + ML)

- Per-DMA 28-day robust baseline (median/MAD) for night flow, inflow, consumption, apparent loss,
  computed by `backend/app/features.py`. Model inputs are changes against that baseline, never
  levels such as loss / inflow, which cause false alarms on DMAs unlike the training ones.
- **CUSUM** on night flow for slow drift ("rising for a week"), restarted when a leak work order
  closes (pass `repairs` to `compute_features`); robust z-score for step changes.
- **IsolationForest** on `[night-flow ratio, loss ratio, consumption ratio, inflow ratio]`.
- **Pattern classifier** (signature rules + a small sklearn model trained on generated labels):
  `physical_loss_suspected` · `billing_artifact` · `demand_surge` · `demand_plus_loss` · `normal`.
- Loss band from stored apparent-loss values and baseline spread — never invented.
- Confidence falls with short baseline, flagged rows, stale observations.

### 5.2 Role 2 — Hydraulic / stress (hybrid rules + learned weights)

- Pressure events: severity, kPa deficit against the DMA's nominal, duration, ongoing or not,
  recency decay.
- Pressure-vs-demand consistency: low pressure with flat demand supports loss; low pressure
  with a demand surge supports demand.
- Operational stress: work-order age, SLA hours remaining, type, priority hint.
- Sensor feed state (`live / stale / offline`) drives this role's confidence and the
  "frozen at last live" behaviour.

### 5.3 Role 3 — Citizen-report NLP (BN / EN / Banglish)

- Language detection (script + Banglish lexicon) and label-mismatch flag.
- Canonicalization lexicon (`পানি / pani / water`, `চাপ / chap / pressure`, `কম / kom / low`,
  `নেই / nai / no` …) → issue category: `no_water`, `low_pressure`, `visible_leak`, `ambiguous`, `other`.
- Dedup: explicit `duplicate_of` + char n-gram TF-IDF cosine on canonical text + time window +
  place agreement → clusters.
- Landmark → DMA via gazetteer aliases (longest match, fuzzy); ambiguous → review.
- **Virality guard:** effective independent reports with channel-diversity and credibility
  weights; one text repeated on social counts roughly once.
- Output per DMA: raw count, unique count, effective count, top cluster, channel mix, review flags.

### 5.4 Role 4 — Impact ranker + crew optimizer (multi-criteria + optimization)

- Impact: population, critical sites by type (hospital > clinic > school) and distance,
  suspected loss volume, pipe length.
- Urgency: SLA remaining, work-order age, ongoing pressure event.
- **Crew assignment** (`scipy.optimize.linear_sum_assignment`, capacity-expanded): match
  queue items to crews by `crew_type` ↔ next step, shift window, status, `max_jobs_per_shift`,
  base-zone distance. Output is a *suggestion*; nothing is dispatched without a human.

### 5.5 Fusion policy layer (mandatory; `fusion-policy vX.Y` exposed in the API)

Hypotheses per DMA: `physical_loss`, `data_artifact`, `demand_surge`, `report_driven_unverified`, `normal`.
Role outputs are combined as reliability-weighted evidence; reliability comes from each role's
own confidence and data freshness. Then named rules fire, and **every fired rule is shown in
the UI** ("policy trace"):

| Rule | Condition | Effect |
|---|---|---|
| `F1 CORROBORATED_LOSS` | night-flow uplift + (reports or pressure or old WO) | confidence boost; next step acoustic survey |
| `F2 REPORTS_WITHOUT_SCADA` | effective reports high, metrics flat, feed live | **verification-first**; hydraulic confidence lowered; `review_required` |
| `F3 BILLING_ARTIFACT` | consumption ↑, inflow flat, loss < 0 (± flag) | classify artifact; freeze loss estimate; next step billing/meter data review, no crew |
| `F4 DEMAND_SURGE` | consumption and inflow rise together, night flow flat | not a leak; monitor |
| `F5 DEMAND_PLUS_LOSS` | surge **and** elevated night flow / widened loss | multi-cause narrative with attribution split |
| `F6 STALE_FEED` | sensor `stale` or metric flag `stale/estimated` | degraded mode; **confidence cap 0.60**; hydraulic term frozen at `last_live_at`; caveat with timestamps |
| `F7 OFFLINE_FEED` | sensor `offline` | **confidence cap 0.45**; `review_required` |
| `F8 ROLE_DOWN` | any role status `down` | fuse the rest; gap surfaced; cap 0.60 |
| `F9 SHORT_BASELINE` | < 14 clean baseline days | confidence penalty |
| `F10 RECOVERY` | WO closed and metrics back inside baseline | case to resolved/monitoring; rank drops |
| `F11 LOW_CONFIDENCE` | confidence < 0.50 | `review_required`; excluded from crew suggestions |
| `F12 GEO_AMBIGUOUS` | reports unresolved to one DMA | held for human triage; not counted |

Outputs per DMA: `pattern`, `confidence` (value + band label), `review_required`, `next_step`
(from a fixed safe catalogue: remote verify · acoustic survey · pressure survey · meter/billing
review · DMA boundary review · monitor · escalate), `alternatives_considered[]` with their
weights, `disagreements[]`, `human_decisions[]`.

### 5.6 Ranking

`priority = (risk × w_r + impact × w_i + urgency × w_u + corroboration × w_c) × confidence_damper`,
with artifact suppression. Weights are documented, versioned, and each factor's contribution
is drawn as a bar on every queue row. **Fallback ranker** (model outage): priority hint + SLA +
WO age + raw report count, with a manual-review flag on every row and a banner.

### 5.7 Role 5 — Explanation (grounded)

- Deterministic evidence card in the statement's format (Pattern / Evidence / Impact / Next
  step / Caveat) — always available.
- OpenRouter narrative in English and Bangla/Banglish, generated from the evidence JSON only,
  then passed through the **number-grounding validator** (Latin and Bangla digits) and the
  wording linter. Failure → template text, labelled as such.
- Cached by evidence hash; generated on demand. Free tier is 20 req/min and 50 req/day
  (1000/day once the account has ever bought ≥ $10 of credits).

### 5.8 Validation (evidence for the roles)

- Offline test run over all organizer-tagged rows (starter, scenarios A and D, holdout):
  per-pattern confusion matrix, shown on the Validation page with the small-sample caveat.
- Dedup check against the pack's explicit `duplicate_of` links.
- Scenario acceptance tests (§6) run in CI.

---

## 6. Scenario acceptance criteria

| ID | After replay, the platform must show |
|---|---|
| Baseline | GUL-014 and MDP-007 at the top as suspected physical loss; GUL card matches §2.1; DHN-003's Nov 30 row explained as a billing artifact; CREW-N1 suggested for at most 2 acoustic jobs. |
| **A** | JTR-002: `billing_artifact`, negative apparent loss shown, loss estimate frozen at last clean day, confidence in "leak" not raised, next step = billing/meter data review by the NRW analyst, existing WO-9155 still visible. |
| **B** | DHN-003: 10 raw reports → few independent clusters, explicit + inferred duplicates listed, 3 hint-less reports resolved via gazetteer, 1 ambiguous; metrics flat and feed live → `F2` fires: verification-first, `review_required`, moderate rank, **no crew suggestion**. |
| **C** | Global banner "ingest degraded"; GUL-014 `stale` since 14:32Z (cap 0.60), MDP-007 `offline` since 10:05Z (cap 0.45, review required), DHN-003 unaffected; last readings kept with original timestamps; ranks marked frozen; no item shows high confidence on stale data. |
| **B + C** | Both sets of effects at once, from one baseline, in either order. |
| **D** | MDP-007: `demand_plus_loss`; narrative separates demand share from loss share; night flow still far above baseline. |
| **E** | WO-8831 closed with owner preserved; closure time, resolution code and notes in the audit; linked case closed; GUL-014 drops in rank; before/after rank diff shown. |

---

## 7. Resilience matrix (all demonstrable from the UI "Chaos panel")

| Condition | Behaviour | How it is shown |
|---|---|---|
| Model service unavailable | Fallback ranker + manual-review flag on all rows | Toggle → banner + queue badges |
| One role down | Fuse remaining roles; gap surfaced; confidence capped | Toggle per role → role tile turns red, `F8` in trace |
| Invalid ingest | Reject + log | "Send invalid file" button → rejection table fills |
| Low confidence | Human review; no crew suggestion | Scenario B / C |
| DB issue | Retry with backoff → cached snapshot → read-only UI | Toggle → banner, write buttons disabled |
| LLM down / rate-limited | Template explanation, labelled | Toggle → label changes |
| Stale / offline feed | Per-DMA degraded mode | Scenario C |

---

## 8. Frontend map

| Route | Purpose |
|---|---|
| `/` | Landing page (3D hero, what the platform does, live system status) |
| `/app` | **Command Center**: ranked queue with factor bars, 3D DMA map, evidence drawer (card, policy trace, charts, AI brief EN/BN), crew suggestion strip, platform clock, degraded banners |
| `/app/cases` | Case board (new → assigned → acknowledged → in progress → resolved / escalated / false positive), owner, next step, audit timeline, CSV/JSON export |
| `/app/intelligence` | Per-role outputs, fusion trace, weights, validation results |
| `/app/reports` | Citizen reports: clusters, duplicates, language, geo status, triage for ambiguous ones |
| `/app/scenarios` | Scenario Replay Console (A–E, B+C, reset) with before/after rank diff |
| `/app/ingest` | Upload, loaded counts, rejection log, data explorer (starter vs generated) |
| `/app/health` | Role/ingest/DB/LLM status, live event log, metrics, chaos panel, load-test results |
| `/app/docs` | Architecture diagram, data note, responsible-design note |

Role switcher (Coordinator / Crew lead / NRW analyst) changes the acting user and which
actions are offered. Design language: light theme by default with a dark toggle; vivid but
professional — coloured icon chips, the blue-to-cyan brand gradient, real mini-visualizations
inside cards, and Dhaka context in 3D scenes (painted apartment blocks with rooftop water
tanks, rickshaws and buses, trees, the river and its embankment). Amber/red stay reserved for
risk. Maps, charts and 3D scenes read their colours from the theme tokens.

**No placeholder data, anywhere.** Every figure on any screen comes from the Data_Pack, from
labelled generated history, or from a live computation. Anything not computed yet is shown as
"not available" or left out. In Phase 3 the landing page's queue-item preview is rewired to
the live top item of `/api/queue`, replacing the one remaining illustrative element (its
confidence label).

---

## 9. Phases

Each phase ends with: status file updated → `walkthroughs/PHASE_<n>_WALKTHROUGH.md` → commit
(sole author) → push to `origin main`.

| Phase | Build | Visible to judges |
|---|---|---|
| **0** | Repo scaffold, Docker Compose (web + api), FastAPI `/health`, landing page, plan/status/walkthrough | Landing page with 3D hero and live system-status pill |
| **1** | Supabase schema, ingest + validation + rejection log, quirk handling, history generator, generated polygons, platform clock, CLI | Ingest Monitor: counts, 6 rejections with reasons, starter-vs-generated charts |
| **2** | Roles 1–4 with guards, evidence envelopes, validation run | Intelligence page: role tiles per DMA with evidence |
| **3** | Fusion policy, ranking, fallback ranker, crew optimizer, queue API | Command Center: ranked queue, factor bars, 3D map, evidence drawer, policy trace |
| **4** | Cases, transitions, audit, role switcher, export | Case board and audit timeline; ownership on the top case |
| **5** | Scenario replay A–E, B+C, reset, degraded mode, recovery flow | Scenario Console with rank diffs; degraded banners |
| **6** | Explanation role: template card, OpenRouter EN/BN, grounding validator, cache | AI brief + Bangla alert in the drawer, with grounded/template label |
| **7** | Chaos panel, DB read-only mode, metrics, logs, Prometheus + Grafana | Health page with live events and chaos toggles |
| **8** | k6 load test, CI, tests, README, architecture diagram, data note, responsible-design note | Load-test results and Docs pages in-app |
| **9** | Contabo VPS deploy, clean-machine check, demo rehearsal for B and C | Public URL |

Time-box rule: if a phase overruns, cut depth inside it (never skip a mandatory row of
section 6 of the statement). Order of sacrifice: Grafana → asset graph → LLM report assist →
extra chart polish.

---

## 10. Deliverables checklist (statement §13)

| # | Deliverable | Produced in |
|---|---|---|
| 1 | Working end-to-end application | Phases 0–7 |
| 2 | Setup and deployment instructions | README (8), deploy notes (9) |
| 3 | Architecture diagram | `docs/architecture` + in-app Docs (8) |
| 4 | Evidence for ≥ 3 roles + validation approach | Intelligence + Validation pages (2, 8) |
| 5 | Operator UI | Phases 3–5 |
| 6 | Data note + responsible-design note | `docs/DATA_NOTE.md`, `docs/RESPONSIBLE_DESIGN.md` (8) |
| 7 | Observability evidence | Health page, Grafana, logs (7) |
| 8 | Resilience demonstration | Chaos panel, scenarios B/C (5, 7) |
| 9 | Load-test method and results | `docs/loadtest/` + Health page (8) |
| 10 | Live demonstration | Demo script (9) |
| Rec. | Automated ingest tests; model/policy version in API; case audit export | 1, 3, 4 |

---

## 11. Guardrails built into the product

- Recommends only. No valve control, no billing or service changes, no automatic dispatch.
- Wording: *suspected loss*, *needs verification*, *unusual pattern*. Linter on all generated text.
- Synthetic identities only; report text redacted in logs (phone numbers, emails).
- No hard-coded secrets: `.env` (git-ignored) + `.env.example`.
- False positives are a first-class case outcome with a reason, and are listed in the docs.

---

## 12. Needed from the team

| Item | Needed by | Without it |
|---|---|---|
| Supabase URL + service-role key | **Received and verified 2026-12-04** (REST reachable, no tables yet). Still needed in Phase 1: run `supabase/schema.sql` once in the SQL editor | Runs memory-only with a banner |
| OpenRouter API keys | **Received and verified 2026-12-04**: two free-tier keys (`omarhoque_openrouter_api`, `salamapi_openrouter`). A ≥ $10 lifetime top-up on either would lift its cap to 1000 req/day | Template explanations only |
| Contabo VPS IP + SSH key | Phase 9 | Local demo only |
