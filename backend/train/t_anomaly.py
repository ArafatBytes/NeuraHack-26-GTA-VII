"""Unsupervised anomaly ensemble for the temporal role: "is this DMA-day unusual at all?"

A signal separate from the pattern classifier. Members are fitted on normal train days only:
IsolationForest, LocalOutlierFactor(novelty), robust Mahalanobis (MinCovDet), |robust z| and the
14-day CUSUM. Each raw score becomes an empirical percentile of normal train days the members never
saw (train DMAs are split in half: one half fits, the other half is the reference), the percentiles
are averaged with weights, and the average is mapped to a percentile again. So the output reads
"more unusual than X% of normal days".

Robustness: the shifted corpora have about twice the sensor noise of train, so a detector that
learned train's noise flags ordinary noisy days. Normal days are therefore also shown at 1..N times
the training noise (deviations of the four ratio features stretched, robust z and CUSUM are already
self-normalised), for the fit and the reference alike. N is chosen like the weights.

Protocol: member hyperparameters are tuned on val; the noise range and the weights are chosen on
val + shifted_A with the team's selection shape (0.5 shifted_A + 0.3 val - 2 x shifted_A false
alarms); test and shifted_B are reported only.

    MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" \
      neurahack-26-gta-vii-api python /repo/backend/train/t_anomaly.py
"""

from __future__ import annotations

import copy
import io
import itertools
import json
import sys
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.covariance import MinCovDet
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.neighbors import LocalOutlierFactor

sys.path.insert(0, "/repo/backend/train")
from common import CLASSES, SEED, load  # noqa: E402

COLS = ["night_flow_ratio", "metered_ratio", "inflow_ratio", "loss_change_frac", "night_flow_robust_z", "night_flow_cusum_14d"]
STRETCH = [0, 1, 2, 3]  # ratio-type columns whose spread is the sensor noise; robust z and CUSUM are self-normalised
NO_CUSUM = list(range(5))
SPLITS = ["val", "test", "shifted_A", "shifted_B"]
NOISE_RANGES = (1.0, 1.5, 2.0, 3.0, 4.0)  # normal days shown at 1..N x training noise; 1.0 = no augmentation
GRIDS = {
    "iforest": [{"max_samples": ms, "cols": "all"} for ms in (2048, 8192)],
    "lof": [{"n_neighbors": k, "cols": c} for k in (50, 150) for c in ("all", "no_cusum")],
    "mcd": [{"support_fraction": 0.95, "cols": c} for c in ("all", "no_cusum")],
}
OUT = Path("/repo/backend/app/models")
SUBSAMPLE = 20_000  # LOF stores its fit rows and MCD is O(n) per C-step: 20k keeps the file small and fits fast
N_JOBS = 6

# The integrator's scorer. The script runs this exact code, so what is evaluated is what ships.
SCORER = '''\
import joblib
import numpy as np

MODEL_PATH = "backend/app/models/anomaly_v2.joblib"  # point at the file before the first call
_cache = {}


def percentile(table, s):
    """Mid-rank empirical percentile: share of reference normal days scoring below s (ties count half)."""
    return (np.searchsorted(table, s, "left") + np.searchsorted(table, s, "right")) / (2.0 * len(table))


def raw_scores(det, X):
    """Raw score of each member, higher = more unusual. X: imputed rows in det["columns"] order."""
    Z = (X - det["center"]) / det["scale"]
    out = {}
    for name, m in det["members"].items():
        c = det["member_columns"][name]
        if name in ("iforest", "lof"):
            out[name] = -m.score_samples(Z[:, c])
        elif name == "mcd":
            out[name] = m.mahalanobis(Z[:, c])
        elif name == "abs_robust_z":
            out[name] = np.abs(X[:, c[0]])
        else:  # cusum
            out[name] = X[:, c[0]]
    return out


def score(df_features, det=None, members=False):
    """Percentile in [0, 1]: the DMA-day is more unusual than this share of normal training days.

    df_features: a frame with the det["columns"] feature columns (NaN allowed: imputed with the
    normal-day median, so a day without a baseline scores as ordinary). members=True also returns
    each member's own percentile, for evidence.
    """
    if det is None:
        if "det" not in _cache:
            _cache["det"] = joblib.load(MODEL_PATH)
        det = _cache["det"]
    X = df_features[det["columns"]].to_numpy(dtype=float, copy=True)
    X = np.where(np.isfinite(X), X, det["impute"])
    pct = {k: percentile(det["tables"][k], s) for k, s in raw_scores(det, X).items()}
    combined = sum(det["weights"][k] * pct[k] for k in pct) / sum(det["weights"].values())
    final = percentile(det["ensemble_table"], combined)
    return (final, pct) if members else final
'''
scorer: dict = {}
exec(SCORER, scorer)
percentile = scorer["percentile"]


