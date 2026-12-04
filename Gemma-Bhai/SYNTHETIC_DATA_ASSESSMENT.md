# Synthetic Data Generation Assessment & Statistical Analysis

Generated inside `Gemma-Bhai/` from inspecting `NeuraHack_2026___AI_Hackathon_Problem_Statement.pdf`, `IMPLEMENTATION_PLAN.md`, and every file in `data_pack/Data_Pack/`.  
Raw machine-readable metrics: [`dataset_stats.json`](./dataset_stats.json) · Analysis script: [`dataset_statistical_analysis.py`](./dataset_statistical_analysis.py)

---

## 1. Executive Verdict: Do We Need Synthetic Data Generation?

**YES — targeted synthetic data generation is strictly required for two specific entities (`dma_metrics` history and `dma_boundaries` polygons), and strictly NOT needed (and harmful if injected into baseline) for citizen reports, work orders, crews, pressure events, or scenarios.**

| Entity | Starter Count | Synthetic Generation Needed? | Why |
|---|---:|---|---|
| **`dma_metrics` (history)** | 17 rows (8 DMAs) | **YES — Mandatory** | 5 of 8 DMAs have only **1 row** (`std = 0`, `MAD = 0`); the other 3 have **4 rows** with anomalies already embedded. 28-day rolling baseline, CUSUM, STL, IsolationForest, Scenario A (`DMA-JTR-002`), and `holdout_injection.csv` (`DMA-BRD-005`, `DMA-UTT-011`) mathematically fail without multi-week history. Also required by Problem Statement §8 & §12. |
| **`dma_metrics` (training labels)** | 5 anomaly rows total in starter | **YES — Recommended (training-only)** | Only `3` leak, `1` billing, `1` heat row exist in starter (`+4` in scenarios, `+1` in holdout). Too few to fit an `sklearn` pattern classifier without overfitting. Synthesizing a few labelled historical episodes per DMA (distinct from organizer `ground_truth_tag`) solves this cleanly. |
| **`dma_boundaries.geojson`** | 2 of 8 polygons | **YES — Recommended (UI/Map)** | Only `DMA-GUL-014` and `DMA-MDP-007` have polygons (`0.005° × 0.005°`, ~509 m × 556 m). Generating dashed square polygons of the same size around the other 6 centroids (`generated: true`) completes the 3D DMA map. |
| **`citizen_reports`** | 5 starter + 10 Scen. B | **NO (for baseline)** | Scenario B & acceptance tests assert exact counts (`10` burst rows, `3` missing hints, `1` ambiguous). Adding synthetic reports to baseline would distort cluster counts and trigger false alerts. (Optional offline NLP unit-test fixtures only.) |
| **`work_orders`, `crews`, `pressure_events`, `critical_sites`** | 4 / 5 / 3 / 5 | **NO** | Crew capacity (`CREW-N1` = 2 acoustic jobs), WO ages (`WO-8831` = 13d), sensor coverage (only 3 DMAs have sensors), and critical-site proximity (`SITE-001` clinic 146.7 m from `GUL-014`) are calibrated for the acceptance scenarios. |
| **Hydraulics simulation** | — | **NO** | Problem Statement §12 explicitly instructs: *"Spend your engineering time on the command platform and fusion, not on research-grade hydraulics simulation."* |

---

## 2. Statistical Inspection of `data_pack/Data_Pack/`

### 2.1 Dataset Inventory
- **Baseline (`samples/`):** `8` DMAs (`dma_master.csv`), `17` metric rows (`dma_metrics.csv`), `5` citizen reports, `4` work orders, `3` pressure events, `5` critical sites, `5` crews, `8` gazetteer landmarks (`33` pipe-separated aliases), `2` boundary polygons.
- **Validation/Testing (`samples/`):** `2` partial rows in `holdout_injection.csv`, `6` malformed rows in `invalid_ingest.csv`.
- **Scenarios (`scenarios/A..E`):** `5` metric overlay rows across A/B/D/E, `10` burst citizen reports (B), `3` sensor statuses + `2` flag-only overlays (C), `1` work order closure JSON (E).

