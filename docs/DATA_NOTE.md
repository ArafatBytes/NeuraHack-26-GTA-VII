# Data note

Required by the problem statement (section 12). It says what data Probaho uses, what we generated, how
each scenario file is applied, how the models were evaluated, and what the data cannot tell you.
Detail lives in [`INGEST.md`](INGEST.md) (rules) and `Gemma-Bhai/DATA_NOTE.md` (generator method).

> **All data is synthetic.** The organizers' Data_Pack is invented, and everything we generated on top of it
> is labelled generated. Nothing maps to real WASA assets, customers or SCADA readings.

## 1. What the platform uses

| Source | What | How it is marked |
|---|---|---|
| Organizers' Data_Pack (`Data_Pack/Data_Pack/`) | 8 DMAs, 17 starter metric rows, 5 citizen reports, 4 work orders, 3 pressure events, 5 critical sites, 5 crews, 8 gazetteer entries, polygons for 2 DMAs, five scenario bundles | Rows unchanged; `source = starter` (scenario rows `scenario_*`, uploads `upload`) |
| Generated live history | `backend/app/data/live_history.csv`: 480 rows, 60 normal days per DMA, ending the day before each DMA's first starter row | `source = generated_v1`, `is_generated = true`; drawn in a different style with a legend in the charts |
| Generated DMA squares | 6 DMAs have no polygon in the pack; we draw a square of the same size around each centroid | `generated = true`; drawn dashed with a legend |
| Organizer `ground_truth_tag` | Present on a few metric rows and in the holdout file | Stripped at the ingest boundary into a validation-only store; no ranking code reads it |

The generated history is **normal behaviour only**. No generated leak, billing artifact or surge exists in
the running platform; every event the platform shows comes from organizer rows or from an upload.

## 2. Generated history (the baseline extension)

Why: the starter metrics have four days for three DMAs and one day for the other five, so a 28-day baseline
cannot exist without extending it. Original rows are never touched.

- **Per DMA, 60 daily UTC rows** ending at `first_real_day - 1 day`.
- **Anchoring:** the level is tied to the DMA's first clean starter row. A sampling check requires the
  last-28-day median and the baseline-window median (`[first_real_day - 35 d, first_real_day - 8 d]`) of
  every metric to sit within 0.8% of the starter value, so the organizers' deltas (for example GUL-014
  night flow +18% on 1 Dec) read correctly against the generated baseline.
- **Shape:** weekly sinusoid of at most 2% (night flow at most 1%), daily Gaussian noise about 1.2%
  (3.5% on apparent loss, floored positive). `inflow = metered + apparent loss`. Night flow is generated
  independently and kept below `inflow / 24` after rounding.
