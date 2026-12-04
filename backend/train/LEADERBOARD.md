# Pattern model tournament: leaderboard and the pattern_v2 choice

The temporal role labels each DMA-day as one of five patterns: `normal`, `physical_loss_suspected`,
`billing_artifact`, `demand_surge` or `demand_plus_loss`. The old model, `pattern_v1`, is a single HistGradientBoosting model on 13 features.
This page lists every model trained to replace it, how they were compared, and what ships as `pattern_v2`.

## Protocol

| split | rows | source | used for |
|---|---|---|---|
| train | ~163k | corpus A (generator seed 42), 1,400 DMAs | fitting members |
| val | 34,821 | corpus A, 300 other DMAs | early stopping, vote weights, stacker, temperature, conformal threshold |
| shifted_A | 33,683 | corpus A, shifted generator (about 2x noise, smaller leaks) | **selection only** (with val) |
| test | 34,822 | corpus A, 300 other DMAs | report only |
| shifted_B | 33,650 | corpus B (seed 7, never seen), shifted | **report only: the headline out-of-distribution number** |

- Rows with ambiguous labels are excluded everywhere.
- Every model was compared by `selection_score = 0.5 × shifted_A macro-F1 + 0.3 × val macro-F1 − 2 × shifted_A false-alarm rate`.
- A **false alarm** is a true-normal day predicted as a loss (physical loss or demand + loss), which would send a crew out for nothing.
- Ensemble val scores are **out-of-fold**: anything learned on val (weights, stacker, temperature) is fitted in 5 folds grouped by DMA.
- test and shifted_B were never used to fit, tune or choose anything.

## What was trained (15 members, 4 views of the same day)

| member | from | model | features |
|---|---|---|---|
| boost_hgb / boost_lgbm / boost_xgb | t_boosting.py | HistGB / LightGBM / XGBoost, 8-config search each | 13 base |
| boost_*_z | t_boosting.py | the same, plus 4 noise-scaled deviations | 13 + 4 |
| div_rf / div_et / div_logreg / div_mlp | t_diverse.py | RandomForest, ExtraTrees, spline logistic regression, MLP | 13 base |
| ctx_lgbm / ctx_hgb | t_context.py | LightGBM / HistGB | 13 + 13 context features (features_extra.py) |
| **ens_ctx_et** | t_ensemble.py | ExtraTrees (100 trees, leaf ≥ 10) | 13 + 13 context |
| **ens_ctx_xgb_z** | t_ensemble.py | XGBoost, boost_xgb_z's config, early-stopped on val (158 trees) | 13 + 13 context + 4 noise-scaled |
| **ens_ctx_logreg** | t_ensemble.py | spline logistic regression, div_logreg's config | 13 + 13 context |

The last three exist because only two members saw the context features, and those features were the biggest gain in the tournament.
They reuse the configurations other tasks had already selected on val + shifted_A; none was tuned here.
(The anomaly detector `anomaly_v2` is a separate model and is not part of this table.)

## Single members (sorted by selection score)

