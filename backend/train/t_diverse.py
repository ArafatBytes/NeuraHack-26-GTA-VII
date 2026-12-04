"""Diverse model families for the pattern ensemble: RandomForest, ExtraTrees, spline LogisticRegression, MLP.

Each family gets a small grid. Every grid point is fit on train only; the winner is the one with the
best selection_score (val + shifted_A), the protocol's selection rule. test and shifted_B are only
predicted once, for the winner, and never looked at while choosing.

    python /repo/backend/train/t_diverse.py            (inside the API image, see common.py)
"""

from __future__ import annotations

import itertools
import os
import sys
import time

# BLAS otherwise starts one thread per host CPU (20) and thrashes on a shared box: the MLP slowed 18x
for var in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(var, "6")

import numpy as np  # noqa: E402

sys.path.insert(0, "/repo/backend/train")
from common import CLASSES, FEATURE_COLUMNS, SEED, load, metrics, save_candidate, selection_score  # noqa: E402
from sklearn.compose import ColumnTransformer  # noqa: E402
from sklearn.ensemble import ExtraTreesClassifier, RandomForestClassifier  # noqa: E402
from sklearn.impute import SimpleImputer  # noqa: E402
from sklearn.linear_model import LogisticRegression  # noqa: E402
from sklearn.neural_network import MLPClassifier  # noqa: E402
from sklearn.pipeline import Pipeline, make_pipeline  # noqa: E402
from sklearn.preprocessing import QuantileTransformer, SplineTransformer, StandardScaler  # noqa: E402

N_JOBS = 6
BINARY = ["loss_is_negative", "is_stale", "is_estimated"]
CONTINUOUS = [i for i, c in enumerate(FEATURE_COLUMNS) if c not in BINARY]  # imputer keeps column order, indicators go last


def rf(min_samples_leaf, max_features, class_weight):
    # sklearn >= 1.4 trees split on NaN natively, so no imputer
    return RandomForestClassifier(n_estimators=200, min_samples_leaf=min_samples_leaf, max_features=max_features,
                                  class_weight=class_weight, n_jobs=N_JOBS, random_state=SEED)


def et(min_samples_leaf, max_features, class_weight):
    return ExtraTreesClassifier(n_estimators=300, min_samples_leaf=min_samples_leaf, max_features=max_features,
                                class_weight=class_weight, n_jobs=N_JOBS, random_state=SEED)


def logreg(n_knots, C, class_weight):
    # extrapolation="constant": a value past the training range scores like the edge of the range,
    # so an out-of-range reading cannot push a logit without bound
    splines = ColumnTransformer([("spline", SplineTransformer(n_knots=n_knots, degree=3, knots="quantile", extrapolation="constant"), CONTINUOUS)],
                                remainder="passthrough")
    return make_pipeline(SimpleImputer(strategy="median", add_indicator=True), splines, StandardScaler(),
                         LogisticRegression(C=C, class_weight=class_weight, max_iter=2000, random_state=SEED))


def mlp(hidden, alpha, scaler):
    # quantile scaler squashes heavy tails (robust_z, cusum) to a bounded range; early stopping uses a
    # 10% split of train only
    scale = QuantileTransformer(output_distribution="normal", n_quantiles=1000, random_state=SEED) if scaler == "quantile" else StandardScaler()
    return make_pipeline(SimpleImputer(strategy="median", add_indicator=True), scale,
                         MLPClassifier(hidden_layer_sizes=hidden, alpha=alpha, batch_size=512, learning_rate_init=1e-3, max_iter=200,
                                       early_stopping=True, validation_fraction=0.1, n_iter_no_change=10, random_state=SEED))


FAMILIES = {
    "div_rf": ("RandomForestClassifier", rf, {"min_samples_leaf": [10, 40], "max_features": ["sqrt", 0.6], "class_weight": [None, "balanced_subsample"]}),
    "div_et": ("ExtraTreesClassifier", et, {"min_samples_leaf": [5, 20], "max_features": ["sqrt", 0.6], "class_weight": [None, "balanced_subsample"]}),
    "div_logreg": ("LogisticRegression (multinomial) on median-imputed + indicators, cubic splines, standardized", logreg,
                   {"n_knots": [6, 10], "C": [0.1, 1.0], "class_weight": [None, "balanced"]}),
    "div_mlp": ("MLPClassifier on median-imputed + indicators, scaled", mlp,
                {"hidden": [(64, 32), (128, 64)], "alpha": [1e-4, 1e-3], "scaler": ["standard", "quantile"]}),
}


def main() -> None:
    only = set(sys.argv[1:])
    data = {s: load(s) for s in ("train", "val", "shifted_A", "test", "shifted_B")}
    Xtr, ytr = data["train"]
    assert set(np.unique(ytr)) == set(range(len(CLASSES)))
    leaderboard = []
    for name, (family, make, grid) in FAMILIES.items():
        if only and name not in only:
            continue
        best, tried = None, []
        for values in itertools.product(*grid.values()):
            params = dict(zip(grid, values))
            t0 = time.perf_counter()
            model = make(**params).fit(Xtr, ytr)
            fit_s = time.perf_counter() - t0
            rep = {"metrics": {s: metrics(data[s][1], model.predict_proba(data[s][0])) for s in ("val", "shifted_A")}}
            score = selection_score(rep)
            tried.append({**{k: str(v) for k, v in params.items()}, "val_macro_f1": rep["metrics"]["val"]["macro_f1"],
                          "shifted_A_macro_f1": rep["metrics"]["shifted_A"]["macro_f1"],
                          "shifted_A_false_alarm": rep["metrics"]["shifted_A"]["false_alarm_rate"], "selection_score": score, "fit_seconds": round(fit_s, 1)})
            print(f"{name} {params} {tried[-1]}", flush=True)
            if best is None or score > best[0]:
                best = (score, params, model, fit_s)
            del model
        score, params, model, fit_s = best
        if hasattr(model, "n_jobs"):
            model.set_params(n_jobs=1)  # served single-threaded inside the API; timed that way too
        Xv = data["val"][0]
        t0 = time.perf_counter()
        model.predict_proba(Xv)
        infer_ms = (time.perf_counter() - t0) * 1000 / len(Xv) * 1000
        proba = {s: model.predict_proba(data[s][0]) for s in ("val", "test", "shifted_A", "shifted_B")}
        assert list(model.classes_) == list(range(len(CLASSES)))
        info = {"family": family, "hyperparameters": {k: str(v) for k, v in params.items()}, "features": FEATURE_COLUMNS,
                "fit_seconds": round(fit_s, 1), "inference_ms_per_1000_rows": round(infer_ms, 2), "inference_threads": 1,
                "selection": "max selection_score (0.5*shifted_A F1 + 0.3*val F1 - 2*shifted_A false-alarm) over grid; fit on train only",
                "grid": tried}
        report = save_candidate(name, model, proba, info)
        m = report["metrics"]
        leaderboard.append((name, m["val"]["macro_f1"], m["test"]["macro_f1"], m["shifted_A"]["macro_f1"], m["shifted_B"]["macro_f1"],
                            m["shifted_A"]["false_alarm_rate"], m["shifted_B"]["false_alarm_rate"], selection_score(report), round(infer_ms, 2)))
        print(f"SAVED {name} {params}", flush=True)
        del model

    print("\ncandidate      val    test   shA    shB    FA_A    FA_B    sel     ms/1k")
    for row in leaderboard:
        print("{:<13} {:.4f} {:.4f} {:.4f} {:.4f} {:.4f} {:.4f} {:.4f} {:>7}".format(*row))


if __name__ == "__main__":
    main()
