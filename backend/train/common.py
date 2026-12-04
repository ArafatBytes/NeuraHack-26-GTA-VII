"""Shared harness for the pattern-model tournament: one data protocol, one set of metrics.

Protocol (fixed, so every candidate is scored the same way and nothing leaks):
  corpus A  = team generator, default seed 42   -> train / val / test (split by DMA) + shifted_A
  corpus B  = team generator, seed 7            -> shifted_B only
  train      fit models (label_ambiguous rows dropped)
  val        tune hyperparameters, fit calibration / stacking / conformal
  shifted_A  robustness check used for SELECTION (alongside val)
  test       in-distribution report, never used to choose anything
  shifted_B  out-of-distribution report, never used to choose anything — the headline number

Run inside the API image with the repo mounted at /repo and the corpora at /corpus:
  python /repo/backend/train/<script>.py
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, "/repo/backend")
from app.features import FEATURE_COLUMNS  # noqa: E402  (shared with the live platform)

CORPUS = Path("/corpus")
CANDIDATES = Path("/repo/backend/train/candidates")
CLASSES = ["normal", "physical_loss_suspected", "billing_artifact", "demand_surge", "demand_plus_loss"]
LOSS_CLASSES = ["physical_loss_suspected", "demand_plus_loss"]
SEED = 42


def load(split: str, features: list[str] | None = None, keep_ambiguous: bool = False) -> tuple[pd.DataFrame, np.ndarray]:
    """X, y for one split. Ambiguous rows are excluded unless asked for (they are reported separately)."""
    if split in ("train", "val", "test"):
        df = pd.read_csv(CORPUS / "A" / "training_features.csv")
        df = df[df["split"] == split]
    elif split == "shifted_A":
        df = pd.read_csv(CORPUS / "A" / "shifted_test_features.csv")
    elif split == "shifted_B":
        df = pd.read_csv(CORPUS / "B" / "shifted_test_features.csv")
    else:
        raise ValueError(split)
    if not keep_ambiguous:
        df = df[df["label_ambiguous"] == 0]
    cols = features or FEATURE_COLUMNS
    return df[cols].reset_index(drop=True), np.array([CLASSES.index(c) for c in df["pattern_label"]])


def metrics(y: np.ndarray, proba: np.ndarray) -> dict:
    """Macro-F1 (headline), per-class P/R/F1, accuracy, false-alarm rate, log loss, confusion."""
    pred = proba.argmax(1)
    per = {}
    for i, c in enumerate(CLASSES):
        tp = int(((pred == i) & (y == i)).sum())
        p = tp / max(1, int((pred == i).sum()))
        r = tp / max(1, int((y == i).sum()))
        per[c] = {"precision": round(p, 4), "recall": round(r, 4), "f1": round(2 * p * r / (p + r) if p + r else 0.0, 4), "support": int((y == i).sum())}
    normal = y == CLASSES.index("normal")
    loss_pred = np.isin(pred, [CLASSES.index(c) for c in LOSS_CLASSES])
    eps = 1e-12
    return {
        "rows": int(len(y)),
        "macro_f1": round(float(np.mean([v["f1"] for v in per.values()])), 4),
        "accuracy": round(float((pred == y).mean()), 4),
        # a normal day called a loss sends a crew for nothing: the cost that matters most here
        "false_alarm_rate": round(float(loss_pred[normal].mean()) if normal.any() else 0.0, 4),
        "log_loss": round(float(-np.mean(np.log(np.clip(proba[np.arange(len(y)), y], eps, 1)))), 4),
        "per_class": per,
        "confusion": np.bincount(y * len(CLASSES) + pred, minlength=len(CLASSES) ** 2).reshape(len(CLASSES), -1).tolist(),
    }


def save_candidate(name: str, model, proba: dict[str, np.ndarray], info: dict) -> dict:
    """Store a candidate: the fitted model, its probabilities on every split (for ensembling) and its report."""
    import joblib

    CANDIDATES.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, CANDIDATES / f"{name}.joblib", compress=3)
    np.savez_compressed(CANDIDATES / f"{name}.probs.npz", **proba)
    ys = {s: load(s, info.get("features"))[1] for s in proba}
    report = {"name": name, **info, "metrics": {s: metrics(ys[s], p) for s, p in proba.items()}}
    (CANDIDATES / f"{name}.json").write_text(json.dumps(report, indent=2))
    return report


def selection_score(report: dict) -> float:
    """How candidates are compared: robustness first, false alarms penalised, in-distribution as a tie-break."""
    m = report["metrics"]
    return round(0.5 * m["shifted_A"]["macro_f1"] + 0.3 * m["val"]["macro_f1"] - 0.2 * m["shifted_A"]["false_alarm_rate"] * 10, 4)