### 2.2 DMA Master & Spatial Statistics (`n = 8` DMAs)
- **Population (`population_est`):** sum `315,000`, min `12,000` (`DMA-MOT-012`), max `61,000` (`DMA-MDP-019`), mean `39,375.0`, std `15,610.78`, median `40,000.0`, MAD `10,000.0`, CV `0.3965`.
- **Pipe length (`pipe_km_est`):** sum `131.1 km`, min `8.3 km`, max `24.5 km`, mean `16.39 km`, std `5.64 km`, median `16.65 km`, MAD `4.80 km`.
- **Population density (`pop / pipe_km`):** median `2,494.9 / km` (tightly clustered: MAD `59.3`, except commercial `DMA-MOT-012` at `1,445.8 / km`).
- **Provided Polygons (`2/8`):** both `DMA-GUL-014` (`508.9 m × 556.0 m`, `0.2829 km²`) and `DMA-MDP-007` (`508.7 m × 556.0 m`, `0.2828 km²`) are exact `0.005° × 0.005°` bounding boxes around their centroids.
- **Critical Sites (`5` total across `4` DMAs):** `2` clinics, `2` schools, `1` hospital (`SITE-005` in `DMA-JTR-002`, `143.0 m` from centroid). `DMA-GUL-014` has `SITE-001` clinic (`146.7 m`) and `SITE-002` school (`240.3 m`). `4` DMAs (`BRD-005`, `MDP-019`, `MOT-012`, `UTT-011`) have `0` critical sites.

### 2.3 DMA Metrics Time-Series & Why Baselines Currently Fail (`n = 17` rows)

| DMA | Rows (`n`) | Clean (`ok`) Rows | Date Range | Night Flow (kL/h) | Inflow (kL/d) | Cons. (kL/d) | Apparent Loss (kL/d) | First-Day NF Share (`NF*24/Inflow`) | Tags Present |
|---|---:|---:|---|---|---|---|---|---:|---|
| `DMA-GUL-014` | 4 | 4 | Nov 28–Dec 01 | 18.2 → 21.5 (med 19.45, std 1.40) | 735 → 778 | 700 → 706 | 35 → 72 | 59.43% | 3 untagged, 1 `physical_leak_onset` |
| `DMA-DHN-003` | 4 | 3 | Nov 28–Dec 01 | 12.3–12.5 (med 12.4, std 0.08) | 390.0–392.0 | 380.2–520.8 | -129.3 to +10.2 | 76.31% | 3 untagged, 1 `billing_batch_artifact` |
| `DMA-MDP-007` | 4 | 4 | Nov 28–Dec 01 | 15.0 → 23.4 (med 19.0, std 4.63) | 520 → 715 | 510 → 555 | 10 → 160 | 69.23% | 1 untagged, 1 `heat_demand_surge`, 2 `physical_leak_onset` |
| `DMA-JTR-002` | 1 | 1 | Dec 01 | 14.1 (`std=0`) | 460.0 | 445.0 | 15.0 | 73.57% | 1 untagged |
| `DMA-UTT-011` | 1 | 1 | Dec 01 | 11.2 (`std=0`) | 405.0 | 398.0 | 7.0 | 66.37% | 1 untagged |
| `DMA-BRD-005` | 1 | 1 | Dec 01 | 8.5 (`std=0`) | 400.0 | 378.0 | 22.0 | 51.00% | 1 untagged |
| `DMA-MOT-012` | 1 | 1 | Dec 01 | 7.1 (`std=0`) | 250.0 | 238.0 | 12.0 | 68.16% | 1 untagged |
| `DMA-MDP-019` | 1 | 1 | Dec 01 | 16.2 (`std=0`) | 600.0 | 590.0 | 10.0 | 64.80% | 1 untagged |

**Key quantitative observations:**
1. **Zero variance / zero history on 5 DMAs:** `JTR-002`, `UTT-011`, `BRD-005`, `MOT-012`, `MDP-019` have `n = 1` (`std = 0`, `MAD = 0`). Any z-score or 28-day baseline computation divides by zero or falls back to global priors.
2. **Contaminated short window on the other 3 DMAs:** Even on `GUL-014` (`n=4`) and `MDP-007` (`n=4`), `GUL-014` is rising every single day (`18.2 → 19.1 → 19.8 → 21.5`), and `MDP-007` only has **1 normal day** (`15.0` on Nov 28) before heat surge (`Nov 29`) and leak onset (`Nov 30–Dec 01`). Using `median` of those 4 rows gives `19.45` for `GUL-014` (only `+10.5%` on Dec 01 instead of the `+18.1%` acceptance test against `18.2`!) and `19.0` for `MDP-007` (masking the `15.0 → 23.4` `+56%` jump!).
3. **Hard invariant verified:** `night_flow_kl_h < inflow_kl / 24` holds in **100% of rows** across starter + scenarios A/B/D/E (`0` violations). On clean days, `night_flow * 24 / inflow` sits between `51.00%` and `76.31%` (global median `68.16%`).
4. **Synthetic scale calibration:** Per-capita consumption on starter rows is `9.27–19.83 L/person/day` (mean `13.09`). As Problem Statement §12 warns, absolute levels are synthetic, so generated history **must anchor to each DMA's own first clean starter day** rather than real-world Dhaka WASA per-capita norms (~140 L/p/d).
5. **Label scarcity for ML:** Combining starter + scenarios + holdout yields only `5` `physical_leak_onset`, `2` `billing_batch_artifact`, `2` `heat_demand_surge`, and `15` normal/ok rows (`24` rows total across all files).

