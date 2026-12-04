"""Role 1 — Temporal / NRW anomaly.

Reads each DMA's latest metric row against the DMA's own 28-day baseline (features.py) and asks
two independent questions: which pattern does the pattern_v2 ensemble see (ExtraTrees + XGBoost +
spline logistic regression on 13 base + 13 causal context features, soft vote, temperature-
calibrated; chosen in the tournament documented in backend/train/LEADERBOARD.md), and which
signature rules from the brief fire. The score is the probability of a LOSS pattern only, so a
billing artifact or a demand surge, however unusual, scores low. Uncertainty is explicit: the
90% split-conformal set and the spread between the three members both lower confidence.
"""

from __future__ import annotations

import functools
import json
import math
from pathlib import Path

import warnings

import joblib
import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

from ..ensemble import CLASSES, anomaly_score
from ..features import BASELINE_DAYS, FEATURE_COLUMNS, MIN_BASELINE_DAYS
from .base import Ctx, envelope, evidence

NAME = "temporal"
TITLE = "Temporal / NRW anomaly"
VERSION = "2.0.0"
TECHNIQUES = ["robust 28-day baseline (median/MAD)", "robust z-score", "CUSUM", "7-day trend slope", "signature rules",
              "3-model soft-vote ensemble (ExtraTrees + XGBoost + spline logistic regression)", "13 causal context features",
              "temperature calibration", "split-conformal prediction sets", "member disagreement",
              "anomaly ensemble (IsolationForest, LOF, robust Mahalanobis, robust z, CUSUM)"]

MODELS = Path(__file__).resolve().parents[1] / "models"
LOSS_CLASSES = ("physical_loss_suspected", "demand_plus_loss")
VALUE_FIELDS = ("metered_consumption_kl", "night_flow_kl_h", "inflow_kl")
INFLOW_FEATURES = [FEATURE_COLUMNS.index(c) for c in ("inflow_ratio", "loss_change_frac", "loss_is_negative", "metered_minus_inflow_ratio")]
STALE_AFTER_H = 36  # a daily row describes one day; past a day and a half the picture is out of date
FLAG_FACTOR = 0.6  # stale or estimated values
DISAGREE_FACTOR = 0.7  # rules and model point at different patterns
HISTORY_ROWS = 21
RANGE_ROWS = 3
CONFORMAL_FACTOR = 0.75  # the 90% conformal set holds more than one pattern: the model cannot rule the others out
DISAGREE_STD = 0.15  # members' P(loss) spread above this (15 points) marks a row the ensemble is unsure about
SPREAD_FACTOR = 0.8
ANOMALY_P99 = 0.99  # anomaly_v2 percentile: more unusual than 99% of normal training days


@functools.cache
def _models() -> tuple:
    """Load once per process; a missing or mismatched model raises, and the guard marks the role down."""
    ens = joblib.load(MODELS / "pattern_v2.joblib")
    det = joblib.load(MODELS / "anomaly_v2.joblib")
    v2 = json.loads((MODELS / "pattern_v2.json").read_text(encoding="utf-8"))
    # normal-day reference quantiles of robust z / slope / CUSUM, from the same corpus (pattern_v1 training run)
    ref = json.loads((MODELS / "pattern_v1.json").read_text(encoding="utf-8"))["normal_reference"]
    keep = ("rows", "macro_f1", "accuracy", "false_alarm_rate", "log_loss")
    slim = {
        "name": "pattern_v2", "final_config": v2.get("final_config"), "members": ens.member_names,
        "features": FEATURE_COLUMNS, "context_features": "13 causal context features (app/features_extra.py)",
        "temperature": round(ens.temperature, 4), "coverage_target": ens.coverage_target,
        "metrics": {k: {m: v.get(m) for m in keep} | {"per_class_recall": {c: x["recall"] for c, x in v.get("per_class", {}).items()}}
                    for k, v in v2.get("metrics", {}).items()},
        "baseline_pattern_v1": {k: v.get("macro_f1") for k, v in v2.get("pattern_v1_baseline", {}).get("metrics", {}).items()},
        "calibration_ece_after": {k: v.get("ece_after") for k, v in v2.get("calibration", {}).items() if isinstance(v, dict)},
        "conformal": v2.get("conformal", {}).get("class_conditional", {}),
        "disagreement_auroc": {k: v.get("auroc_std") for k, v in v2.get("disagreement", {}).items() if isinstance(v, dict)},
    }
    return ens, det, ref, slim


