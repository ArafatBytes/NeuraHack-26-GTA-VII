"""Context features for the temporal pattern model, added on top of features.py.

The base features compare one day against a 28-day median. Two confusions survive that:
demand_surge vs normal and demand_plus_loss vs physical_loss_suspected, both worse when a DMA
has a strong weekly rhythm or noisy meters. These features add what one day cannot show:

  weekday   a Friday is compared with Fridays, so a weekly peak is not read as a surge
  noise     a change is measured in units of the DMA's own day-to-day spread
  persist   a surge or a leak lasts days, a noisy day does not
  agreement does inflow rise by what consumption rose (demand) or by more (loss)

Same rules as features.py: numpy and pandas only, no file I/O, never reads a label, and a row
uses only its own DMA's rows up to its own day.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

from .features import _daily_baselines, _day_numbers, _flag_tokens, _number, _row_median, _take

EXTRA_COLUMNS: list[str] = [
    # metered / (baseline metered x weekday factor). The factor is the median of the 4 same-weekday
    # values in the calendar window [t-35, t-8] over the mean of the 7 weekday medians.
    "metered_ratio_dow",
    # inflow / (baseline inflow + the weekday's extra consumption): the weekly rhythm is consumption
    "inflow_ratio_dow",
    # (metered - weekday-adjusted baseline) / baseline inflow: the consumption change in inflow units,
    # directly comparable with loss_change_frac
    "metered_change_frac",
    # (metered_ratio_dow - 1) / the DMA's metered noise: robust spread (1.4826 x MAD) of the window's
    # values around their own weekday medians
    "metered_z",
    # the next five are means over the clean days of [t-2, t] (not stale, metered not above inflow)
    "metered_ratio_mean_3d",
    "metered_ratio_dow_mean_3d",
    # mean metered_z x sqrt(days): a 3-day test statistic, ~N(0, 1) on normal days whatever the noise
    "metered_z_3d",
    "inflow_ratio_mean_3d",
    "loss_change_frac_mean_3d",
    # clean days of [t-6, t] with metered_z > 1.5: a surge stays up, a noisy day does not
    "metered_up_days_7d",
    # (loss - baseline loss) / the DMA's loss noise: robust spread of day-to-day loss differences in
    # [t-35, t-8] / sqrt(2), which a leak's start or end barely moves
    "loss_z",
    "loss_z_3d",
    # share of the 3-day inflow rise that metered consumption explains, in [-1, 2]: ~1 is demand,
    # ~0 is loss. Only when weekday-adjusted inflow rose >= 2% on average, NaN otherwise.
    "consumption_share_3d",
]

WINDOW = np.arange(-35, -7)  # [t-35, t-8]: the base window's span without exclusions, 4 of each weekday
MIN_PER_WEEKDAY = 2
UP_Z = 1.5
SHARE_MIN_INFLOW_RISE = 0.02


def _rolling(daily: np.ndarray, width: int) -> tuple[np.ndarray, np.ndarray]:
    """Sum and count of the finite values in [t-width+1, t] for every day t."""
    seen = np.isfinite(daily)
    s = np.concatenate([[0.0], np.cumsum(np.where(seen, daily, 0.0))])
    n = np.concatenate([[0], np.cumsum(seen)])
    t = np.arange(1, len(daily) + 1)
    lo = np.maximum(t - width, 0)
    return s[t] - s[lo], (n[t] - n[lo]).astype(float)


def _mean(daily: np.ndarray, width: int) -> np.ndarray:
    s, n = _rolling(daily, width)
    return np.where(n > 0, s / np.maximum(n, 1), np.nan)


def _weekday_profile(met_daily: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Per day: factor of the day's weekday vs the week, and metered noise (relative), from [t-35, t-8]."""
    span = len(met_daily)
    cells = _take(met_daily, np.arange(span)[:, None] + WINDOW).reshape(span, 4, 7)  # [:, :, 0] = t's weekday
    med = _row_median(cells.transpose(0, 2, 1).reshape(-1, 4)).reshape(span, 7)
    med[np.isfinite(cells).sum(axis=1) < MIN_PER_WEEKDAY] = np.nan
    factor = med[:, 0] / med.mean(axis=1)  # NaN unless all 7 weekdays have a median
    noise = 1.4826 * _row_median(np.abs(cells / med[:, None, :] - 1).reshape(span, 28))
    return factor, np.maximum(noise, 0.005)


def _loss_noise(loss_daily: np.ndarray, inf_base: np.ndarray) -> np.ndarray:
    span = len(loss_daily)
    w = _take(loss_daily, np.arange(span)[:, None] + WINDOW)
    sd = 1.4826 * _row_median(np.abs(np.diff(w, axis=1))) / np.sqrt(2)
    return np.maximum(sd, 0.005 * inf_base)


