"""Runtime pattern model v2: a calibrated team of pattern classifiers (built by backend/train/t_ensemble.py),
plus anomaly_score() for the anomaly_v2 detector (built by backend/train/t_anomaly.py).

Each member sees one view of the same DMA-day:
  base    the 13 FEATURE_COLUMNS (app/features.py)
  base_z  base + 4 noise-scaled deviations (add_noise_scaled)
  ctx     base + the 13 EXTRA_COLUMNS (app/features_extra.py)
  ctx_z   ctx + the 4 noise-scaled deviations
Member probabilities are combined (weighted soft vote, or a logistic-regression stacker on their
log-probabilities), divided by a temperature fitted on val, and can be turned into a conformal
prediction set. Depends only on numpy, pandas, sklearn / lightgbm / xgboost (the pickled members)
and app.features / app.features_extra.
"""

from __future__ import annotations

import warnings

import numpy as np
import pandas as pd

from .features import FEATURE_COLUMNS
from .features_extra import EXTRA_COLUMNS, compute_extra

ID_COLUMNS = ["dma_id", "ts", "data_quality_flags"]  # compute_extra needs these; missing metric columns just read as NaN
CLASSES =["normal", "physical_loss_suspected", "billing_artifact", "demand_surge", "demand_plus_loss"]
LOSS_INDEX = [CLASSES.index("physical_loss_suspected"), CLASSES.index("demand_plus_loss")]
Z_SOURCES = (("metered_ratio", 1.0), ("inflow_ratio", 1.0), ("metered_minus_inflow_ratio", 0.0), ("loss_change_frac", 0.0))
Z_COLUMNS = [c + "_z" for c, _ in Z_SOURCES]
VIEWS = {
    "base": FEATURE_COLUMNS,
    "base_z": FEATURE_COLUMNS + Z_COLUMNS,
    "ctx": FEATURE_COLUMNS + EXTRA_COLUMNS,
    "ctx_z": FEATURE_COLUMNS + EXTRA_COLUMNS + Z_COLUMNS,
}
EPS = 1e-6


def add_noise_scaled(X: pd.DataFrame) -> pd.DataFrame:
    """X plus metered / inflow / loss deviations in units of the DMA's own relative noise.

    (night_flow_ratio - 1) / night_flow_robust_z is the baseline spread / baseline, so each row carries
    its DMA's noise scale. Same arithmetic as backend/train/t_boosting.add_noise_scaled (the boost_*_z
    members were trained with it); kept here so the runtime never imports training code.
    """
    dev = X["night_flow_ratio"] - 1.0
    rel_spread = (dev / X["night_flow_robust_z"]).where(dev.abs() > 1e-4)
    out = X.copy()
    for col, centre in Z_SOURCES:
        out[col + "_z"] = (X[col] - centre) / rel_spread
    return out.replace([np.inf, -np.inf], np.nan)


def softmax(logits: np.ndarray) -> np.ndarray:
    e = np.exp(logits - logits.max(axis=1, keepdims=True))
    return e / e.sum(axis=1, keepdims=True)


