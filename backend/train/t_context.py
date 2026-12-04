"""Context features (app/features_extra.py) on top of the 13 base features: LightGBM and HGB.

Each family is tuned twice with the same grid and the same rule, once on base features only and
once on base + extra, so the per-class gain is the features' and not the tuning's. Fit on train,
early-stop / tune on val, pick the config by common.selection_score (val + shifted_A). test and
shifted_B are scored only for the two picked configs, for the report.

    cd "/d/Project Based Learning/NeuraHack-26-GTA-VII"
    MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" \
      neurahack-26-gta-vii-api python /repo/backend/train/t_context.py
"""

from __future__ import annotations

import os

os.environ.setdefault("OMP_NUM_THREADS", "6")  # HGB uses every core otherwise; the machine is shared

import json  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402

import lightgbm as lgb  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from sklearn.ensemble import HistGradientBoostingClassifier  # noqa: E402

sys.path.insert(0, "/repo/backend/train")
import common  # noqa: E402
from common import CLASSES, CORPUS, FEATURE_COLUMNS, SEED, metrics, save_candidate, selection_score  # noqa: E402

from app.features_extra import EXTRA_COLUMNS, compute_extra  # noqa: E402

RAW = ["dma_id", "ts", "metered_consumption_kl", "night_flow_kl_h", "inflow_kl", "data_quality_flags"]
SELECT = ("val", "shifted_A")
REPORT = ("test", "shifted_B")
BASE, CTX = FEATURE_COLUMNS, FEATURE_COLUMNS + EXTRA_COLUMNS

# save_candidate reads labels back through common.load, which selects info["features"] from the
# feature CSV; the extra columns are not in it, so labels are read with the base list (same rows).
_load = common.load
common.load = lambda split, features=None, keep_ambiguous=False: _load(split, None, keep_ambiguous)

LGB_FIXED = {"objective": "multiclass", "learning_rate": 0.05, "n_estimators": 2000, "subsample": 0.8, "subsample_freq": 1,
             "colsample_bytree": 0.8, "reg_lambda": 1.0, "random_state": SEED, "n_jobs": 6, "verbose": -1}
LGB_GRID = [{"num_leaves": nl, "min_child_samples": mc, "class_weight": cw}
            for nl in (15, 31) for mc in (50, 200) for cw in (None, "balanced")]
HGB_FIXED = {"max_iter": 300, "l2_regularization": 1.0, "early_stopping": False, "random_state": SEED}
HGB_GRID = [{"learning_rate": lr, "max_leaf_nodes": ml, "class_weight": cw}
            for lr in (0.05, 0.1) for ml in (15, 31) for cw in (None, "balanced")]


def corpus_frame(feat_path, raw_path) -> pd.DataFrame:
    feat = pd.read_csv(feat_path)
    raw = pd.read_csv(raw_path, usecols=RAW)
    assert len(feat) == len(raw) and (feat[["dma_id", "ts"]].to_numpy() == raw[["dma_id", "ts"]].to_numpy()).all(), feat_path
    t0 = time.perf_counter()
    extra = compute_extra(pd.concat([raw, feat[FEATURE_COLUMNS]], axis=1))
    print(f"  extras for {feat_path.parent.name}/{feat_path.name}: {len(feat)} rows in {time.perf_counter() - t0:.1f}s", flush=True)
    return pd.concat([feat, extra], axis=1)


def load_splits() -> tuple[dict, dict]:
    a = corpus_frame(CORPUS / "A" / "training_features.csv", CORPUS / "A" / "training_raw.csv")
    frames = {s: a[a["split"] == s] for s in ("train", "val", "test")}
    frames["shifted_A"] = corpus_frame(CORPUS / "A" / "shifted_test_features.csv", CORPUS / "A" / "shifted_test_raw.csv")
    frames["shifted_B"] = corpus_frame(CORPUS / "B" / "shifted_test_features.csv", CORPUS / "B" / "shifted_test_raw.csv")
    X, y = {}, {}
    for s, f in frames.items():
        f = f[f["label_ambiguous"] == 0].reset_index(drop=True)
        X[s], y[s] = f, np.array([CLASSES.index(c) for c in f["pattern_label"]])
        assert (y[s] == _load(s)[1]).all(), s  # same rows, same order as the shared harness
    return X, y