def slim(m):
    """A copy of a member without what scoring never reads, so the file stays small.

    LOF(novelty) keeps an (n_fit, k) distance and index matrix, but score_samples reads only the
    k-th distance column and the fitted lrd. ponytail: leans on sklearn internals; the reload check
    in main() compares scores before and after, so a sklearn change fails loudly, not silently.
    """
    if not isinstance(m, LocalOutlierFactor):
        return m
    m = copy.copy(m)
    d = np.zeros_like(m._distances_fit_X_)
    d[:, -1] = m._distances_fit_X_[:, -1]
    m._distances_fit_X_, m._neighbors_indices_fit_X_ = d, None
    return m


def ranking(y: np.ndarray, s: np.ndarray, by_class: bool = True) -> dict:
    """Event-vs-normal ranking quality; sel = mean of AUROC, AP and partial AUROC at FPR <= 5%."""
    ev = y > 0
    r = {"auroc": roc_auc_score(ev, s), "ap": average_precision_score(ev, s), "pauc_fpr05": roc_auc_score(ev, s, max_fpr=0.05)}
    r = {k: round(float(v), 4) for k, v in r.items()}
    r["sel"] = round(float(np.mean(list(r.values()))), 4)
    if by_class:
        r["auroc_by_class"] = {CLASSES[k]: round(float(roc_auc_score(y[(y == 0) | (y == k)] == k, s[(y == 0) | (y == k)])), 4)
                               for k in range(1, len(CLASSES))}
    return r


def calibration(y: np.ndarray, pct: np.ndarray) -> dict:
    """At fixed percentile thresholds: share of normal days flagged (false alarms) and of events caught."""
    return {f"{w}_at_p{int(t * 100)}": round(float((pct[y == 0 if w == "false_alarm" else y > 0] >= t).mean()), 4)
            for t in (0.95, 0.99) for w in ("false_alarm", "recall")}


def augment(rows: np.ndarray, rng: np.random.Generator, noise: float, center: np.ndarray) -> np.ndarray:
    """Normal days as if the sensor noise were 1..noise times train's: ratio deviations stretched, one factor per day."""
    if noise == 1.0:
        return rows
    out = rows.copy()
    out[:, STRETCH] = center[STRETCH] + (rows[:, STRETCH] - center[STRETCH]) * rng.uniform(1.0, noise, (len(rows), 1))
    return out


def build(noise: float, fit_clean: np.ndarray, ref_clean: np.ndarray, data: dict, base: dict) -> dict:
    """Fit every member for one noise range (hyperparameters tuned on val) and score the reference and all splits."""
    rng = np.random.default_rng(SEED)
    impute, center, scale = base["impute"], base["center"], base["scale"]
    fit_rows = augment(fit_clean, rng, noise, center)
    ref = np.where(np.isfinite(ref_clean), augment(ref_clean, rng, noise, center), impute)
    Z = lambda X: (X - center) / scale  # noqa: E731
    Zfit = Z(fit_rows)
    Zsub = Zfit[rng.choice(len(fit_rows), SUBSAMPLE, replace=False)]
    v = data["val"]
    vm = v["clear"] & v["base"]

    tuning, members, member_cols, fit_seconds, hyper = [], {}, {}, {}, {}
    for name, grid in GRIDS.items():
        best = None
        for hp in grid:
            cols = list(range(len(COLS))) if hp["cols"] == "all" else NO_CUSUM
            t = time.perf_counter()
            if name == "iforest":
                m = IsolationForest(n_estimators=300, max_samples=hp["max_samples"], random_state=SEED, n_jobs=N_JOBS).fit(Zfit[:, cols])
            elif name == "lof":
                m = LocalOutlierFactor(n_neighbors=hp["n_neighbors"], novelty=True, n_jobs=N_JOBS).fit(Zsub[:, cols])
            else:
                m = MinCovDet(support_fraction=hp["support_fraction"], random_state=SEED).fit(Zsub[:, cols])
            secs = time.perf_counter() - t
            raw = scorer["raw_scores"]({**base, "members": {name: m}, "member_columns": {name: cols}}, v["X"][vm])[name]
            sel = ranking(v["y"][vm], raw, by_class=False)["sel"]
            buf = io.BytesIO()
            joblib.dump(slim(m), buf, compress=3)
            tuning.append({"noise_range": noise, "member": name, **hp, "val_sel": sel, "fit_seconds": round(secs, 2), "file_mb": round(buf.tell() / 1e6, 2)})
            print(f"  noise {noise} {name} {hp} val sel {sel} ({secs:.1f}s, {tuning[-1]['file_mb']} MB)", flush=True)
            if best is None or sel > best[0]:
                best = (sel, m, cols, secs, hp)
        _, members[name], member_cols[name], fit_seconds[name], hyper[name] = best
    for name, col in (("abs_robust_z", "night_flow_robust_z"), ("cusum", "night_flow_cusum_14d")):
        members[name], member_cols[name], fit_seconds[name], hyper[name] = None, [COLS.index(col)], 0.0, {"rule": name}

    det = {**base, "members": members, "member_columns": member_cols}
    ref_raw = scorer["raw_scores"](det, ref)
    det["tables"] = {k: np.sort(r) for k, r in ref_raw.items()}
    stack = lambda raw: np.column_stack([percentile(det["tables"][k], r) for k, r in raw.items()])  # noqa: E731
    return {"noise": noise, "det": det, "names": list(members), "ref_pct": stack(ref_raw), "ref_rows": len(ref),
            "pct": {s: stack(scorer["raw_scores"](det, d["X"])) for s, d in data.items()},
            "tuning": tuning, "hyper": hyper, "fit_seconds": fit_seconds}