### 2.4 Citizen Reports, Gazetteer, Pressure, Work Orders, Crews
- **Starter reports (`n = 5`):** `4,604 min` (~3.2 days) span; channels `2 social, 1 app, 1 call_center, 1 ward_booth`; **2 of 3 `en`-labelled reports (`RPT-1010`, `RPT-1020`) are actually Banglish** (`Mirpur 10 e shower e pani kom`, `Dhanmondi road e matro trickle`); `1` missing lat/lon; `1` explicit `duplicate_of`.
- **Scenario B burst (`n = 10`):** all `10` arrive in an **18-minute window** (`17:00Z–17:18Z`); `8` are `social`; `4` have explicit `duplicate_of` (`RPT-B-0001`), while others are unlinked near-duplicates; `3` lack `dma_id_hint`; `7` lack `lat/lon`; `1` (`RPT-B-0006`) is self-contradictory (`জলাবদ্ধতা না পানি নেই`).
- **Gazetteer (`n = 8`, `33` aliases):** covers all 8 DMAs; zero exact-alias collisions, but substring ambiguity exists (`Mirpur` vs `Mirpur-10`/`Mirpur-12`; `Dhanmondi` vs `Dhanmondi 27`).
- **Pressure events (`n = 3`) & Sensors:** only **3 DMAs** (`GUL-014`, `MDP-007`, `DHN-003`) have any pressure events/sensors; the other **5 DMAs have zero pressure records**.
- **Work orders (`n = 4`):** `4` DMAs covered; `2` rows have literal string `"null"` in `assignee_role`; SLA remaining `36–120 h`.
- **Crews (`n = 5`):** only **1 crew** (`CREW-N1`, `acoustic_survey`, `max_jobs_per_shift = 2`) is `available`; `CREW-N2` is `busy`; `CREW-D1..D3` are `off_shift`.
- **`invalid_ingest.csv` (`n = 6`):** 6 distinct schema/referential violations (negative consumption `-50.0`, invalid timestamp `not-a-timestamp`, unknown DMA `DMA-XXX-999`, unknown flag `unknown_flag`, non-numeric `abc`, empty `dma_id`).
- **`holdout_injection.csv` (`n = 2`):** missing required schema fields `metered_consumption_kl`, `data_quality_flags` (and `inflow_kl`), requiring last-known imputation + `estimated` flag.

---

## 3. Recommended Synthetic Data Generation Design (Awaiting Approval)

If approved, generate **only** the following deterministic, clearly labelled data (leaving all organizer files untouched):

1. **`dma_metrics` 60-day pre-starter history (`8 × 60 = 480` rows, seed-fixed):**
   - Date window: 60 days immediately preceding each DMA's earliest starter row (e.g., `2025-09-29` to `2025-11-27` for the 3 multi-day DMAs; `2025-10-02` to `2025-11-30` for the 5 single-day DMAs).
   - Anchor level: each DMA's earliest clean starter row (`2025-11-28` for `GUL-014`, `DHN-003`, `MDP-007`; `2025-12-01` for the remaining 5). Specifically ensures `DMA-GUL-014`'s 28-day clean median is `~18.2 kL/h` so `21.5 kL/h` reads `+18.1%`.
   - Weekly seasonality (`±3–5%` consumption/inflow, `±1.5–2.5%` night flow) + small Gaussian noise (`σ ≈ 1–2%`), clipped so `night_flow_kl_h < inflow_kl / 24` in 100% of rows and `metered_consumption_kl >= 0`, `inflow_kl >= 0`.
   - Metadata flags: `is_generated = true`, `source = generated_v1`.
   - Historical labelled episodes (in the first 32 days of the 60-day window so the **last 28 days before starter remain clean** for the rolling baseline!): per DMA, inject ~1 `billing_batch` day, ~2 `heat_demand_surge` days, and ~2 `repaired_leak` onset-to-recovery days, tagged with an internal training label column (`synthetic_pattern_label`, never mixed with organizer `ground_truth_tag`). This gives `~40+` labelled anomaly training rows and `~440` clean normal rows for `IsolationForest` + `sklearn` pattern classification without touching the 28-day clean baseline window!
2. **`dma_boundaries` missing 6 polygons (`6` GeoJSON features):**
   - `0.005° × 0.005°` squares centered at each of the 6 missing DMAs' `(centroid_lat, centroid_lon)`, flagged `generated: true`.