| candidate | val F1 | test F1 | shifted_A F1 | shifted_B F1 | FA shifted_A | FA shifted_B | log loss val | log loss shifted_B | selection |
|---|---|---|---|---|---|---|---|---|---|
| **ens_ctx_et** | 0.9573 | 0.9555 | 0.8584 | 0.8664 | **0.0011** | **0.0012** | 0.0515 | 0.1777 | 0.7142 |
| ens_ctx_xgb_z | 0.9635 | 0.9612 | 0.8659 | **0.8770** | 0.0054 | 0.0063 | 0.0400 | 0.1615 | 0.7112 |
| ens_ctx_logreg | 0.9592 | 0.9570 | 0.8591 | 0.8620 | 0.0049 | 0.0053 | 0.0458 | 0.1889 | 0.7075 |
| ctx_lgbm | 0.9634 | 0.9606 | 0.8605 | 0.8687 | 0.0070 | 0.0087 | 0.0401 | 0.1819 | 0.7053 |
| ctx_hgb | 0.9628 | 0.9596 | 0.8564 | 0.8659 | 0.0097 | 0.0112 | 0.0422 | 0.2122 | 0.6976 |
| div_et | 0.9267 | 0.9238 | 0.7976 | 0.8136 | 0.0029 | 0.0032 | 0.0866 | 0.2368 | 0.6710 |
| boost_xgb_z | 0.9331 | 0.9348 | 0.8080 | 0.8198 | 0.0100 | 0.0096 | 0.0687 | 0.2214 | 0.6639 |
| boost_hgb_z | 0.9336 | 0.9347 | 0.8056 | 0.8178 | 0.0098 | 0.0094 | 0.0708 | 0.2477 | 0.6633 |
| div_rf | 0.9316 | 0.9272 | 0.7951 | 0.8075 | 0.0069 | 0.0072 | 0.0746 | 0.2450 | 0.6632 |
| boost_lgbm_z | 0.9343 | 0.9344 | 0.8039 | 0.8173 | 0.0097 | 0.0097 | 0.0682 | 0.2252 | 0.6628 |
| div_mlp | 0.9270 | 0.9255 | 0.7877 | 0.7988 | 0.0058 | 0.0064 | 0.0778 | 0.2977 | 0.6603 |
| div_logreg | 0.9332 | 0.9315 | 0.7974 | 0.8117 | 0.0101 | 0.0101 | 0.0725 | 0.2667 | 0.6585 |
| boost_lgbm | 0.9333 | 0.9314 | 0.7940 | 0.8101 | 0.0194 | 0.0193 | 0.0698 | 0.2655 | 0.6382 |
| boost_xgb | 0.9324 | 0.9312 | 0.7944 | 0.8106 | 0.0205 | 0.0193 | 0.0703 | 0.2697 | 0.6359 |
| boost_hgb | 0.9318 | 0.9323 | 0.7940 | 0.8124 | 0.0231 | 0.0224 | 0.0715 | 0.2866 | 0.6303 |
| *pattern_v1 (baseline)* | 0.9327 | 0.9323 | 0.7900 | 0.8083 | 0.0245 | 0.0242 | 0.0710 | 0.2859 | 0.6258 |

## Ensembles (top of 36 configurations)

- **Methods:** equal-weight soft vote (`vote_eq`); soft vote with weights fitted to minimise val log loss (`vote_opt`); and a multinomial logistic-regression stacker on the members' log-probabilities (`stack`).
- **Member pools:** `topk` takes the top k members by selection score. `divk` takes the top k after dropping near-duplicates, meaning members whose val errors correlate above 0.9 with one already picked.

| ensemble | val F1 (OOF) | test F1 | shifted_A F1 | shifted_B F1 | FA shifted_A | FA shifted_B | log loss shifted_B | selection | MB |
|---|---|---|---|---|---|---|---|---|---|
| vote_eq:top3 (et + xgb_z + logreg, all ctx) | 0.9621 | 0.9600 | 0.8668 | 0.8766 | 0.0031 | 0.0037 | 0.1567 | **0.7158** | 9.4 |
| vote_eq:top2 (et + xgb_z) | 0.9633 | 0.9607 | 0.8651 | 0.8774 | 0.0036 | 0.0047 | 0.1580 | 0.7143 | 9.3 |
| **single: ens_ctx_et (final)** | 0.9573 | 0.9555 | 0.8584 | 0.8664 | **0.0011** | **0.0012** | 0.1777 | 0.7142 | 8.5 |
| vote_eq:top4 (+ ctx_lgbm) | 0.9624 | 0.9609 | 0.8666 | 0.8763 | 0.0039 | 0.0040 | 0.1566 | 0.7142 | 10.5 |
| vote_eq:top5 (+ ctx_hgb) | 0.9640 | 0.9613 | 0.8665 | 0.8746 | 0.0051 | 0.0056 | 0.1582 | 0.7123 | 11.5 |
| stack:top4 | 0.9620 | 0.9615 | 0.8648 | 0.8755 | 0.0045 | 0.0057 | 0.1799 | 0.7120 | 10.5 |
| vote_opt:top3 | 0.9635 | 0.9616 | 0.8655 | 0.8772 | 0.0051 | 0.0061 | 0.1568 | 0.7116 | 9.4 |
| stack:top3 | 0.9625 | 0.9600 | 0.8651 | 0.8770 | 0.0056 | 0.0065 | 0.1751 | 0.7101 | 9.4 |
| vote_eq:div4 (et + xgb_z + div_et + boost_xgb_z) | 0.9539 | 0.9510 | 0.8492 | 0.8596 | 0.0043 | 0.0047 | 0.1715 | 0.7022 | 47 (too big) |