def _num(x, digits: int | None = None) -> float | None:
    """A float, or None for a missing value (JSON has no NaN)."""
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return None
    return float(x) if digits is None else round(float(x), digits)


def _flags(m: dict) -> set[str]:
    f = m.get("data_quality_flags") or []
    return set(f.split("|") if isinstance(f, str) else f)


def _pct(ratio: float | None) -> str:
    return "n/a" if ratio is None else f"{round((ratio - 1) * 100):+d}%"


def _carried_inflow(ctx: Ctx, rows: list[int]) -> set[int]:
    """Estimated rows whose inflow is an exact copy of the previous reading (how the holdout is completed).

    A leak raises inflow, so a copied inflow cannot show one. Such inflow is treated as not
    observed, the case the model learned from blank-inflow rows in its corpus.
    """
    out, prev = set(), None
    for j in rows:
        inflow = ctx.metrics[j].get("inflow_kl")
        if inflow is None:
            continue
        if inflow == prev and "estimated" in _flags(ctx.metrics[j]):
            out.add(j)
        prev = inflow
    return out


def _rules(f: dict) -> list[str]:
    """Signature rules, independent of the model. NaN compares False, so a missing value never fires one."""
    met, inf, nf, lcf = f["metered_ratio"] - 1, f["inflow_ratio"] - 1, f["night_flow_ratio"] - 1, f["loss_change_frac"]
    demand = met >= 0.05 and inf >= 0.05
    loss = nf >= 0.10 and lcf >= 0.02
    fired = []
    if met >= 0.15 and abs(inf) <= 0.03 and f["loss_is_negative"] == 1:
        fired.append("billing_artifact")
    if demand and abs(nf) <= 0.05:
        fired.append("demand_surge")
    if loss:
        fired.append("physical_loss_suspected")
    if demand and loss:
        fired.append("demand_plus_loss")
    return fired


def run(ctx: Ctx) -> dict:
    ens, det, ref, slim = _models()
    classes = list(CLASSES)
    by_dma: dict[str, list[int]] = {}
    for i, m in enumerate(ctx.metrics):
        by_dma.setdefault(m["dma_id"], []).append(i)
    latest = {d: next((i for i in reversed(idx) if any(_num(ctx.metrics[i].get(k)) is not None for k in VALUE_FIELDS)), None) for d, idx in by_dma.items()}
    observed = [i for i, m in enumerate(ctx.metrics) if not str(m.get("source", "")).startswith("generated")]
    wanted = sorted({i for i in latest.values() if i is not None} | set(observed))
    carried = set().union(*(_carried_inflow(ctx, idx) for idx in by_dma.values()))
    # The ensemble's context features look back over each DMA's history, so it scores the whole stored
    # history at once (the verifier's rule: pass >= 60 days) and the rows we need are sliced out after.
    frame = ctx.features.copy() if len(ctx.features) else pd.DataFrame(columns=[*FEATURE_COLUMNS, "dma_id", "ts"])
    if carried:  # a copied inflow is not an observation: blank it for the features and the context features alike
        rows_c = sorted(carried)
        frame.loc[frame.index[rows_c], [FEATURE_COLUMNS[k] for k in INFLOW_FEATURES]] = np.nan
        frame.loc[frame.index[rows_c], "inflow_kl"] = np.nan
    X = frame[FEATURE_COLUMNS].to_numpy(dtype=float, copy=True) if len(frame) else np.empty((0, len(FEATURE_COLUMNS)))
    feats = {i: X[i] for i in wanted}
    # a few hundred rows: OpenMP's thread team costs more than it saves and stalls when the CPU is busy
    with threadpool_limits(1, user_api="openmp"), warnings.catch_warnings():
        warnings.simplefilter("ignore")
        if len(frame):
            members = ens.member_proba(frame)
            P = ens.combine(list(members.values()))
            loss_idx = [classes.index(c) for c in LOSS_CLASSES]
            spread = np.stack([m[:, loss_idx].sum(axis=1) for m in members.values()]).std(axis=0)
            sets = ens.conformal_set(P)
            anom = anomaly_score(frame, det)
        else:
            members, P, spread, sets, anom = {}, np.empty((0, 5)), np.empty(0), [], np.empty(0)
    proba = {i: P[i] for i in wanted}
    unc = {i: {"conformal_set": sets[i], "spread": float(spread[i]), "anomaly_pct": float(anom[i]),
               "members": {n: {c: round(float(v), 4) for c, v in zip(classes, m[i])} for n, m in members.items()}} for i in wanted}

    out = {}
    for d in ctx.dmas:
        dma = d["dma_id"]
        i = latest.get(dma)
        out[dma] = _no_data(dma) if i is None else _assess(ctx, dma, i, by_dma[dma], dict(zip(classes, proba[i].tolist())), feats[i], i in carried, unc[i], ref)

    row_predictions = []
    for i in observed:
        m, p = ctx.metrics[i], proba[i]
        row_predictions.append({"dma_id": m["dma_id"], "ts": m["ts"], "obs_kind": m.get("obs_kind"), "finding": classes[int(np.argmax(p))],
                                "probs": {c: round(float(v), 4) for c, v in zip(classes, p)}, "conformal_set": unc[i]["conformal_set"]})
    return {"dmas": out, "extra": {"model": slim, "row_predictions": row_predictions}}


