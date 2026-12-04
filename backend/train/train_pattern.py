"""Train the temporal role's pattern classifier and IsolationForest on the team's labelled corpus.

The corpus comes from Gemma-Bhai/generate_data.py (fictional DMAs, never loaded into the app), and
its features from app/features.py, the same code the live platform runs. Run inside the API image:

    docker compose run --rm -e SUPABASE_URL= -v "<repo>:/repo:ro" -v "<repo>/backend/app/models:/models" api \
      sh -c "python /repo/Gemma-Bhai/generate_data.py --out-dir /tmp/c >/dev/null && \
             python /repo/backend/train/train_pattern.py --corpus /tmp/c --out /models"
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier, IsolationForest
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score, precision_recall_fscore_support, roc_auc_score

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.features import FEATURE_COLUMNS  # noqa: E402

SEED = 42
CLASSES = ["normal", "physical_loss_suspected", "billing_artifact", "demand_surge", "demand_plus_loss"]
LOSS_CLASSES = ["physical_loss_suspected", "demand_plus_loss"]
IFOREST_FEATURES = ["night_flow_ratio", "metered_ratio", "inflow_ratio", "loss_change_frac"]
# Picked on val by macro-F1. A small grid on purpose: the corpus is synthetic, so squeezing the
# last point out of it would tune to the generator rather than to real DMAs.
GRID = [{"learning_rate": lr, "max_leaf_nodes": leaves} for lr in (0.05, 0.1) for leaves in (15, 31)]
FIXED = {"max_iter": 200, "early_stopping": False, "random_state": SEED}


def evaluate(model: HistGradientBoostingClassifier, df: pd.DataFrame) -> dict:
    """Macro-F1, per-class precision/recall, confusion matrix and the false-alarm rate on true-normal rows."""
    y = df["pattern_label"].to_numpy()
    pred = model.predict(df[FEATURE_COLUMNS].to_numpy())
    prec, rec, f1, support = precision_recall_fscore_support(y, pred, labels=CLASSES, zero_division=0)
    normal = y == "normal"
    return {
        "rows": int(len(df)),
        "macro_f1": round(float(f1_score(y, pred, labels=CLASSES, average="macro", zero_division=0)), 4),
        "accuracy": round(float(accuracy_score(y, pred)), 4),
        # share of true-normal rows the model would call a loss: what costs a crew trip for nothing
        "false_alarm_rate": round(float(np.isin(pred[normal], LOSS_CLASSES).mean()), 4) if normal.any() else None,
        "per_class": {c: {"precision": round(float(p), 4), "recall": round(float(r), 4), "f1": round(float(f), 4), "support": int(s)}
                      for c, p, r, f, s in zip(CLASSES, prec, rec, f1, support)},
        "confusion": {"rows_true_cols_predicted": CLASSES, "matrix": confusion_matrix(y, pred, labels=CLASSES).tolist()},
    }


def quantiles(values: pd.Series) -> dict:
    v = values.dropna()
    return {f"p{q}": round(float(v.quantile(q / 100)), 4) for q in (50, 95, 99)}


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--corpus", type=Path, required=True, help="directory with training_features.csv and shifted_test_features.csv")
    ap.add_argument("--out", type=Path, required=True, help="directory for pattern_v1.joblib, pattern_v1.json, iforest_v1.joblib")
    args = ap.parse_args()
    t0 = time.perf_counter()

    data = pd.read_csv(args.corpus / "training_features.csv")
    shifted = pd.read_csv(args.corpus / "shifted_test_features.csv")
    assert set(data["pattern_label"]) <= set(CLASSES), set(data["pattern_label"]) - set(CLASSES)

    # Ambiguous rows (stale carry-forward, the first days of a slow ramp) have labels the features
    # cannot support, so they are kept out of training and scored separately.
    clear = data["label_ambiguous"] == 0
    train = data[clear & (data["split"] == "train")]
    val = data[clear & (data["split"] == "val")]

    selection = []
    for params in GRID:
        m = HistGradientBoostingClassifier(**params, **FIXED).fit(train[FEATURE_COLUMNS].to_numpy(), train["pattern_label"])
        selection.append({**params, "val_macro_f1": evaluate(m, val)["macro_f1"]})
        print(f"  {params} val macro-F1 {selection[-1]['val_macro_f1']}", flush=True)
    best = max(selection, key=lambda s: s["val_macro_f1"])
    params = {k: best[k] for k in GRID[0]}
    # plain arrays, not frames: the role passes arrays in the feature order stored in pattern_v1.json
    model = HistGradientBoostingClassifier(**params, **FIXED).fit(train[FEATURE_COLUMNS].to_numpy(), train["pattern_label"])

    metrics = {
        "val": evaluate(model, val),
        "test": evaluate(model, data[clear & (data["split"] == "test")]),
        "test_ambiguous": evaluate(model, data[~clear & (data["split"] == "test")]),
        "shifted_test": evaluate(model, shifted[shifted["label_ambiguous"] == 0]),
        "shifted_test_ambiguous": evaluate(model, shifted[shifted["label_ambiguous"] == 1]),
    }

    normal_train = train[train["pattern_label"] == "normal"]
    iso_rows = normal_train[IFOREST_FEATURES].dropna().to_numpy()
    iforest = IsolationForest(n_estimators=100, random_state=SEED).fit(iso_rows)
    test = data[clear & (data["split"] == "test")].dropna(subset=IFOREST_FEATURES)
    test_score = -iforest.score_samples(test[IFOREST_FEATURES].to_numpy())  # anomaly score in (0, 1]; higher = more unusual
    is_loss = test["pattern_label"].isin(LOSS_CLASSES).to_numpy()
    is_normal = (test["pattern_label"] == "normal").to_numpy()
    iforest_stats = {
        "features": IFOREST_FEATURES,
        "n_estimators": 100,
        "seed": SEED,
        "training_rows": int(len(iso_rows)),
        "score": "-score_samples: the original isolation-forest anomaly score, in (0, 1]; higher is more unusual",
        "normal_train_score": quantiles(pd.Series(-iforest.score_samples(iso_rows))),
        "test_loss_vs_normal_auc": round(float(roc_auc_score(is_loss[is_loss | is_normal], test_score[is_loss | is_normal])), 4),
        "test_mean_score_by_class": {c: round(float(test_score[(test["pattern_label"] == c).to_numpy()].mean()), 4) for c in CLASSES},
    }

    args.out.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, args.out / "pattern_v1.joblib", compress=3)
    joblib.dump(iforest, args.out / "iforest_v1.joblib", compress=3)
    meta = {
        "name": "pattern_v1",
        "model": "HistGradientBoostingClassifier",
        "classes": [str(c) for c in model.classes_],  # predict_proba column order
        "features": FEATURE_COLUMNS,
        "sklearn_version": sklearn.__version__,
        "seed": SEED,
        "corpus": {"generator": "Gemma-Bhai/generate_data.py (default seed)", "dmas_by_split": data.groupby("split")["dma_id"].nunique().to_dict(),
                   "shifted_test_dmas": int(shifted["dma_id"].nunique())},
        "training_rows": {"used": int(len(train)), "by_class": train["pattern_label"].value_counts().to_dict(),
                          "ambiguous_dropped": int(((~clear) & (data["split"] == "train")).sum())},
        "hyperparameters": {**params, **{k: v for k, v in FIXED.items() if k != "random_state"}},
        "selection": selection,
        "metrics": metrics,
        # what a normal day looks like for the trend statistics, so the role's thresholds come from data
        "normal_reference": {c: quantiles(normal_train[c]) for c in ("night_flow_robust_z", "night_flow_slope_7d", "night_flow_cusum_14d")},
        "iforest": iforest_stats,
    }
    (args.out / "pattern_v1.json").write_text(json.dumps(meta, indent=1) + "\n", encoding="utf-8")

    for name in ("test", "shifted_test", "test_ambiguous"):
        m = metrics[name]
        print(f"{name}: rows {m['rows']}  macro-F1 {m['macro_f1']}  accuracy {m['accuracy']}  false alarms on normal {m['false_alarm_rate']}")
    print(f"chosen {params}; iforest AUC loss-vs-normal {iforest_stats['test_loss_vs_normal_auc']}; {time.perf_counter() - t0:.0f}s")


if __name__ == "__main__":
    main()