def evaluate(b: dict, w: np.ndarray, s: str, data: dict, by_class: bool = True) -> dict:
    """Ranking and fixed-threshold calibration of the weighted rank-average on one split."""
    d = data[s]
    m = d["clear"] & d["base"]
    table = np.sort(b["ref_pct"] @ w / w.sum())
    final = percentile(table, b["pct"][s][m] @ w / w.sum())
    return {**ranking(d["y"][m], final, by_class), **calibration(d["y"][m], final)}


def selection(r: dict) -> float:
    """The team's selection shape (common.selection_score): robustness first, false alarms penalised."""
    return round(0.5 * r["shifted_A"]["sel"] + 0.3 * r["val"]["sel"] - 0.2 * r["shifted_A"]["false_alarm_at_p99"] * 10, 4)


def search(b: dict, data: dict) -> list[dict]:
    """Every weight vector in {0,1,2}^5 (scaled duplicates skipped), scored on val + shifted_A."""
    out = []
    for w in itertools.product((0, 1, 2), repeat=len(b["names"])):
        w = np.array(w, dtype=float)
        if not w.any() or np.gcd.reduce(w.astype(int)) > 1:
            continue
        r = {s: evaluate(b, w, s, data, by_class=False) for s in ("val", "shifted_A")}
        out.append({"noise_range": b["noise"], "weights": dict(zip(b["names"], w.tolist())), "val_sel": r["val"]["sel"],
                    "shifted_A_sel": r["shifted_A"]["sel"], "shifted_A_false_alarm_at_p99": r["shifted_A"]["false_alarm_at_p99"],
                    "selection": selection(r)})
    # ties -> fewer members, then smaller total weight: the simpler detector wins
    return sorted(out, key=lambda c: (-c["selection"], sum(x > 0 for x in c["weights"].values()), sum(c["weights"].values())))


