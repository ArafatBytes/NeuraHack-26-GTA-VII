"""Gradient-boosting family for the pattern tournament: HistGradientBoosting, LightGBM, XGBoost.

Each library is searched on two views of the same 13 features:
  raw  the 13 FEATURE_COLUMNS as the live platform computes them
  z    the 13 plus 4 noise-scaled deviations (add_noise_scaled), derived inside the saved pipeline,
       so the model still takes the 13 columns
Every fit early-stops on val multi-logloss. The best config per (library, view) by selection_score
(val + shifted_A) is saved as boost_<lib> / boost_<lib>_z. test and shifted_B are only reported.

  MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/repo" -v "$(pwd -W)/backend/train/corpus:/corpus:ro" \
    neurahack-26-gta-vii-api python /repo/backend/train/t_boosting.py

Loading a saved boost_*_z pipeline needs backend/train on sys.path (it references t_boosting.add_noise_scaled).
"""

from __future__ import annotations

import os

N_JOBS = 6
os.environ.setdefault("OMP_NUM_THREADS", str(N_JOBS))  # HGB threads; set before sklearn loads OpenMP

import itertools  # noqa: E402
import warnings  # noqa: E402
import sys  # noqa: E402
import time  # noqa: E402
from pathlib import Path  # noqa: E402

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CLASSES, FEATURE_COLUMNS, SEED, load, save_candidate, selection_score  # noqa: E402
from common import metrics as score  # noqa: E402

warnings.filterwarnings("ignore", message=".*eval_set.* is deprecated")  # lightgbm 4.7 rename, same behaviour
SPLITS = ["val", "test", "shifted_A", "shifted_B"]
CONFIGS_PER_SEARCH = 8  # the search is flat (see the grid in each candidate json); more draws mostly cost time
Z_SOURCES = (("metered_ratio", 1.0), ("inflow_ratio", 1.0), ("metered_minus_inflow_ratio", 0.0), ("loss_change_frac", 0.0))


def add_noise_scaled(X) -> pd.DataFrame:
    """The 13 features plus metered / inflow / loss deviations divided by the DMA's relative noise.

    (night_flow_ratio - 1) / night_flow_robust_z equals the baseline spread / baseline exactly, so every
    row carries its DMA's noise scale. A demand or loss deviation measured in that unit means the same
    thing in a quiet and a noisy DMA, which is the shift shifted_A / shifted_B apply (about 2x the noise).
    Undefined (NaN) when night flow sits on its baseline; the trees route NaN on their own.
    """
    X = X[FEATURE_COLUMNS] if isinstance(X, pd.DataFrame) else pd.DataFrame(np.asarray(X, dtype=float), columns=FEATURE_COLUMNS)
    dev = X["night_flow_ratio"] - 1.0
    rel_spread = (dev / X["night_flow_robust_z"]).where(dev.abs() > 1e-4)
    out = X.copy()
    for col, centre in Z_SOURCES:
        out[col + "_z"] = (X[col] - centre) / rel_spread
    return out.replace([np.inf, -np.inf], np.nan)


def fit_hgb(p, Xtr, ytr, Xva, yva):
    from sklearn.ensemble import HistGradientBoostingClassifier

    m = HistGradientBoostingClassifier(**p, max_iter=1500, early_stopping=True, scoring="loss", n_iter_no_change=30, random_state=SEED)
    m.fit(Xtr, ytr, X_val=Xva, y_val=yva)
    return m, int(m.n_iter_)


def fit_lgbm(p, Xtr, ytr, Xva, yva):
    import lightgbm as lgb

    m = lgb.LGBMClassifier(**p, n_estimators=3000, learning_rate=0.1, n_jobs=N_JOBS, random_state=SEED, verbose=-1)
    m.fit(Xtr, ytr, eval_set=[(Xva, yva)], eval_metric="multi_logloss", callbacks=[lgb.early_stopping(30, verbose=False)])
    return m, int(m.best_iteration_)


def fit_xgb(p, Xtr, ytr, Xva, yva):
    import xgboost as xgb

    m = xgb.XGBClassifier(**p, n_estimators=3000, tree_method="hist", eval_metric="mlogloss", early_stopping_rounds=30,
                          n_jobs=N_JOBS, random_state=SEED)
    m.fit(Xtr, ytr, eval_set=[(Xva, yva)], verbose=False)
    return m, int(m.best_iteration) + 1