def _no_data(dma: str) -> dict:
    return envelope(dma, score=0.0, confidence=0.0, finding="no_data", status="degraded",
                    summary="No flow metrics for this DMA, so the temporal check cannot run.",
                    caveats=["No dma_metrics row with values has been ingested for this DMA."])


def _assess(ctx: Ctx, dma: str, i: int, rows: list[int], probs: dict[str, float], x: np.ndarray, carried: bool, unc: dict, ref: dict) -> dict:
    m = ctx.metrics[i]
    f = dict(zip(FEATURE_COLUMNS, x.tolist()))
    src = f"dma_metrics {dma} {m['ts']}"
    met, nf, inf = (_num(m.get(k)) for k in VALUE_FIELDS)
    if carried:
        inf = None
    r_nf, r_met, r_inf, lcf = (_num(f[k]) for k in ("night_flow_ratio", "metered_ratio", "inflow_ratio", "loss_change_frac"))

    finding = max(probs, key=probs.get)
    score = sum(probs.get(c, 0.0) for c in LOSS_CLASSES)
    days = _num(f["baseline_days_available"]) or 0.0
    # below this features.py leaves every ratio blank, so the model's class would be a guess from blanks
    no_baseline = days < MIN_BASELINE_DAYS
    fired = _rules(f)
    disagree = bool(fired) and finding not in fired

    # Loss in kL/day against its baseline, recovered from the features (baseline = value / ratio)
    loss = None if inf is None or met is None else inf - met
    base_inf = inf / r_inf if inf is not None and r_inf else None
    base_loss = loss - lcf * base_inf if loss is not None and lcf is not None and base_inf is not None else None
    ok_daily = [j for j in rows if j <= i and ctx.metrics[j].get("obs_kind") == "daily" and _flags(ctx.metrics[j]) == {"ok"}
                and _num(ctx.metrics[j].get("inflow_kl")) is not None and _num(ctx.metrics[j].get("metered_consumption_kl")) is not None][-RANGE_ROWS:]
    recent = [ctx.metrics[j]["inflow_kl"] - ctx.metrics[j]["metered_consumption_kl"] for j in ok_daily]

    # Confidence: how sure the model is, times how much the data deserves trust
    caveats = []
    q_base = min(1.0, days / BASELINE_DAYS)
    if q_base < 1:
        caveats.append(f"Baseline has {days:.0f} of {BASELINE_DAYS} clean days; confidence reduced.")
    later = [ctx.metrics[j] for j in rows if j > i]  # flag-only rows (Scenario C) that arrived after the last values
    bad_flags = (_flags(m) | {fl for r in later for fl in _flags(r)}) & {"stale", "estimated"}
    q_flag = FLAG_FACTOR if bad_flags else 1.0
    if "estimated" in _flags(m):
        caveats.append("Latest row is flagged estimated (some values imputed); confidence reduced.")
    if "stale" in _flags(m):
        caveats.append("Latest row is flagged stale (values carried forward); confidence reduced.")
    for r in later:
        caveats.append(f"Row at {r['ts']} flags the feed {', '.join(sorted(_flags(r)))} with no new values; last values are from {m['ts']}.")
    age = ctx.hours_since(m["ts"])
    q_age = min(1.0, STALE_AFTER_H / age) if age and age > STALE_AFTER_H else 1.0
    if q_age < 1:
        caveats.append(f"Latest metric row ({m['ts']}) is {age:.0f} h older than the platform clock; confidence reduced.")
    q_agree = DISAGREE_FACTOR if disagree else 1.0
    if disagree:
        caveats.append(f"Signature rules ({', '.join(fired)}) disagree with the pattern model ({finding}); confidence reduced, needs verification.")
    if carried:
        caveats.append("Inflow on this estimated row repeats the previous reading, so it is treated as not observed: apparent loss and the loss rules cannot be checked.")
    elif inf is None:
        caveats.append("Inflow is missing on the latest row, so apparent loss and the loss rules cannot be checked.")
    if finding == "billing_artifact":
        caveats.append("Apparent loss on this row is distorted by billing; use the last clean days' loss range instead.")
    cset = unc["conformal_set"]
    q_set = CONFORMAL_FACTOR if len(cset) > 1 else 1.0
    if q_set < 1:
        others = [c.replace("_", " ") for c in cset if c != finding]
        caveats.append(f"At 90% coverage the model cannot rule out {', '.join(others)}; confidence reduced.")
    q_spread = SPREAD_FACTOR if unc["spread"] > DISAGREE_STD else 1.0
    if q_spread < 1:
        caveats.append(f"The three ensemble members disagree on loss (spread {unc['spread']:.2f}); confidence reduced, needs verification.")
    confidence = probs[finding] * q_base * q_flag * q_age * q_agree * q_set * q_spread

    # Evidence, strongest loss signals first
    ev = [
        evidence("Night flow vs 28-day baseline", nf, unit="kL/h", baseline=nf / r_nf if nf is not None and r_nf else None, source=src,
                 kind="support" if r_nf is not None and r_nf >= 1.10 else "against" if r_nf is not None and abs(r_nf - 1) <= 0.05 else "context"),
        evidence("Apparent loss (inflow − metered) vs baseline", loss, unit="kL/day", baseline=base_loss, source=src,
                 kind="support" if lcf is not None and lcf >= 0.02 else "against" if loss is not None and loss < 0 else "context"),
        evidence("Metered consumption change vs baseline", None if r_met is None else (r_met - 1) * 100, unit="%", source=src, kind="context"),
        evidence("Inflow change vs baseline", None if r_inf is None else (r_inf - 1) * 100, unit="%", source=src, kind="context"),
    ]
    for label, col, unit in (("Night-flow CUSUM, 14 days", "night_flow_cusum_14d", "cumulative excess ratio"),
                             ("Night-flow robust z-score", "night_flow_robust_z", "MAD units"),
                             ("Night-flow trend, 7 days", "night_flow_slope_7d", "% of baseline per day")):
        v, p95 = _num(f[col]), ref[col]["p95"]
        ev.append(evidence(label, v, unit=unit, baseline=p95, source=f"{src} (baseline = 95th percentile on normal training days)",
                           kind="support" if v is not None and v > p95 else "context"))
    rule_text = {
        "billing_artifact": f"metered {_pct(r_met)}, inflow {_pct(r_inf)}, apparent loss negative",
        "demand_surge": f"metered {_pct(r_met)} and inflow {_pct(r_inf)} up together, night flow {_pct(r_nf)}",
        "physical_loss_suspected": f"night flow {_pct(r_nf)}, apparent loss up {lcf or 0:.1%} of baseline inflow",
        "demand_plus_loss": f"demand up (metered {_pct(r_met)}, inflow {_pct(r_inf)}) and night flow {_pct(r_nf)}",
    }
    for rule in fired:
        ev.append(evidence(f"Signature rule: {rule}", rule_text[rule], source=src, kind="support" if rule in LOSS_CLASSES else "against"))
    if "billing_batch" in _flags(m):
        ev.append(evidence("Data-quality flag billing_batch on the row", "billing_batch", source=src, kind="against"))

    # the anomaly ensemble flags any unusual day, billing included, so it supports loss only when the model sees loss
    ap = unc["anomaly_pct"]
    ev.append(evidence("Anomaly ensemble: more unusual than this share of normal days", ap, baseline=ANOMALY_P99,
                       source=f"{src} (anomaly_v2: IsolationForest, LOF, robust Mahalanobis, robust z, CUSUM)",
                       kind="support" if ap > ANOMALY_P99 and finding in LOSS_CLASSES else "context"))
    for c, p in sorted(probs.items(), key=lambda kv: -kv[1]):
        if p >= 0.05 and not no_baseline:
            ev.append(evidence(f"Ensemble P({c}), calibrated", p, source=f"pattern_v2 on {src}", kind="context"))
    ev.append(evidence("90% conformal prediction set", ", ".join(cset), source=f"pattern_v2 on {src}", kind="context"))

    excess = None if loss is None or base_loss is None else loss - base_loss
    loss_txt = "apparent loss could not be checked" if excess is None else f"apparent loss {round(excess):+d} kL/day vs baseline"
    summary = {
        "physical_loss_suspected": f"Suspected physical loss: night flow {_pct(r_nf)} vs its 28-day baseline, {loss_txt}; needs verification.",
        "demand_plus_loss": f"Unusual pattern: demand rose (metered {_pct(r_met)}, inflow {_pct(r_inf)}) while night flow is {_pct(r_nf)} vs baseline, "
                            f"{loss_txt}: suspected loss on top of a demand surge; needs verification.",
        "billing_artifact": f"Metered consumption {_pct(r_met)} with inflow {_pct(r_inf)} and apparent loss negative: "
                            "looks like a billing or meter-reading artifact, not a loss signal; billing data needs verification.",
        "demand_surge": f"Metered {_pct(r_met)} and inflow {_pct(r_inf)} rose together with night flow {_pct(r_nf)}: "
                        "unusual pattern consistent with a demand surge rather than a loss.",
        "normal": f"No unusual pattern: night flow {_pct(r_nf)} vs its 28-day baseline, {loss_txt}.",
    }[finding]
    model_top = probs[finding]
    if no_baseline:
        finding, score, confidence = "no_baseline", 0.0, 0.0
        summary = (f"Too little clean history to compare: {days:.0f} of {BASELINE_DAYS} baseline days, {MIN_BASELINE_DAYS} needed, "
                   "so night flow and apparent loss cannot be judged yet; needs verification.")

    hist = []
    for j in rows[-HISTORY_ROWS:]:
        h = ctx.metrics[j]
        hist.append({"ts": h["ts"], "night_flow_kl_h": _num(h.get("night_flow_kl_h")), "night_flow_ratio": _num(ctx.features.iloc[j]["night_flow_ratio"], 4),
                     "source": h.get("source"), "flags": sorted(_flags(h))})
    details = {
        "probs": {c: round(p, 4) for c, p in probs.items()},
        "features": {c: _num(v, 4) for c, v in f.items()},
        "rules": fired,
        "loss": {"excess_kl_day": None if excess is None else round(excess, 2),
                 "apparent_loss_kl_day": None if loss is None else round(loss, 2),
                 "baseline_loss_kl_day": None if base_loss is None else round(base_loss, 2),
                 "recent_range": [round(min(recent), 2), round(max(recent), 2)] if recent else None,
                 "recent_range_rows": [ctx.metrics[j]["ts"] for j in ok_daily]},
        "anomaly_percentile": round(unc["anomaly_pct"], 4),
        "conformal_set": cset,
        "member_spread": round(unc["spread"], 4),
        "members": unc["members"],
        "history": hist,
        "latest_ts": m["ts"],
        "confidence_factors": {"model_top_prob": round(model_top, 4), "baseline": round(q_base, 3), "flags": q_flag, "age": round(q_age, 3),
                               "agreement": q_agree, "conformal": q_set, "member_spread": q_spread},
    }
    status = "degraded" if q_flag < 1 or q_age < 1 or no_baseline else "ok"
    return envelope(dma, score=score, confidence=confidence, finding=finding, summary=summary, evidence=ev, caveats=caveats, status=status, details=details)