def main() -> None:
    t0 = time.perf_counter()
    rng = np.random.default_rng(SEED)

    # ---- data: train DMAs split in half (fit half / reference half), normal days only
    Xtr, ytr = load("train", COLS + ["dma_id"])
    dmas = np.sort(Xtr["dma_id"].unique())
    ref_dmas = set(rng.permutation(dmas)[: len(dmas) // 2])
    is_ref = Xtr["dma_id"].isin(ref_dmas).to_numpy()
    A = Xtr[COLS].to_numpy(dtype=float)
    normal = ytr == 0
    fit_clean = A[normal & ~is_ref & np.isfinite(A).all(1)]  # complete rows: imputed rows are duplicates that skew LOF / MCD
    ref_clean = A[normal & is_ref & np.isfinite(A[:, 0])]  # every normal day with a baseline, imputed as at inference
    impute = np.median(fit_clean, axis=0)
    scale = (np.quantile(fit_clean, 0.975, axis=0) - np.quantile(fit_clean, 0.025, axis=0)) / 3.92  # ~sigma, >0 for the zero-inflated CUSUM
    base = {"columns": COLS, "impute": impute, "center": impute, "scale": np.where(scale > 0, scale, 1.0)}
    print(f"fit rows {len(fit_clean)} (LOF/MCD subsample {SUBSAMPLE}), reference rows {len(ref_clean)}, train DMAs {len(dmas)}", flush=True)

    data = {}
    for s in SPLITS:
        X, y = load(s, COLS + ["label_ambiguous"], keep_ambiguous=True)
        A = X[COLS].to_numpy(dtype=float)
        data[s] = {"X": np.where(np.isfinite(A), A, impute), "y": y, "clear": X["label_ambiguous"].to_numpy() == 0, "base": np.isfinite(A[:, 0])}

    # ---- per noise range: tune members on val, search weights on val + shifted_A
    builds, searches = {}, {}
    for noise in NOISE_RANGES:
        builds[noise] = build(noise, fit_clean, ref_clean, data, base)
        searches[noise] = search(builds[noise], data)
        print(f"noise {noise}: best {searches[noise][0]}", flush=True)
    best = max((searches[n][0] for n in NOISE_RANGES), key=lambda c: c["selection"])
    b = builds[best["noise_range"]]
    chosen = best["weights"]
    names = b["names"]
    keep = [k for k in names if chosen[k] > 0]
    w = np.array([chosen[k] for k in keep])
    final_det = {**b["det"], "members": {k: b["det"]["members"][k] for k in keep}, "member_columns": {k: b["det"]["member_columns"][k] for k in keep},
                 "tables": {k: b["det"]["tables"][k] for k in keep}, "weights": {k: chosen[k] for k in keep},
                 "ensemble_table": np.sort(b["ref_pct"][:, [names.index(k) for k in keep]] @ w / w.sum()),
                 "version": "anomaly_v2", "noise_range": best["noise_range"]}
    fit_seconds = round(time.perf_counter() - t0, 1)
    print(f"chosen noise range {best['noise_range']}, weights {chosen}", flush=True)

    # ---- report (test and shifted_B appear only here)
    def frame(s: str) -> pd.DataFrame:
        return pd.DataFrame(data[s]["X"], columns=COLS)

    full_w = np.array([chosen[k] for k in names])
    v1 = joblib.load(OUT / "iforest_v1.joblib")
    v1_cols = [COLS.index(c) for c in ("night_flow_ratio", "metered_ratio", "inflow_ratio", "loss_change_frac")]
    report, leaderboard = {}, {}
    for s, d in data.items():
        m = d["clear"] & d["base"]
        y = d["y"]
        final = scorer["score"](frame(s), det=final_det)
        rows = {k: evaluate(b, np.eye(len(names))[j], s, data) for j, k in enumerate(names)}
        rows["ensemble_equal_weights"] = evaluate(b, np.ones(len(names)), s, data)
        rows["ensemble_chosen"] = {**ranking(y[m], final[m]), **calibration(y[m], final[m]),
                                   "auroc_all_clear_rows": round(float(roc_auc_score(y[d["clear"]] > 0, final[d["clear"]])), 4)}
        # the shipped scorer and the selection's matrix path must agree
        assert abs(rows["ensemble_chosen"]["auroc"] - evaluate(b, full_w, s, data, by_class=False)["auroc"]) < 1e-3, s
        rows["baseline_iforest_v1"] = ranking(y[m], -v1.score_samples(d["X"][m][:, v1_cols]))
        amb = ~d["clear"] & d["base"]
        rows["ensemble_chosen"]["ambiguous_rows"] = {
            "rows": int(amb.sum()),
            "mean_percentile_by_class": {CLASSES[k]: round(float(final[amb & (y == k)].mean()), 4) for k in range(len(CLASSES)) if (amb & (y == k)).any()}}
        report[s] = rows
        for n in NOISE_RANGES:  # each noise range's own best weights, for the "what helped" table
            bn = builds[n]
            leaderboard.setdefault(f"noise_{n}", {"weights": searches[n][0]["weights"], "selection": searches[n][0]["selection"]})[s] = \
                evaluate(bn, np.array([searches[n][0]["weights"][k] for k in bn["names"]]), s, data, by_class=False)

    # ---- save, reload from disk through a fresh copy of the scorer: what ships must score the same
    path = OUT / "anomaly_v2.joblib"
    joblib.dump({**final_det, "members": {k: slim(m) for k, m in final_det["members"].items()}}, path, compress=3)
    fresh: dict = {}
    exec(SCORER, fresh)
    fresh["MODEL_PATH"] = str(path)
    test_frame = frame("test")
    fresh["score"](test_frame.head(10))  # load once, outside the timing
    t = time.perf_counter()
    reloaded = fresh["score"](test_frame)
    ms_per_1000 = round((time.perf_counter() - t) * 1000 / len(test_frame) * 1000, 2)
    assert np.allclose(reloaded, scorer["score"](test_frame, det=final_det)), "reloaded detector disagrees"
    assert 0 <= reloaded.min() and reloaded.max() <= 1
    size_mb = round(path.stat().st_size / 1e6, 2)
    assert size_mb < 10, size_mb

    meta = {
        "name": "anomaly_v2",
        "family": "unsupervised rank-average ensemble (noise-augmented normal days)",
        "question": "is this DMA-day unusual at all, whatever the pattern? A signal separate from the pattern classifier.",
        "output": "percentile in [0, 1]: more unusual than this share of normal days (mid-rank, ties count half); 0.99 = a 1-in-100 "
                  "normal day. Normal days of the reference include sensor noise up to noise_range x training noise. Days with no "
                  "baseline impute to the normal median and score as ordinary.",
        "columns": COLS,
        "noise_range": best["noise_range"],
        "weights": chosen,
        "chosen_members": keep,
        "members": {k: {"weight": chosen[k], "hyperparameters": b["hyper"][k], "columns": [COLS[i] for i in b["det"]["member_columns"][k]],
                        "fit_seconds": round(b["fit_seconds"][k], 2)} for k in names},
        "preprocessing": {"impute_and_center": dict(zip(COLS, np.round(impute, 5).tolist())),
                          "scale": dict(zip(COLS, np.round(base["scale"], 5).tolist())), "scale_rule": "(q97.5 - q2.5) / 3.92 of normal fit rows",
                          "augmentation": f"each normal day's deviation in {[COLS[i] for i in STRETCH]} multiplied by U(1, noise_range)"},
        "training": {"fit": f"normal train days with all 6 features from half the train DMAs ({len(fit_clean)} rows; LOF / MCD on a {SUBSAMPLE} subsample)",
                     "reference": f"normal train days with a baseline from the other half of train DMAs ({len(ref_clean)} rows): percentile tables",
                     "tuning": "member hyperparameters on val: sel = mean of AUROC, AP, partial AUROC at FPR<=5% (event vs normal, clear rows with a baseline)",
                     "selection": "noise range and weights ({0,1,2}^5): 0.5 sel(shifted_A) + 0.3 sel(val) - 2 x false alarms at p99 on shifted_A normal days; "
                                  "test and shifted_B report only",
                     "seed": SEED, "sklearn_version": sklearn.__version__},
        "fit_seconds": fit_seconds,
        "inference_ms_per_1000_rows": ms_per_1000,
        "file_mb": size_mb,
        "usage": "exec or paste `scorer`; set MODEL_PATH to backend/app/models/anomaly_v2.joblib; score(df_features) -> np.ndarray of "
                 "percentiles in [0, 1]; score(df, members=True) -> (percentiles, {member: percentile}) for evidence.",
        "scorer": SCORER,
        "metrics_note": "event = any non-normal pattern; rows = clear (label_ambiguous=0) with a baseline; false_alarm_at_p99 = share of "
                        "normal days scoring >= 0.99; recall_at_p99 = share of events scoring >= 0.99",
        "metrics": report,
        "best_per_noise_range": leaderboard,
        "member_tuning": [r for n in NOISE_RANGES for r in builds[n]["tuning"]],
        "weight_search_top10": searches[best["noise_range"]][:10],
    }
    (OUT / "anomaly_v2.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")

    print(f"\nsaved {path} ({size_mb} MB), {ms_per_1000} ms / 1000 rows, total {time.perf_counter() - t0:.0f}s")
    print(f"{'detector':26s} " + " ".join(f"{s:>22s}" for s in SPLITS) + "   AUROC / AP / false alarms at p99")
    lines = [(k, report) for k in [*names, "ensemble_equal_weights", "ensemble_chosen"]] + [(n, leaderboard) for n in leaderboard]
    for k, src in lines:
        cells = [f"{src[s][k]['auroc']:.4f}/{src[s][k]['ap']:.4f}/{src[s][k]['false_alarm_at_p99']:.4f}" if k in src[s] else ""
                 for s in SPLITS] if src is report else \
                [f"{src[k][s]['auroc']:.4f}/{src[k][s]['ap']:.4f}/{src[k][s]['false_alarm_at_p99']:.4f}" for s in SPLITS]
        print(f"{k:26s} " + " ".join(f"{c:>22s}" for c in cells) + (f"  sel {src[k]['selection']}" if src is leaderboard else ""))
    print("baseline_iforest_v1        " + " ".join(f"{report[s]['baseline_iforest_v1']['auroc']:.4f}/{report[s]['baseline_iforest_v1']['ap']:.4f}/   n/a".rjust(22) for s in SPLITS))


if __name__ == "__main__":
    main()