# Spaces from the brief; CONFIGS_PER_SEARCH are drawn from each product with a fixed seed.
SEARCH = {
    "hgb": (fit_hgb, {"learning_rate": [0.05, 0.1], "max_leaf_nodes": [15, 31, 63], "l2_regularization": [0.0, 1.0, 10.0],
                      "min_samples_leaf": [20, 200], "class_weight": [None, "balanced"]}),
    "lgbm": (fit_lgbm, {"num_leaves": [15, 31, 63], "min_child_samples": [20, 200, 1000], "colsample_bytree": [0.5, 0.8, 1.0],
                        "subsample": [0.7, 1.0], "subsample_freq": [1], "reg_lambda": [0.0, 10.0], "extra_trees": [False, True],
                        "class_weight": [None, "balanced"]}),
    "xgb": (fit_xgb, {"max_depth": [3, 4, 6, 8], "learning_rate": [0.05, 0.1], "subsample": [0.7, 1.0], "colsample_bytree": [0.5, 0.8, 1.0],
                      "min_child_weight": [1, 10, 50]}),
}


def configs(space: dict, rng: np.random.Generator) -> list[dict]:
    combos = [dict(zip(space, v)) for v in itertools.product(*space.values())]
    return [combos[i] for i in sorted(rng.choice(len(combos), min(CONFIGS_PER_SEARCH, len(combos)), replace=False))]


def main() -> None:
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import FunctionTransformer

    t_start = time.perf_counter()
    data = {s: load(s) for s in ["train", *SPLITS]}
    views = {"raw": lambda X: X, "z": add_noise_scaled}
    board = []
    for lib, (fit, space) in SEARCH.items():
        grid = configs(space, np.random.default_rng(SEED))
        for view, transform in views.items():
            X = {s: transform(data[s][0]) for s in data}
            y = {s: data[s][1] for s in data}
            rows, best = [], None
            for p in grid:
                t0 = time.perf_counter()
                model, n_iter = fit(p, X["train"], y["train"], X["val"], y["val"])
                fit_s = time.perf_counter() - t0
                m = {s: score(y[s], model.predict_proba(X[s])) for s in ("val", "shifted_A")}
                row = {**p, "n_iter": n_iter, "val_macro_f1": m["val"]["macro_f1"], "shifted_A_macro_f1": m["shifted_A"]["macro_f1"],
                       "shifted_A_false_alarm_rate": m["shifted_A"]["false_alarm_rate"],
                       "selection_score": selection_score({"metrics": m}), "fit_seconds": round(fit_s, 1)}
                rows.append(row)
                print(f"{lib:4s} {view:3s} {row}", flush=True)
                if best is None or row["selection_score"] > best[0]["selection_score"]:
                    best = (row, model)
            row, model = best
            name = f"boost_{lib}" + ("_z" if view == "z" else "")
            if view == "z":  # the saved object takes the 13 FEATURE_COLUMNS and derives the rest itself
                model = Pipeline([("derive", FunctionTransformer(add_noise_scaled).fit(data["train"][0])), ("model", model)])
            t0 = time.perf_counter()
            proba = {s: model.predict_proba(data[s][0]) for s in SPLITS}
            infer_ms = 1000 * (time.perf_counter() - t0) / sum(len(data[s][1]) for s in SPLITS) * 1000
            assert all(p.shape[1] == len(CLASSES) for p in proba.values())
            info = {
                "family": f"gradient boosting / {lib}",
                "view": view,
                "hyperparameters": {k: v for k, v in row.items() if k in space or k == "n_iter"},
                "features": FEATURE_COLUMNS,
                "derived_features": [c + "_z" for c, _ in Z_SOURCES] if view == "z" else [],
                "early_stopping": "val multi-logloss",
                "selected_by": "selection_score over val + shifted_A",
                "fit_seconds": row["fit_seconds"],
                "inference_ms_per_1000_rows": round(infer_ms, 2),
                "n_jobs": N_JOBS,
                "seed": SEED,
                "grid": rows,
            }
            report = save_candidate(name, model, proba, info)
            board.append((name, report))

    print("\n| candidate | val F1 | test F1 | shifted_A F1 | shifted_B F1 | shifted_A false alarms | shifted_B false alarms | selection_score |")
    print("|---|---|---|---|---|---|---|---|")
    for name, r in sorted(board, key=lambda b: -selection_score(b[1])):
        m = r["metrics"]
        print(f"| {name} | {m['val']['macro_f1']} | {m['test']['macro_f1']} | {m['shifted_A']['macro_f1']} | {m['shifted_B']['macro_f1']} | "
              f"{m['shifted_A']['false_alarm_rate']} | {m['shifted_B']['false_alarm_rate']} | {selection_score(r)} |")
    print(f"done in {time.perf_counter() - t_start:.0f}s")


if __name__ == "__main__":
    import t_boosting  # pickles then reference t_boosting.add_noise_scaled, not __main__

    t_boosting.main()