class PatternEnsemble:
    """predict_proba(df) -> calibrated (n, 5) probabilities in CLASSES order.

    df holds the 13 FEATURE_COLUMNS; when a member uses the ctx view it also needs the EXTRA_COLUMNS, or
    the raw columns compute_extra reads (dma_id, ts, metered_consumption_kl, night_flow_kl_h, inflow_kl,
    data_quality_flags) for each DMA's history up to the rows being scored.

    Pass each DMA's whole stored history (>= 60 days, 90 to match the evaluated numbers exactly) and slice
    the rows you need from the output: a day's baselines reach back 35 days and further past excluded leak
    days, and its CUSUM 13 days more. Verified on shifted_B, last-day label agreement with full history:
    36 days 0.80, 45 days 0.94, 60 days 0.99, 90 days 1.00. Without EXTRA_COLUMNS or ID_COLUMNS the context
    features are NaN (a warning is raised) and shifted_B macro-F1 falls from 0.87 to 0.53.
    """

    version = "pattern_v2"

    def __init__(self, members: list[tuple[str, str, object]], weights=None, stacker=None, temperature: float = 1.0,
                 conformal_threshold: float | list[float] | None = None, coverage_target: float = 0.9, metadata: dict | None = None):
        self.members = members  # (name, view, fitted estimator with predict_proba over classes 0..4)
        self.weights = None if weights is None else np.asarray(weights, dtype=float)
        self.stacker = stacker  # multinomial LogisticRegression on hstacked member log-probabilities, or None
        self.temperature = float(temperature)
        # a class joins the set when its probability >= this; one value, or one per class (class-conditional)
        self.conformal_threshold = conformal_threshold
        self.coverage_target = coverage_target
        self.metadata = metadata or {}

    classes = CLASSES

    @property
    def member_names(self) -> list[str]:
        return [name for name, _, _ in self.members]

    @property
    def feature_lists(self) -> dict[str, list[str]]:
        return {name: VIEWS[view] for name, view, _ in self.members}

    def _views(self, df: pd.DataFrame) -> dict[str, pd.DataFrame]:
        needed = {view for _, view, _ in self.members}
        X = df[FEATURE_COLUMNS].astype(float).reset_index(drop=True)
        if needed & {"ctx", "ctx_z"}:
            if set(EXTRA_COLUMNS) <= set(df.columns):
                extra = df[EXTRA_COLUMNS]
            elif set(ID_COLUMNS) <= set(df.columns):
                extra = compute_extra(df)
            else:  # nothing to build them from: degrade (the trees route NaN) rather than fail the role
                warnings.warn(f"pattern_v2: no EXTRA_COLUMNS and no {ID_COLUMNS}; context features are NaN, accuracy drops", stacklevel=3)
                extra = pd.DataFrame(np.nan, index=df.index, columns=EXTRA_COLUMNS)
            X = pd.concat([X, extra.astype(float).reset_index(drop=True)], axis=1)
        if needed & {"base_z", "ctx_z"}:
            X = add_noise_scaled(X)
        return {view: X[VIEWS[view]] for view in needed}

    def member_proba(self, df: pd.DataFrame) -> dict[str, np.ndarray]:
        if len(df) == 0:  # sklearn refuses 0-row input
            return {name: np.empty((0, len(CLASSES))) for name in self.member_names}
        views = self._views(df)
        out = {}
        for name, view, est in self.members:
            X = views[view]
            # members fitted on a DataFrame check the column names; the rest were fitted on arrays
            out[name] = est.predict_proba(X if hasattr(est, "feature_names_in_") else X.to_numpy(dtype=float))
        return out

    def combine(self, member_probs: list[np.ndarray]) -> np.ndarray:
        """Member probabilities (in self.members order) -> calibrated probabilities."""
        if self.stacker is not None:
            logits = self.stacker.decision_function(np.hstack([np.log(np.clip(p, EPS, 1)) for p in member_probs]))
        else:
            w = self.weights if self.weights is not None else np.full(len(member_probs), 1 / len(member_probs))
            logits = np.log(np.clip(np.tensordot(w, np.stack(member_probs), axes=1), EPS, 1))
        return softmax(logits / self.temperature)

    def predict_proba(self, df: pd.DataFrame) -> np.ndarray:
        return self.combine(list(self.member_proba(df).values()))

    def predict(self, df: pd.DataFrame) -> list[str]:
        return [CLASSES[i] for i in self.predict_proba(df).argmax(axis=1)]

    def disagreement(self, df: pd.DataFrame) -> np.ndarray:
        """Per row: std across members of P(loss) = P(physical_loss_suspected) + P(demand_plus_loss)."""
        loss = np.stack([p[:, LOSS_INDEX].sum(axis=1) for p in self.member_proba(df).values()])
        return loss.std(axis=0)

    def conformal_set(self, proba: np.ndarray) -> list[list[str]]:
        """Split-conformal (LAC) sets for calibrated probabilities; the top class is always included."""
        keep = proba >= np.asarray(self.conformal_threshold)
        keep[np.arange(len(proba)), proba.argmax(axis=1)] = True
        return [[CLASSES[i] for i in np.flatnonzero(row)] for row in keep]

    def describe(self) -> dict:
        return {"version": self.version, "classes": CLASSES, "members": self.member_names, "views": {n: v for n, v, _ in self.members},
                "combiner": "stack" if self.stacker is not None else "soft_vote",
                "weights": None if self.weights is None else [round(float(w), 4) for w in self.weights],
                "temperature": round(self.temperature, 4), "conformal_threshold": self.conformal_threshold,
                "coverage_target": self.coverage_target, **self.metadata}


def _percentile(table: np.ndarray, s: np.ndarray) -> np.ndarray:
    """Mid-rank empirical percentile: share of reference normal days scoring below s (ties count half)."""
    return (np.searchsorted(table, s, "left") + np.searchsorted(table, s, "right")) / (2.0 * len(table))


def anomaly_score(df: pd.DataFrame, det: dict, members: bool = False):
    """anomaly_v2: percentile in [0, 1], "more unusual than this share of normal days" (0.99 = 1 in 100).

    det = joblib.load("app/models/anomaly_v2.joblib"). df holds det["columns"] (base features; NaN / inf are
    imputed with the normal-day median, so a day without a baseline scores as ordinary). members=True also
    returns each member's percentile. Same arithmetic as the `scorer` in anomaly_v2.json (t_anomaly.py),
    kept here so the API imports it instead of exec-ing JSON.
    """
    X = df[det["columns"]].to_numpy(dtype=float, copy=True)
    if len(X) == 0:
        return (np.empty(0), {}) if members else np.empty(0)
    X = np.where(np.isfinite(X), X, det["impute"])
    Z = (X - det["center"]) / det["scale"]
    pct = {}
    for name, m in det["members"].items():
        c = det["member_columns"][name]
        raw = (-m.score_samples(Z[:, c]) if name in ("iforest", "lof") else m.mahalanobis(Z[:, c]) if name == "mcd"
               else np.abs(X[:, c[0]]) if name == "abs_robust_z" else X[:, c[0]])
        pct[name] = _percentile(det["tables"][name], raw)
    combined = sum(det["weights"][k] * pct[k] for k in pct) / sum(det["weights"].values())
    final = _percentile(det["ensemble_table"], combined)
    return (final, pct) if members else final