def fit(family: str, params: dict, features: list[str], X: dict, y: dict):
    Xt = X["train"][features].to_numpy(dtype=float)
    t0 = time.perf_counter()
    if family == "lightgbm":
        model = lgb.LGBMClassifier(**LGB_FIXED, **params)
        model.fit(Xt, y["train"], eval_set=[(X["val"][features].to_numpy(dtype=float), y["val"])],
                  callbacks=[lgb.early_stopping(100, verbose=False)])
    else:
        model = HistGradientBoostingClassifier(**HGB_FIXED, **params).fit(Xt, y["train"])
    return model, time.perf_counter() - t0


def tune(family: str, grid: list[dict], features: list[str], X: dict, y: dict) -> dict:
    tried = []
    for params in grid:
        model, secs = fit(family, params, features, X, y)
        proba = {s: model.predict_proba(X[s][features].to_numpy(dtype=float)) for s in SELECT}
        rep = {"metrics": {s: metrics(y[s], p) for s, p in proba.items()}}
        rep["score"] = selection_score(rep)
        extra = {"best_iteration": int(model.best_iteration_)} if family == "lightgbm" else {}
        print(f"  {family} {'ctx ' if features is CTX else 'base'} {params} {extra} score {rep['score']} "
              f"val {rep['metrics']['val']['macro_f1']} shA {rep['metrics']['shifted_A']['macro_f1']} "
              f"FA {rep['metrics']['shifted_A']['false_alarm_rate']} ({secs:.0f}s)", flush=True)
        tried.append({"params": params, **extra, "score": rep["score"], "model": model, "fit_seconds": secs})
    best = max(tried, key=lambda t: t["score"])
    best["selection"] = [{k: v for k, v in t.items() if k != "model"} for t in tried]
    best["proba"] = {s: best["model"].predict_proba(X[s][features].to_numpy(dtype=float)) for s in (*SELECT, *REPORT)}
    best["metrics"] = {s: metrics(y[s], p) for s, p in best["proba"].items()}
    return best


def ms_per_1000(model, X: pd.DataFrame) -> float:
    rows = X.iloc[:1000].to_numpy(dtype=float)
    times = []
    for _ in range(5):
        t0 = time.perf_counter()
        model.predict_proba(rows)
        times.append(time.perf_counter() - t0)
    return round(1000 * float(np.median(times)), 2)


def check_causal(feat_path, raw_path, n_dmas: int = 40) -> None:
    """A row's extras must not change when later rows are dropped: cut each DMA's history at a random day."""
    feat, raw = pd.read_csv(feat_path), pd.read_csv(raw_path, usecols=RAW)
    df = pd.concat([raw, feat[FEATURE_COLUMNS]], axis=1)
    df = df[df["dma_id"].isin(df["dma_id"].unique()[:n_dmas])]
    full = compute_extra(df)
    rng = np.random.default_rng(SEED)
    cut = {d: rng.integers(10, 120) for d in df["dma_id"].unique()}
    keep = df.groupby("dma_id").cumcount().to_numpy() < df["dma_id"].map(cut).to_numpy()
    part = compute_extra(df[keep])
    assert np.allclose(part.to_numpy(), full[keep].to_numpy(), equal_nan=True), "compute_extra looks ahead"
    print(f"  causality check passed on {n_dmas} DMAs", flush=True)


def extra_ms_per_500(X: dict) -> float:
    """compute_extra on ~500 live-shaped rows: whole histories of the first few val DMAs."""
    v = X["val"]
    rows = v[v["dma_id"].isin(v["dma_id"].unique()[:4])].iloc[:500]
    df = rows[["dma_id", "ts"] + FEATURE_COLUMNS].copy()
    raw = pd.read_csv(CORPUS / "A" / "training_raw.csv", usecols=RAW)
    df = df.merge(raw, on=["dma_id", "ts"], how="left")
    times = []
    for _ in range(5):
        t0 = time.perf_counter()
        compute_extra(df)
        times.append(time.perf_counter() - t0)
    return round(1000 * float(np.median(times)), 2)


