"""Pure feature-engineering module for DMA water-loss detection.

Imports only numpy and pandas; performs no file I/O and never reads label or
ground-truth columns. Shared by the live platform and the offline generator in
Gemma-Bhai/, so training and inference always use the same code.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping

import numpy as np
import pandas as pd

# Every feature is a change against the DMA's own baseline. Level features such as
# loss / inflow are left out on purpose: they describe what is normal for a DMA, so a
# model learns "high-loss DMA = leak" and raises false alarms on unfamiliar DMAs.
FEATURE_COLUMNS: list[str] = [
    "night_flow_ratio",
    "night_flow_robust_z",
    "metered_ratio",
    "inflow_ratio",
    "loss_change_frac",
    "loss_is_negative",
    "metered_minus_inflow_ratio",
    "night_flow_ratio_mean_3d",
    "night_flow_slope_7d",
    "night_flow_cusum_14d",
    "baseline_days_available",
    "is_stale",
    "is_estimated",
]

BASELINE_DAYS = 28
BASELINE_GAP_DAYS = 8  # the window ends at t-8, so a new leak cannot enter its own baseline
MIN_BASELINE_DAYS = 14

# A day with both signs of physical loss is kept out of later baselines. Without this, a
# leak older than about three weeks becomes the DMA's "normal" and disappears.
SUSPECT_NIGHT_FLOW_RATIO = 1.05
SUSPECT_LOSS_CHANGE_FRAC = 0.02


def _row_median(a: np.ndarray) -> np.ndarray:
    """Median of each row, ignoring NaN. Rows with no finite value give NaN."""
    s = np.sort(a, axis=1)  # NaN sorts last
    n = np.isfinite(a).sum(axis=1)
    rows = np.arange(len(a))
    mid = (s[rows, np.maximum(n - 1, 0) // 2] + s[rows, np.minimum(n // 2, a.shape[1] - 1)]) / 2.0
    return np.where(n > 0, mid, np.nan)


def _baseline_windows(excluded: np.ndarray) -> np.ndarray:
    """Day indices of each day's baseline window, shape (days, 28).

    With nothing excluded this is the calendar window [t-35, t-8]. Excluded days are
    skipped and the window reaches further back. Negative indices are before the data.
    """
    pad = BASELINE_DAYS + BASELINE_GAP_DAYS
    eligible = np.concatenate([np.arange(-pad, 0), np.flatnonzero(~excluded)])
    last = np.searchsorted(eligible, np.arange(len(excluded)) - BASELINE_GAP_DAYS, side="right")
    return eligible[last[:, None] + np.arange(-BASELINE_DAYS, 0)]


def _take(values: np.ndarray, windows: np.ndarray) -> np.ndarray:
    return np.where(windows >= 0, values[np.maximum(windows, 0)], np.nan)


def _daily_baselines(nf: np.ndarray, met: np.ndarray, inf: np.ndarray) -> dict[str, np.ndarray]:
    """Causal baselines per day, from "ok" daily values (NaN where there is no "ok" row)."""
    loss = inf - met
    excluded = np.zeros(len(nf), dtype=bool)
    # Day t depends only on days up to t-8, so each pass settles at least 8 more days and
    # the loop ends at the same answer as a day-by-day calculation.
    while True:
        windows = _baseline_windows(excluded)
        w_nf = _take(nf, windows)
        available = np.isfinite(w_nf).sum(axis=1)
        usable = available >= MIN_BASELINE_DAYS
        nf_base = np.where(usable, _row_median(w_nf), np.nan)
        inf_base = np.where(usable, _row_median(_take(inf, windows)), np.nan)
        loss_base = np.where(usable, _row_median(_take(loss, windows)), np.nan)
        suspect = (nf > SUSPECT_NIGHT_FLOW_RATIO * nf_base) & (
            loss - loss_base > SUSPECT_LOSS_CHANGE_FRAC * inf_base
        )
        if np.array_equal(suspect, excluded):
            break
        excluded = suspect

    mad = _row_median(np.abs(w_nf - nf_base[:, None]))
    return {
        "available": available.astype(float),
        "nf": nf_base,
        "nf_spread": np.maximum(1.4826 * mad, 0.01 * nf_base),
        "met": np.where(usable, _row_median(_take(met, windows)), np.nan),
        "inf": inf_base,
        "loss": loss_base,
    }


def _trends(ratio: np.ndarray, repair_days: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """3-day mean, 7-day slope (% of baseline per day) and 14-day CUSUM of night-flow ratio.

    The windows never reach back past the latest repair before day t.
    """
    mean_3d, slope_7d, cusum_14d = (np.full(len(ratio), np.nan) for _ in range(3))
    for t in np.flatnonzero(np.isfinite(ratio)):
        past_repairs = repair_days[repair_days < t]
        start = max(0, int(past_repairs.max()) + 1) if past_repairs.size else 0

        win3 = ratio[max(start, t - 2) : t + 1]
        mean_3d[t] = win3[np.isfinite(win3)].mean()

        s7 = max(start, t - 6)
        win7 = ratio[s7 : t + 1]
        seen = np.isfinite(win7)
        if seen.sum() >= 2:
            x = np.arange(s7, t + 1, dtype=float)[seen]
            y = win7[seen] * 100.0
            x -= x.mean()
            slope_7d[t] = (x * (y - y.mean())).sum() / (x**2).sum()

        s = 0.0
        for r in ratio[max(start, t - 13) : t + 1].tolist():
            if r == r:  # skip NaN
                s = max(0.0, s + (r - 1.0) - 0.02)
        cusum_14d[t] = s
    return mean_3d, slope_7d, cusum_14d


def _day_numbers(ts: pd.Series) -> tuple[np.ndarray, np.ndarray]:
    """Timestamps as (nanoseconds, whole days) since 1970.

    The unit is set explicitly because pandas 2 and 3 parse dates to different ones.
    """
    ns = pd.to_datetime(ts, utc=True).dt.as_unit("ns").astype("int64").to_numpy()
    return ns, ns // 86_400_000_000_000


def _number(df: pd.DataFrame, column: str) -> np.ndarray:
    if column not in df.columns:
        return np.full(len(df), np.nan)
    return pd.to_numeric(df[column], errors="coerce").to_numpy(dtype=float, copy=True)


def _flag_tokens(value: object) -> set[str]:
    """Flags arrive as "stale|estimated" from CSV and as a list after ingest."""
    if isinstance(value, (list, tuple, np.ndarray)):
        return {str(v).strip() for v in value}
    return {v.strip() for v in value.split("|")} if isinstance(value, str) else set()


def compute_features(
    df: pd.DataFrame,
    repairs: Mapping[str, Iterable[object]] | None = None,
) -> pd.DataFrame:
    """Compute size-invariant features that use no data from after each row's day.

    Reads only dma_id, ts, metered_consumption_kl, night_flow_kl_h, inflow_kl and
    data_quality_flags. Never reads any label, ground_truth_tag, event_id or true_* column.

    A row with flags but no metric values (Scenario C) keeps the DMA's last known values.

    repairs maps a DMA to the times its leak repairs were closed, for example
    {"DMA-GUL-014": ["2025-12-01T20:15:00Z"]}. Trend features restart the next day, so a
    repaired leak does not keep raising an alarm (Scenario E).
    """
    if df.empty:
        return pd.DataFrame(index=df.index, columns=FEATURE_COLUMNS, dtype=float)

    dmas = df["dma_id"].astype(str).to_numpy()
    ts_ns, days = _day_numbers(df["ts"])
    metered = _number(df, "metered_consumption_kl")
    night_flow = _number(df, "night_flow_kl_h")
    inflow = _number(df, "inflow_kl")
    flags = [_flag_tokens(f) for f in df["data_quality_flags"]]

    no_values = np.isnan(metered) & np.isnan(night_flow) & np.isnan(inflow)
    is_ok = np.array([f == {"ok"} for f in flags]) & np.isfinite(night_flow) & np.isfinite(metered)

    out = {name: np.full(len(df), np.nan) for name in FEATURE_COLUMNS}
    out["is_stale"] = np.array(["stale" in f for f in flags], dtype=float)
    out["is_estimated"] = np.array(["estimated" in f for f in flags], dtype=float)

    order = np.lexsort((ts_ns, dmas))
    starts = np.flatnonzero(dmas[order][1:] != dmas[order][:-1]) + 1
    for idx in np.split(order, starts):
        # Flag-only rows take the values of the latest row that had any
        source = np.maximum.accumulate(np.where(no_values[idx], -1, np.arange(len(idx))))
        fill = no_values[idx] & (source >= 0)
        for values in (metered, night_flow, inflow):
            values[idx[fill]] = values[idx[source[fill]]]

        first_day = days[idx[0]]
        day = days[idx] - first_day
        span = int(day[-1]) + 1

        # One value per calendar day; the latest row of a day wins
        def daily(values: np.ndarray, keep: np.ndarray) -> np.ndarray:
            result = np.full(span, np.nan)
            result[day[keep]] = values[idx[keep]]
            return result

        ok = is_ok[idx]
        base = _daily_baselines(daily(night_flow, ok), daily(metered, ok), daily(inflow, ok))

        closed = list((repairs or {}).get(dmas[idx[0]], ()))
        repair_days = _day_numbers(pd.Series(closed))[1] - first_day if closed else np.array([], dtype=int)
        every_row = np.ones(len(idx), dtype=bool)
        mean_3d, slope_7d, cusum_14d = _trends(daily(night_flow, every_row) / base["nf"], repair_days)

        nf, met, inf = night_flow[idx], metered[idx], inflow[idx]
        loss = inf - met
        has_nf = np.isfinite(nf)
        out["night_flow_ratio"][idx] = nf / base["nf"][day]
        out["night_flow_robust_z"][idx] = (nf - base["nf"][day]) / base["nf_spread"][day]
        out["metered_ratio"][idx] = met / base["met"][day]
        out["inflow_ratio"][idx] = inf / base["inf"][day]
        out["loss_change_frac"][idx] = (loss - base["loss"][day]) / base["inf"][day]
        out["loss_is_negative"][idx] = np.where(np.isfinite(loss), loss < 0, np.nan)
        out["night_flow_ratio_mean_3d"][idx] = np.where(has_nf, mean_3d[day], np.nan)
        out["night_flow_slope_7d"][idx] = np.where(has_nf, slope_7d[day], np.nan)
        out["night_flow_cusum_14d"][idx] = np.where(has_nf, cusum_14d[day], np.nan)
        out["baseline_days_available"][idx] = base["available"][day]

    out["metered_minus_inflow_ratio"] = out["metered_ratio"] - out["inflow_ratio"]
    return pd.DataFrame(out, index=df.index, columns=FEATURE_COLUMNS).replace([np.inf, -np.inf], np.nan)
