# Phase 2 walkthrough — the four intelligence roles and validation

What was built: four intelligence roles that each read every DMA on their own evidence
(temporal/NRW anomaly with a trained model, hydraulic stress, Bangla/English/Banglish
citizen-report NLP, impact), a guard that keeps the others running when one fails, a
validation layer that scores the roles against the organizers' quarantined ground truth, and
the console's **Intelligence** page. It also contains the fixes from the Phase 1 adversarial
review. About 20 minutes.

**You need:** Docker Desktop, a fresh pull of `main`, Chrome or Edge.
Start with `docker compose up --build -d` (the first build downloads scikit-learn, LightGBM and
XGBoost and takes a few minutes), then open http://localhost:8080/app/ingest and press
**Reset to baseline** so you start from the same data as this script.

All times are UTC unless they say BST.

---

## 1. API

Open http://localhost:8080/api/health

| Expect | |
|---|---|
| `"version": "0.3.0"`, `"phase": 2` | ☐ |
| `"roles"`: four entries `temporal`, `hydraulic`, `reports`, `impact`, each `"status": "ok"`, `"dmas": 8` | ☐ |

Open http://localhost:8080/api/validation → `"organizer_tags"` shows `"scored": 5, "correct": 5`. ☐

## 2. The Intelligence page

