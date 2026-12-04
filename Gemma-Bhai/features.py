"""Pure feature-engineering module for DMA water-loss detection.

Imports only numpy and pandas; performs no file I/O and never reads label or
ground-truth columns. Designed for shared use between offline training and the
live Probaho inference pipeline.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

FEATURE_COLUMNS: list[str] = [
    "night_flow_ratio",
    "night_flow_robust_z",
    "metered_ratio",
    "inflow_ratio",
    "loss_frac",
    "loss_change_frac",
    "loss_is_negative",
    "metered_minus_inflow_ratio",
    "night_share",
    "night_flow_ratio_mean_3d",
    "night_flow_slope_7d",
    "night_flow_cusum_14d",
    "baseline_days_available",
    "is_stale",
    "is_estimated",
]


def compute_features(df: pd.DataFrame) -> pd.DataFrame:
    """Compute leak-free, size-invariant features from raw DMA metric rows.

    Reads only raw metric columns (dma_id, ts, metered_consumption_kl,
    night_flow_kl_h, inflow_kl, data_quality_flags). Never accesses any label,
    ground_truth_tag, event_id, or true_* column.
    """
    if df.empty:
        return pd.DataFrame(index=df.index, columns=FEATURE_COLUMNS, dtype=float)

    raw_dmas = df["dma_id"].astype(str).to_numpy()
    ts_utc = pd.to_datetime(df["ts"], utc=True)
    day_ords = (ts_utc.dt.normalize().astype("int64").to_numpy()) // 86_400_000_000_000
    ts_ns = ts_utc.astype("int64").to_numpy()

    metered = pd.to_numeric(df["metered_consumption_kl"], errors="coerce").to_numpy(dtype=float)
    night_flow = pd.to_numeric(df["night_flow_kl_h"], errors="coerce").to_numpy(dtype=float)
    if "inflow_kl" in df.columns:
        inflow = pd.to_numeric(df["inflow_kl"], errors="coerce").to_numpy(dtype=float)
    else:
        inflow = np.full(len(df), np.nan, dtype=float)

    flags_series = (
        df["data_quality_flags"].fillna("").astype(str).str.strip()
        if "data_quality_flags" in df.columns
        else pd.Series("", index=df.index)
    )
    flags_arr = flags_series.to_numpy()

    n = len(df)
    out = np.full((n, len(FEATURE_COLUMNS)), np.nan, dtype=float)

    # Precompute flag-only features vectorized across all rows
    is_exact_ok = flags_arr == "ok"
    is_stale_arr = np.fromiter(
        ("stale" in f.split("|") if f else False for f in flags_arr), dtype=float, count=n
    )
    is_est_arr = np.fromiter(
        ("estimated" in f.split("|") if f else False for f in flags_arr), dtype=float, count=n
    )

    valid_inflow = np.isfinite(inflow) & (inflow > 0.0)
    apparent_loss = np.where(np.isfinite(inflow) & np.isfinite(metered), inflow - metered, np.nan)
    loss_frac_all = np.where(valid_inflow & np.isfinite(apparent_loss), apparent_loss / inflow, np.nan)
    loss_neg_all = np.where(np.isfinite(apparent_loss) & (apparent_loss < 0.0), 1.0, 0.0)
    night_share_all = np.where(
        valid_inflow & np.isfinite(night_flow), (night_flow * 24.0) / inflow, np.nan
    )

    out[:, 4] = loss_frac_all
    out[:, 6] = loss_neg_all
    out[:, 8] = night_share_all
    out[:, 12] = 0.0  # baseline_days_available default
    out[:, 13] = is_stale_arr
    out[:, 14] = is_est_arr

    # Group row indices by dma_id while preserving deterministic chronological processing
    order = np.lexsort((ts_ns, day_ords, raw_dmas))
    sorted_dmas = raw_dmas[order]
    split_pts = np.flatnonzero(sorted_dmas[1:] != sorted_dmas[:-1]) + 1
    groups = np.split(order, split_pts)

    for idx in groups:
        g_days = day_ords[idx]
        d0 = int(g_days[0])
        span = int(g_days[-1]) - d0 + 1
        rel_days = g_days - d0

        # Dense daily arrays for baseline lookup (strictly "ok" rows; calendar day t-35..t-8)
        ok_nf = np.full(span, np.nan, dtype=float)
        ok_met = np.full(span, np.nan, dtype=float)
        ok_inf = np.full(span, np.nan, dtype=float)
        ok_loss = np.full(span, np.nan, dtype=float)
        ok_day = np.zeros(span, dtype=bool)

        # Latest observation per calendar day for multi-day ratio series (up to day t)
        day_nf = np.full(span, np.nan, dtype=float)
        day_met = np.full(span, np.nan, dtype=float)
        day_inf = np.full(span, np.nan, dtype=float)

        for row_i, rd in zip(idx, rel_days):
            day_nf[rd] = night_flow[row_i]
            day_met[rd] = metered[row_i]
            day_inf[rd] = inflow[row_i]
            if is_exact_ok[row_i] and np.isfinite(night_flow[row_i]) and np.isfinite(metered[row_i]):
                ok_day[rd] = True
                ok_nf[rd] = night_flow[row_i]
                ok_met[rd] = metered[row_i]
                if np.isfinite(inflow[row_i]):
                    ok_inf[rd] = inflow[row_i]
                    ok_loss[rd] = inflow[row_i] - metered[row_i]

        # Build [t-35, t-8] sliding windows over padded calendar grid (pad 35 NaNs on left)
        pad = 35
        ok_day_pad = np.concatenate([np.zeros(pad, dtype=bool), ok_day])
        ok_nf_pad = np.concatenate([np.full(pad, np.nan), ok_nf])
        ok_met_pad = np.concatenate([np.full(pad, np.nan), ok_met])
        ok_inf_pad = np.concatenate([np.full(pad, np.nan), ok_inf])
        ok_loss_pad = np.concatenate([np.full(pad, np.nan), ok_loss])

        # Window for day t covers indices [t, t+27] in the padded array (= original [t-35, t-8]).
        w_ok = np.lib.stride_tricks.sliding_window_view(ok_day_pad[: span + 27], 28)
        w_nf = np.lib.stride_tricks.sliding_window_view(ok_nf_pad[: span + 27], 28)
        w_met = np.lib.stride_tricks.sliding_window_view(ok_met_pad[: span + 27], 28)
        w_inf = np.lib.stride_tricks.sliding_window_view(ok_inf_pad[: span + 27], 28)
        w_loss = np.lib.stride_tricks.sliding_window_view(ok_loss_pad[: span + 27], 28)

        avail_counts = w_ok.sum(axis=1).astype(float)
        usable = avail_counts >= 14.0

        nf_base = np.full(span, np.nan, dtype=float)
        nf_spread = np.full(span, np.nan, dtype=float)
        met_base = np.full(span, np.nan, dtype=float)
        inf_base = np.full(span, np.nan, dtype=float)
        loss_base = np.full(span, np.nan, dtype=float)

        if np.any(usable):
            u_nf = w_nf[usable]
            u_met = w_met[usable]
            med_nf = np.nanmedian(u_nf, axis=1)
            mad_nf = np.nanmedian(np.abs(u_nf - med_nf[:, None]), axis=1)
            nf_base[usable] = med_nf
            nf_spread[usable] = np.maximum(1.4826 * mad_nf, 0.01 * med_nf)
            met_base[usable] = np.nanmedian(u_met, axis=1)

            u_inf = w_inf[usable]
            u_loss = w_loss[usable]
            has_inf = np.sum(np.isfinite(u_inf), axis=1) >= 1
            inf_vals = np.full(u_inf.shape[0], np.nan, dtype=float)
            loss_vals = np.full(u_loss.shape[0], np.nan, dtype=float)
            if np.any(has_inf):
                inf_vals[has_inf] = np.nanmedian(u_inf[has_inf], axis=1)
                loss_vals[has_inf] = np.nanmedian(u_loss[has_inf], axis=1)
            inf_base[usable] = inf_vals
            loss_base[usable] = loss_vals

        # Daily night_flow_ratio series for 3d mean, 7d slope, and 14d CUSUM
        day_nf_ratio = np.where(usable & (nf_base > 0.0), day_nf / nf_base, np.nan)

        day_mean_3d = np.full(span, np.nan, dtype=float)
        day_slope_7d = np.full(span, np.nan, dtype=float)
        day_cusum_14d = np.full(span, np.nan, dtype=float)

        for t in range(span):
            if not usable[t] or not np.isfinite(day_nf_ratio[t]):
                continue

            # 3-day mean over calendar days [t-2, t]
            s3 = max(0, t - 2)
            win3 = day_nf_ratio[s3 : t + 1]
            v3 = win3[np.isfinite(win3)]
            if v3.size > 0:
                day_mean_3d[t] = float(np.mean(v3))

            # 7-day OLS slope over calendar days [t-6, t], in % of baseline per day
            s7 = max(0, t - 6)
            win7 = day_nf_ratio[s7 : t + 1]
            mask7 = np.isfinite(win7)
            if int(mask7.sum()) >= 2:
                xs = np.arange(s7, t + 1, dtype=float)[mask7]
                ys = (win7[mask7] - 1.0) * 100.0
                xm = xs.mean()
                ym = ys.mean()
                denom = float(np.sum((xs - xm) ** 2))
                if denom > 0.0:
                    day_slope_7d[t] = float(np.sum((xs - xm) * (ys - ym)) / denom)

            # 14-day CUSUM over calendar days [t-13, t]
            s14 = max(0, t - 13)
            win14 = day_nf_ratio[s14 : t + 1]
            s_val = 0.0
            for r_val in win14:
                if np.isfinite(r_val):
                    s_val = max(0.0, s_val + (float(r_val) - 1.0) - 0.02)
            day_cusum_14d[t] = s_val

        # Write row-level outputs (using row's own metric values against day t's baseline)
        for row_i, rd in zip(idx, rel_days):
            out[row_i, 12] = avail_counts[rd]
            if not usable[rd]:
                continue

            b_nf = nf_base[rd]
            b_sp = nf_spread[rd]
            b_met = met_base[rd]
            b_inf = inf_base[rd]
            b_loss = loss_base[rd]

            nf_val = night_flow[row_i]
            met_val = metered[row_i]
            inf_val = inflow[row_i]

            if np.isfinite(nf_val) and b_nf > 0.0:
                nf_rat = nf_val / b_nf
                out[row_i, 0] = nf_rat
                out[row_i, 1] = (nf_val - b_nf) / b_sp if b_sp > 0.0 else np.nan
            if np.isfinite(met_val) and b_met > 0.0:
                met_rat = met_val / b_met
                out[row_i, 2] = met_rat
            else:
                met_rat = np.nan

            if np.isfinite(inf_val) and np.isfinite(b_inf) and b_inf > 0.0:
                inf_rat = inf_val / b_inf
                out[row_i, 3] = inf_rat
                if np.isfinite(met_rat):
                    out[row_i, 7] = met_rat - inf_rat
                if np.isfinite(met_val) and np.isfinite(b_loss):
                    out[row_i, 5] = ((inf_val - met_val) - b_loss) / b_inf

            # Multi-day features if row has valid night flow (for duplicate-day safety, use row's ratio)
            if np.isfinite(nf_val) and b_nf > 0.0:
                out[row_i, 9] = day_mean_3d[rd]
                out[row_i, 10] = day_slope_7d[rd]
                out[row_i, 11] = day_cusum_14d[rd]

    return pd.DataFrame(out, index=df.index, columns=FEATURE_COLUMNS)