All 36 configurations, with their members, are in `backend/app/models/pattern_v2.json` under `leaderboard_ensembles`.

## Final choice: `ens_ctx_et`, kept with a two-model advisory team

The rule was written before the first run:
1. Pick the best selection score among configurations under 15 MB.
2. Within 0.005 of it, prefer the fewest shifted_A false alarms (to within 0.001).
3. After that, prefer the simplest model.

How it played out:
- The best score is the 3-member equal vote at 0.7158.
- Nine configurations are within 0.005 of it. ExtraTrees on context features has a third of their false alarms (0.11% vs 0.31% on shifted_A) and is the only one with the lowest rate, so it wins.
- shifted_B, which was never used, confirms the trade: 0.12% false alarms vs 0.37%, for 0.010 less macro-F1.

What ships in `pattern_v2.joblib` (9.4 MB):
- **Decision:** `ens_ctx_et` with weight 1 and temperature 0.756.
- **Advisors:** `ens_ctx_xgb_z` and `ens_ctx_logreg` with weight 0. They only feed `disagreement()`, so the second opinion is available without changing the decision.
- **Switching to the vote:** `python t_ensemble.py vote_eq:top3` ships the vote instead (tested). The JSON records both the rule's pick and the override.

### pattern_v2 against pattern_v1 (report-only splits)

| | test macro-F1 | test false alarms | shifted_B macro-F1 | shifted_B false alarms | shifted_B log loss |
|---|---|---|---|---|---|
| pattern_v1 | 0.9323 | 0.03% | 0.8083 | 2.42% | 0.286 |
| **pattern_v2 (ens_ctx_et, calibrated)** | **0.9555** | **0.02%** | **0.8664** | **0.12%** | **0.171** |
| best vote (vote_eq:top3, not shipped) | 0.9600 | — | 0.8766 | 0.37% | 0.157 |

Per-class F1 on shifted_B, pattern_v1 → pattern_v2:
- normal: 0.955 → 0.973
- physical loss: 0.861 → 0.925
- billing: 0.996 → 0.997
- **demand surge: 0.551 → 0.661**
- **demand + loss: 0.679 → 0.777**

The vote would reach 0.690 on demand surge and 0.794 on demand + loss.

## Calibration, uncertainty and disagreement (final model)

**Temperature scaling (fitted on val).** T = 0.756: ExtraTrees averages leaf frequencies, so it is under-confident and the temperature sharpens it.

| split | ECE before | ECE after | log loss before | log loss after |
|---|---|---|---|---|
| test | 0.0116 | 0.0020 | 0.0516 | 0.0467 |
| shifted_B | 0.0258 | 0.0064 | 0.1777 | 0.1713 |

The 3-member vote is already well calibrated (shifted_B ECE 0.005), and its own val-fitted temperature (0.87) makes it slightly worse under shift (0.009).