def gain_table(base: dict, ctx: dict) -> dict:
    """Per split: macro-F1, false alarms and per-class F1, base -> ctx and the difference."""
    out = {}
    for s in (*SELECT, *REPORT):
        b, c = base["metrics"][s], ctx["metrics"][s]
        out[s] = {"macro_f1": [b["macro_f1"], c["macro_f1"], round(c["macro_f1"] - b["macro_f1"], 4)],
                  "false_alarm_rate": [b["false_alarm_rate"], c["false_alarm_rate"], round(c["false_alarm_rate"] - b["false_alarm_rate"], 4)],
                  "per_class_f1": {k: [b["per_class"][k]["f1"], c["per_class"][k]["f1"], round(c["per_class"][k]["f1"] - b["per_class"][k]["f1"], 4)]
                                   for k in CLASSES}}
    return out


def main() -> None:
    t_all = time.perf_counter()
    check_causal(CORPUS / "A" / "training_features.csv", CORPUS / "A" / "training_raw.csv")
    X, y = load_splits()
    nan_share = {c: round(float(X["train"][c].isna().mean()), 3) for c in EXTRA_COLUMNS}
    print("extra NaN share on train:", nan_share, flush=True)
    feat_ms = extra_ms_per_500(X)
    print(f"compute_extra on 500 rows: {feat_ms} ms", flush=True)

    summary = {}
    for family, grid, fixed in (("lightgbm", LGB_GRID, LGB_FIXED), ("hgb", HGB_GRID, HGB_FIXED)):
        base = tune(family, grid, BASE, X, y)
        ctx = tune(family, grid, CTX, X, y)
        gains = gain_table(base, ctx)
        model = ctx["model"]
        info = {
            "family": family,
            "hyperparameters": {**{k: v for k, v in fixed.items() if k not in ("random_state", "n_jobs", "verbose")}, **ctx["params"],
                                **({"n_estimators": ctx["best_iteration"]} if family == "lightgbm" else {})},
            "features": CTX,
            "fit_seconds": round(ctx["fit_seconds"], 1),
            "inference_ms_per_1000_rows": ms_per_1000(model, X["val"][CTX]),
            "extra_features_ms_per_500_rows": feat_ms,
            "feature_module": "backend/app/features_extra.py compute_extra(df) -> EXTRA_COLUMNS",
            "selection_rule": "common.selection_score on val + shifted_A; LightGBM early-stopped on val log loss",
            "selection": ctx["selection"],
            "base_only": {"hyperparameters": base["params"], "selection": base["selection"],
                          "metrics": {s: {k: base["metrics"][s][k] for k in ("macro_f1", "false_alarm_rate", "log_loss")} for s in base["metrics"]}},
            "gain_vs_base_only": gains,
        }
        if family == "lightgbm":
            gain = model.booster_.feature_importance("gain")
            info["importance_gain_share"] = {f: round(float(g / gain.sum()), 4) for f, g in sorted(zip(CTX, gain), key=lambda t: -t[1])}
        name = "ctx_lgbm" if family == "lightgbm" else "ctx_hgb"
        report = save_candidate(name, model, {s: ctx["proba"][s] for s in (*SELECT, *REPORT)}, info)
        summary[name] = {"selection_score": selection_score(report), "base_only_selection_score": selection_score({"metrics": base["metrics"]}),
                         "gains": gains}
        print(f"\n{name}: params {ctx['params']}  base-only params {base['params']}", flush=True)
        for s, g in gains.items():
            print(f"  {s:10s} macro-F1 {g['macro_f1']}  FA {g['false_alarm_rate']}", flush=True)
            print("             " + "  ".join(f"{k[:12]} {v[0]:.3f}->{v[1]:.3f}" for k, v in g["per_class_f1"].items()), flush=True)

    print("\n" + json.dumps({k: {"selection_score": v["selection_score"], "base_only_selection_score": v["base_only_selection_score"]}
                             for k, v in summary.items()}), flush=True)
    print(f"done in {time.perf_counter() - t_all:.0f}s", flush=True)


if __name__ == "__main__":
    main()