- **Seed:** generator default seed 42; live history uses `seed + 101`. Same seed gives byte-identical output
  (check 8 of the generator's 12 checks).
- **Reproduce:** `python Gemma-Bhai/generate_data.py` (pinned numpy and pandas versions in `backend/requirements.txt`).

## 3. Offline training corpora (never loaded into the platform)

Used only to train and evaluate the temporal role's pattern classifier. Features come from the same
`backend/app/features.py` the platform uses, so training and inference cannot drift apart.

| | Training corpus | Shifted stress corpus |
|---|---|---|
| Fictional DMAs (`SYN-*` / `SHF-*`) | 2,000 | 300 |
| Days per DMA | 120 (about 237,600 rows) | 120 (about 35,280 rows) |
| Splits | 70 / 15 / 15 train / val / test, **by DMA** | whole corpus is a stress test |
| Daily noise | 0.5% to 4% | 3% to 7% |
| Apparent loss (% inflow) | 1.5% to 12% | 8% to 20% |
| Weekly seasonality | 0% to 8% | 5% to 12% |
| Leak size (% normal inflow) | 3% to 35% | 3% to 12% |
| Stale / missing / blank-inflow rates | 2% / 1% / 1% | 4% / 2% / 2% |

Each DMA has a 42-day event-free warm-up, then 0 to 4 events (20% of DMAs have none, only hard negatives
such as a one-day night-flow spike). Event archetypes and our labels (**ours**, not the organizers'):

| Label | How it is generated |
|---|---|
| `physical_loss_suspected` | Added inflow leak, sudden or ramped over 3 to 21 days; night flow rises by `k x leak / 24`, `k` in [1.0, 2.5]; some leaks are repaired. Early ramp days under 2% of inflow are marked `label_ambiguous` and labelled normal |
| `billing_artifact` | Metered consumption jumps 20% to 50% for 1 to 3 days; inflow and night flow flat, so apparent loss goes negative. Flag `billing_batch` on about 70% of these rows and a noisy 0.5% of normal rows |
| `demand_surge` | Metered and inflow rise together by 5% to 20% for 7 to 10 days; night flow and loss flat |
| `demand_plus_loss` | An established leak overlapping a surge, effects summed |
| `normal` | Everything else, including hard negatives |

Seeds: corpus A uses seed 42 (train / shifted at `+202` / `+303`); a second shifted corpus B uses seed 7 and is
held out for the final model report.

## 4. How each scenario file is applied

All scenario rows go through the same ingest path as any upload (coerce, validate, reference-check) and are
idempotent upserts, so scenarios compose and **Reset to baseline** restores a clean state.

| Scenario | File(s) | How it is applied |
|---|---|---|
| **A** billing spike | `dma_metrics_overlay.csv` (JTR-002, 2 Dec, `billing_batch`) | Metric row upsert, key `(dma_id, ts, obs_kind)`. Consumption up, inflow flat, loss negative: the artifact signature. JTR-002's existing leak work order is left untouched |
| **B** report flood | `citizen_reports_burst.csv` (10 reports), `dma_metrics_overlay.csv` (DHN-003, 18:00Z) | Reports upserted by `report_id`. The 18:00Z metric row is an **intraday point-in-time check** (`obs_kind = intraday_check`): it refreshes freshness and never replaces the day's row or enters the baseline |
| **C** stale pressure | `pressure_feed_status.json` (validated against its schema; it carries both the sensor states and a flag-only `dma_metric_overlay`) | Each sensor's `feed_status` and `last_live_at` applied: SNS-GUL-14A (GUL-014) stale since 14:32Z, SNS-MDP-07B (MDP-007) offline since 10:05Z, SNS-DHN-03 live; global ingest status `degraded`. Overlay rows have flags but no values, so the DMA's last known values are carried forward with their **original observation time**; the overlay `ts` is recorded as `flags_applied_at` |
| **D** combined stress | `dma_metrics_overlay.csv` (MDP-007, 2 and 3 Dec) | Metric rows upserted; the temporal role decomposes the inflow rise into demand and loss shares |
| **E** closure | `work_order_update.json`, `dma_metrics_normalize.csv` | Partial update merged into WO-8831 by `wo_id`; fields it does not carry (the assignee) are kept; status, closure time, resolution code and notes written to the work-order audit, and the linked case, if one is open, is resolved. The normalised GUL-014 row is a new observation, so the closed leak becomes recovery (F10) |

Scenarios are replayed from `/app/scenarios`, `POST /api/scenarios/replay` or the CLI (`scenario B C`); the same
files can also be uploaded by hand.

## 5. Evaluation protocol for the pattern model

Fixed in `backend/train/common.py`, so every candidate is scored identically and nothing leaks:

| Split | Source | Used for |
|---|---|---|
| `train` | corpus A, 70% of DMAs | fitting (ambiguous labels dropped) |
| `val` | corpus A, 15% | hyperparameters, calibration, stacking, conformal sets |
| `shifted_A` | corpus A stress set | selection (together with val) and the false-alarm check |
| `test` | corpus A, 15% | in-distribution report; never used to choose anything |
| `shifted_B` | corpus B (seed 7) | out-of-distribution headline; never used to choose anything |

Headline metric: macro-F1 over the five classes, plus per-class precision / recall, the false-alarm rate on
normal days, log loss and the confusion matrix. The tournament scored 15 members and 36 ensemble
configurations (boosting, forests, logistic regression, multi-day context features, soft vote and stacking,
calibration, conformal sets, an anomaly ensemble) with that protocol; each candidate's scores are in
`backend/train/candidates/<name>.json`, summarised in `backend/train/LEADERBOARD.md`. The platform runs the
winner, **pattern_v2** (`vote_eq:top3`): an equal vote of ExtraTrees, XGBoost and a spline logistic regression
over 13 base and 13 causal context features, temperature-scaled (0.8712) with class-conditional
split-conformal 90% sets. Test macro-F1 0.960; `shifted_B` macro-F1 0.877 and 0.37% false alarms on normal
days (v1, gradient boosting: 0.808 and 2.42%); ECE 0.009; 90% sets cover 95.3% at a mean size of 1.03. These
are shown live on the Intelligence page and `GET /api/validation`. On the organizers' own 5 tagged rows it
calls 4 correctly, and its 90% set contains all 5. The miss is MDP-007 on 29 Nov (`heat_demand_surge`, metered
and inflow both +7%): normal 77%, demand surge 23%. These rows are shown with a plain
small-sample warning: 5 rows prove nothing about generalisation.

## 6. Assumptions

1. Change against the DMA's **own** baseline is what matters, not levels; the organizers say night-flow figures are not realistic ratios.
2. A day with night flow more than 5% above baseline **and** apparent loss up by more than 2% of baseline inflow is a suspected-loss day and is kept out of the baseline, so a long leak cannot become its own baseline.
3. Platform "now" is the latest ingested event (2025-12-01 22:14 BST at baseline), because the data is replayed and wall-clock staleness would make everything stale.
4. Reports are suspicion, not measurement: a viral post counts as roughly one observation (channel-credibility weighted effective count).
5. `zone_code` is not geography (`GUL` is Mohammadpur). Reports are placed only by gazetteer alias, `dma_id_hint` or coordinates.
6. Holdout rows lack consumption and inflow; the self-test completes them from the DMA's last known row, flags them `estimated`, and scores the result as a documented test.

## 7. Limitations (honest list)

- **Synthetic everything.** Real networks have asset-specific noise, transients and seasonality we did not model. The shifted corpora test robustness, not realism.
- **Daily granularity.** One night-flow minimum and one inflow total per day; no intraday hydrographs, so a leak shorter than a day or intra-day timing is invisible.
- **No hydraulic solver.** No network topology, no pressure-dependent leakage (FAVAD), no reservoir dynamics. Leaks are linear inflow additions; DMAs are independent (no inter-DMA transfers).
- **Pressure has no nominal.** The data gives pressure events and kPa during an event but no normal pressure per DMA, so kPa is reported as evidence and never scored; severity labels and duration drive the score.
- **SLA hours are not aged.** `sla_hours_remaining` is a snapshot number on the work order, not a countdown that keeps running as the platform clock advances. We show the stored value and the work-order age (computed at the platform clock) separately, and do not claim a breach we cannot compute.
- **Gazetteer is incomplete.** Eight entries; a landmark with no alias match, or an alias matching two DMAs (for example "Mirpur"), goes to human triage instead of being guessed.
- **Small organizer evidence.** Five tagged rows and one explicit duplicate link; text similarity alone recovers 0 of 1 (the pair says "no water" versus "low pressure"). We report that as it is.
- **Only two real polygons.** Six DMA outlines are generated squares and are drawn as such.
- **Baseline freeze.** While a DMA stays in suspected-loss state its baseline is frozen, so a permanent, legitimate change in loss needs a human to review it.
- **Language labels are unreliable** in the pack; we detect the language ourselves, keep the supplied label, and show mismatches.