**Conformal sets (split LAC, 90% target, thresholds from half of val's DMAs).**
- **Marginal LAC** returns a single class on every row, because the model is already right on more than 90% of rows. It still covers only 71% of shifted surge days.
- **Class-conditional (Mondrian) LAC** sets one threshold per true class and is what the runtime uses. It adds a second class only where needed: "normal, possibly a surge".

| split | coverage | mean set size | surge coverage | demand + loss coverage |
|---|---|---|---|---|
| val (other half) | 0.990 | 1.015 | 0.931 | 0.953 |
| test | 0.989 | 1.016 | 0.939 | 0.918 |
| shifted_A | 0.952 | 1.055 | 0.849 | 0.771 |
| shifted_B | 0.951 | 1.054 | 0.851 | 0.787 |

**Disagreement.** Defined as the standard deviation of P(loss) across the 3 team members.

| split | disagreement on wrong rows | on right rows | AUROC for flagging errors | AUROC of 1 − max probability |
|---|---|---|---|---|
| test | 0.016 | 0.002 | 0.84 | 0.96 |
| shifted_B | 0.044 | 0.014 | 0.75 | 0.90 |

Disagreement is clearly higher on mistakes but is a weaker error flag than the model's own confidence. Use it as a second opinion ("the team disagrees"), not as the primary uncertainty.

**Inference.** Single-threaded, all three members, temperature and sets included:

| input | time |
|---|---|
| 8 rows | 13 ms |
| 500 rows, features already computed | 24 ms |
| 500 raw rows, including `compute_extra` | 30 ms |

The runtime reproduces every split's evaluated probabilities, and reproduces shifted_B from raw rows. It loads in a fresh process with only `backend/` on the path.

## What helped, what did not

**Helped**
- **Context features (features_extra.py).** By far the biggest gain: every context member beats every base-feature member by about 0.05 shifted macro-F1.
- **ExtraTrees on context features.** Lowest false alarms of any model (0.11–0.12%) at context-level F1.
- **XGBoost on context + noise-scaled features.** Best single shifted_B F1 (0.877). The two levers stack.
- **Equal-weight voting** of 2–3 different context members: best selection score and best shifted log loss.

**Did not help**
- **Optimised vote weights.** They put 0.91–0.95 of the weight on the val-early-stopped XGBoost, whose val log loss is slightly optimistic. The result is about XGBoost alone, with more false alarms than equal weights.
- **Stacking.** Never beat the equal vote, and its shifted log loss was clearly worse (0.17–0.20 vs 0.157). The meta-learner is too confident out of distribution.
- **Adding base-feature models for diversity.** Their errors are only weakly correlated with the context models' (about 0.7), but they are about 0.05 F1 weaker. No mix that included them scored higher than the same mix without them, and the low-false-alarm `div_et` is 37 MB.
- **Temperature on an already calibrated vote.** It fits val and slightly hurts under shift.

## Honest limits

- **Synthetic data.** All data comes from the team's generator. shifted_A and shifted_B are two shifted draws from the same generator family, not real DMAs. The numbers show robustness to the shifts we simulated (about 2x noise, smaller leaks), nothing more.
- **shifted_A is optimistic.** It was used for selection, so its scores are slightly flattering. shifted_B is the clean out-of-distribution number.
- **Some val scores are slightly optimistic.** Members early-stopped on val (all boosting members, ctx_lgbm, ens_ctx_xgb_z) have slightly optimistic val numbers.
- **Configurations were not re-tuned on context features.** The three `ens_ctx_*` members reuse configurations chosen for base features. ExtraTrees was cut to 100 trees with leaves of at least 10 to fit 15 MB.
- **Small surges remain hard.** Under shift, demand surges of 8% or less sit inside 3–7% daily noise. Surge F1 stays around 0.66–0.69 and surge conformal coverage around 0.85, below the 90% target. Coverage holds in distribution and degrades under shift.
- **Context features need history.** Pass each DMA's whole stored history, at least 60 days and ideally 90, not a 35-day slice. A day's baselines reach back 35 days, and further when leak days are excluded, and its CUSUM needs 13 days more. Last-day labels on shifted_B match the full-history labels on 80% of days with 36 days, 94% with 45, 99.3% with 60 and 100% with 90. The 3-day means do not reset after a repair (see features_extra.py).
- **Context features are required.** Without `EXTRA_COLUMNS` or the raw `dma_id` / `ts` / `data_quality_flags` columns, the runtime warns and fills the context features with NaN. shifted_B macro-F1 then falls from 0.866 to 0.530, almost every day is called normal, and nothing crashes.

## Independent verification

These checks ran in fresh containers with only `backend/app` mounted at `/srv/app`, as in the API image.

**Metrics recomputed from the raw corpus files.** The runtime computed `compute_extra` itself, and every reported number matched to 0.0004 or better:

| | test macro-F1 | test FA | test ECE | test conformal coverage / set size | shifted_B macro-F1 | shifted_B FA | shifted_B ECE | shifted_B conformal coverage / set size |
|---|---|---|---|---|---|---|---|---|
| pattern_v1 | 0.9323 | 0.0003 | 0.0028 | – | 0.8083 | 0.0242 | 0.0415 | – |
| pattern_v2 | 0.9555 | 0.0002 | 0.0020 | 0.989 / 1.016 | 0.8664 | 0.0012 | 0.0064 | 0.951 / 1.054 |

anomaly_v2 on shifted_B scored AUROC 0.959, AP 0.953 and 0.11% false alarms at p99, all as reported.

**Leakage.** I read every `t_*.py`:
- test and shifted_B only receive predictions after each choice is made.
- Early stopping, weights, the stacker, the temperature and the conformal thresholds use val. Selection uses val + shifted_A.
- Ambiguous rows are dropped before any fit.
- No DMA appears in more than one of train, val and test.

**Causality of `compute_extra`.** None of these changed a row up to day t (difference 0 in every case):
- cutting 120 shifted_B DMAs at 5 random days each;
- cutting 3 DMAs after every possible day;
- tripling a DMA's values after day t;
- shuffling the row order.

`compute_features` on raw rows equals the corpus feature file exactly.

**Robustness.** Every one of these inputs gives finite probabilities that sum to 1:
- all-NaN features or raw values, a single row, an empty frame;
- missing raw columns, NaN flags, stale / estimated / list-form flags, flag-only rows;
- ±inf values, duplicate days, `Timestamp` values in `ts`, and strings or `None` as features.

Fixed in `app/ensemble.py`:
- An empty frame used to crash.
- A frame with neither `EXTRA_COLUMNS` nor `dma_id` / `ts` / `data_quality_flags` used to raise `KeyError`. It now warns and uses NaN context features.
- Added `anomaly_score()`, because the JSON scorer crashes on an empty frame and its default `MODEL_PATH` is wrong under `/srv`.

**Latency.** Single-threaded, median / p95 per call:

| input | median | p95 |
|---|---|---|
| 8 rows, features given | 10 ms | 11 ms |
| 500 rows, features given | 22 ms | 25 ms |
| 8 DMAs × 36 days from raw | 21 ms | 25 ms |
| 500 rows from raw | 29 ms | 35 ms |

`disagreement()` costs about the same again.

**Determinism.** Rerunning `t_ensemble.py` gave an identical `pattern_v2.json` apart from timings, and bit-identical shifted_B probabilities.

## Reproduce

```
cd "/d/Project Based Learning/NeuraHack-26-GTA-VII"
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" neurahack-26-gta-vii-api python /repo/backend/train/t_boosting.py  # ~18 min
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" neurahack-26-gta-vii-api python /repo/backend/train/t_diverse.py   # ~18 min
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" neurahack-26-gta-vii-api python /repo/backend/train/t_context.py   # ~16 min
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" neurahack-26-gta-vii-api python /repo/backend/train/t_ensemble.py  # ~2 min
```
t_ensemble.py is deterministic: two runs from scratch gave identical numbers.