def compute_extra(df: pd.DataFrame) -> pd.DataFrame:
    """EXTRA_COLUMNS for every row of df, row-aligned, from data up to each row's day.

    Reads dma_id, ts, metered_consumption_kl, night_flow_kl_h, inflow_kl, data_quality_flags and
    the FEATURE_COLUMNS already computed by features.compute_features for the same rows.
    """
    out = {c: np.full(len(df), np.nan) for c in EXTRA_COLUMNS}
    if df.empty:
        return pd.DataFrame(out, index=df.index, columns=EXTRA_COLUMNS)

    dmas = df["dma_id"].astype(str).to_numpy()
    ts_ns, days = _day_numbers(df["ts"])
    met, nf, inf = (_number(df, c) for c in ("metered_consumption_kl", "night_flow_kl_h", "inflow_kl"))
    base_feat = {c: _number(df, c) for c in ("metered_ratio", "inflow_ratio", "loss_change_frac")}
    flags = [_flag_tokens(f) for f in df["data_quality_flags"]]
    no_values = np.isnan(met) & np.isnan(nf) & np.isnan(inf)
    is_ok = np.array([f == {"ok"} for f in flags]) & np.isfinite(nf) & np.isfinite(met)
    stale = np.array(["stale" in f for f in flags])

    order = np.lexsort((ts_ns, dmas))
    starts = np.flatnonzero(dmas[order][1:] != dmas[order][:-1]) + 1
    for idx in np.split(order, starts):
        # as in features.py: flag-only rows take the values of the latest row that had any
        source = np.maximum.accumulate(np.where(no_values[idx], -1, np.arange(len(idx))))
        fill = no_values[idx] & (source >= 0)
        for values in (met, nf, inf):
            values[idx[fill]] = values[idx[source[fill]]]

        day = days[idx] - days[idx[0]]
        span = int(day[-1]) + 1

        def daily(values: np.ndarray, keep: np.ndarray) -> np.ndarray:
            result = np.full(span, np.nan)
            result[day[keep]] = values[keep]  # the latest row of a day wins
            return result

        m, i, ok = met[idx], inf[idx], is_ok[idx]
        billing_like = m > i  # metered above inflow: a billing jump, kept out of profiles and means
        base = _daily_baselines(daily(nf[idx], ok), daily(m, ok), daily(i, ok))
        factor, met_noise = _weekday_profile(daily(m, ok & ~billing_like))
        loss_noise = _loss_noise(daily(i - m, ok & ~billing_like), base["inf"])

        bm, bi, f = base["met"][day], base["inf"][day], factor[day]
        met_dow = bm * f
        inf_dow = bi + met_dow - bm
        row = {
            "metered_ratio_dow": m / met_dow,
            "inflow_ratio_dow": i / inf_dow,
            "metered_change_frac": (m - met_dow) / bi,
            "metered_z": (m / met_dow - 1) / met_noise[day],
            "loss_z": ((i - m) - base["loss"][day]) / loss_noise[day],
        }
        for c, v in row.items():
            out[c][idx] = v

        clean = ~stale[idx] & ~billing_like
        d = {c: daily(v, clean) for c, v in row.items()}
        d.update({c: daily(base_feat[c][idx], clean) for c in base_feat})
        d["inflow_change_frac"] = daily((i - inf_dow) / bi, clean)

        for c in ("metered_ratio", "metered_ratio_dow", "inflow_ratio", "loss_change_frac"):
            out[f"{c}_mean_3d"][idx] = _mean(d[c], 3)[day]
        for c in ("metered_z", "loss_z"):
            s, n = _rolling(d[c], 3)
            out[f"{c}_3d"][idx] = np.where(n > 0, s / np.sqrt(np.maximum(n, 1)), np.nan)[day]  # mean x sqrt(n)
        up = np.where(np.isfinite(d["metered_z"]), d["metered_z"] > UP_Z, np.nan)
        s, n = _rolling(up, 7)
        out["metered_up_days_7d"][idx] = np.where(n > 0, s, np.nan)[day]

        both = np.isfinite(d["metered_change_frac"]) & np.isfinite(d["inflow_change_frac"])
        s_met, n = _rolling(np.where(both, d["metered_change_frac"], np.nan), 3)
        s_inf, _ = _rolling(np.where(both, d["inflow_change_frac"], np.nan), 3)
        rose = (n > 0) & (s_inf >= SHARE_MIN_INFLOW_RISE * n)
        out["consumption_share_3d"][idx] = np.where(rose, np.clip(s_met / np.where(rose, s_inf, 1), -1, 2), np.nan)[day]

    return pd.DataFrame(out, index=df.index, columns=EXTRA_COLUMNS).replace([np.inf, -np.inf], np.nan)