Console → **Intelligence** tab (http://localhost:8080/app/intelligence).

| Expect | |
|---|---|
| Title "Four roles read every DMA, each on its own evidence." and a sentence ending "Computed at the platform clock, 2025-12-01 22:14 BST, in … ms" | ☐ |
| Four role cards with a coloured top edge: **Temporal / NRW anomaly** (blue), **Hydraulic stress** (teal), **Citizen-report NLP** (violet), **Impact ranker** (orange). Each shows "OK", a version, technique chips, and "8 DMAs read · N with score ≥ 50% · … ms" | ☐ |
| Technique chips include: temporal "CUSUM", "gradient boosting (HistGradientBoostingClassifier)", "IsolationForest"; hydraulic "feed-state confidence caps"; reports "gazetteer geocoding…", "char n-gram TF-IDF cosine dedup…", "virality guard…"; impact "haversine distance decay" | ☐ |

## 3. The matrix (every DMA × every role)

Each cell shows a bar (score), the score %, a dimmed confidence % and the finding.

| DMA | Temporal | Hydraulic | Reports | Impact | |
|---|---|---|---|---|---|
| DMA-GUL-014 | 100% · physical loss suspected | 97% · pressure and backlog | 41% · report cluster | 77% · high impact | ☐ |
| DMA-MDP-007 | 100% · demand plus loss | 73% · pressure and backlog | 0% · no reports | 69% · high impact | ☐ |
| DMA-JTR-002 | 0% · normal | 49% · no sensor (35%) | 0% · no reports | 67% · high impact | ☐ |
| DMA-DHN-003 | 0% · normal | 17% · no signal | 0% · no reports | 25% · low impact | ☐ |
| BRD-005, MDP-019, MOT-012, UTT-011 | 0% · normal | 0% · no sensor | 0% · no reports | low impact (11%, 24%, 5%, 15%) | ☐ |

The page opens with DMA-GUL-014 selected (highest average score). Clicking another DMA id or
cell selects it. ☐

## 4. One DMA, four readings (DMA-GUL-014)

Under "DMA-GUL-014 · what each role sees", four cards:

| Card | Expect | |
|---|---|---|
| Temporal | finding **physical loss suspected**; summary "Suspected physical loss: night flow +18% vs its 28-day baseline, apparent loss +37 kL/day vs baseline; needs verification."; a sparkline (orange generated days, then blue organizer days rising at the end) over a dashed baseline line labelled "baseline 18.24"; class probability bars with physical loss ≈ 0.99; evidence including "Night flow vs 28-day baseline: 21.5 kL/h (baseline 18.24 kL/h)" and "Apparent loss … 72 kL/day (baseline 34.9 kL/day)", each with its source row | ☐ |
| Hydraulic | **pressure and backlog**; "Medium pressure dip to 142 kPa, ongoing, with the suspected leak order WO-8831 open 13 days, SLA 36 h left…"; bars pressure 0.6, work orders 0.92; evidence "Pressure feed SNS-GUL-14A: live" | ☐ |
| Citizen-report NLP | **report cluster**; "3 citizen reports in the last 6 h at Beribadh (low pressure / no water); about 1.3 effective independent reports…"; one cluster "low pressure · 3 reports · 2 social, 1 app · effective 1.3"; amber caveats "2 of 3 reports are social posts", "1 marked by the source as duplicate…", "Language label disagrees with the text for RPT-1003…", "Citizen reports are suspicion, not measurement — needs verification…" | ☐ |
| Impact | **high impact**; "High impact if a problem is verified here: 42,000 people, clinic 147 m, school 240 m…"; bars for population, critical sites, volume, pipe km, urgency; evidence with "Critical sites … clinic 147 m, school 240 m" | ☐ |

Pick **DMA-MDP-007**: temporal says **demand plus loss** ("demand rose (metered +9%, inflow
+37%) while night flow is +55%…"). Pick **DMA-JTR-002**: hydraulic says **no sensor** with the
caveat that the score rests on work order WO-9155 only. ☐

## 5. Citizen reports, read

| Expect | |
|---|---|
| Table with RPT-1020, RPT-1010, RPT-1001, RPT-1002, RPT-1003 | ☐ |
| RPT-1020 "Dhanmondi road e matro trickle" and RPT-1010 "Mirpur 10 e shower e pani kom": language **banglish** with an amber "label said en" badge | ☐ |
| RPT-1003 (Bangla text): language **bn**, "label said mixed"; cluster CL-RPT-1001, "dup of RPT-1001", weight **0** | ☐ |
| RPT-1002: cluster CL-RPT-1001, "dup of RPT-1001 (inferred)", weight 0.8 (same issue, different source — still counts) | ☐ |
| Every report placed at a DMA via "hint" | ☐ |

## 6. Validation

| Expect | |
|---|---|
| "Organizer-tagged rows: 5 of 5 called correctly": DHN-003 30 Nov billing_batch_artifact → billing artifact ✓; GUL-014 1 Dec physical_leak_onset → physical loss suspected ✓; MDP-007 29 Nov heat_demand_surge → demand surge ✓; MDP-007 30 Nov and 1 Dec physical_leak_onset → demand plus loss ✓ | ☐ |
| Pattern model card: Test split macro-F1 **0.932**, Shifted stress test **0.79**, each with the share of normal days called a loss | ☐ |
| Duplicate detection: "Of 1 duplicate links the organizers marked, text similarity alone found 0" (honest: RPT-1003 says "no water", RPT-1001 says "low pressure") | ☐ |
| Language labels: "3 of 5 reports carry a language label that does not match their text: RPT-1020 …, RPT-1010 …, RPT-1003 …" | ☐ |

## 7. Holdout and scenario sanity (optional, uses Phase 1 tools)

| Do | Expect | |
|---|---|---|
| Data & ingest → **Run self-test**, then back to Intelligence | Validation now scores 7 rows; DMA-BRD-005's temporal card says physical loss suspected with **lower confidence** and a caveat about the estimated, copied inflow | ☐ |
| Data & ingest → upload `Data_Pack/Data_Pack/scenarios/scenario_a_billing_spike/dma_metrics_overlay.csv` | Intelligence → DMA-JTR-002 temporal finding **billing artifact** with score 0% (a billing spike is not a loss) | ☐ |
| Upload `scenarios/scenario_b_report_flood/citizen_reports_burst.csv` | Reports card for DMA-DHN-003: report cluster with 10 raw reports but only about 2–3 effective; caveat that most are social posts repeating one text; RPT-B-0005/0007/0009 placed at DMA-DHN-003 by "landmark"/"text"; RPT-B-0006 category ambiguous | ☐ |
| Reset to baseline | Back to section 3's values | ☐ |

## 8. Phase 1 review fixes (spot checks)

| Do (Data & ingest → Ingest a file) | Expect | |
|---|---|---|
| A CSV row with `NaN` or `inf` as a number | Rejected, `wrong_type` | ☐ |
| A citizen report dated `0999-01-01T00:00:00Z` or `2099-01-01T00:00:00Z` | Rejected (`bad_timestamp` / `future_timestamp`); the platform clock does not move; `/api/health` still answers | ☐ |
| A metrics row with one extra value at the end | Rejected, `column_count_mismatch` | ☐ |
| `Data_Pack/Data_Pack/samples/dma_boundaries.geojson` with entity "auto" | Detected as dma_boundaries, 2 accepted | ☐ |
| The page's Platform clock tile | Shows the BST date (e.g. "BST, 1 Dec 2025 · from RPT-1003"), no hard-coded year | ☐ |
| Top-right database pill while rows are waiting to sync | "Supabase: rows not yet synced" (amber), never "synced" while something is pending | ☐ |

## 9. Tests

```bash
docker compose run --rm -e SUPABASE_URL= api pytest -q
```

Expect **53 passed** (ingest 16, temporal 14, hydraulic, reports 8, impact). ☐

---

Not part of this phase: the ranked queue, fusion rules, crew suggestions and the Command
Center (Phase 3, in progress); the improved model ensemble (the tournament is running — the
Intelligence page will show its leaderboard when it lands).
