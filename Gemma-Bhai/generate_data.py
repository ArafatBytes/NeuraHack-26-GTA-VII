"""Synthetic data generator and verification suite for Probaho DMA water-loss detection.

Creates:
  1. live_history.csv (in backend/app/data/, loaded by the live platform)
  2. training_raw.csv
  3. shifted_test_raw.csv
  4. training_features.csv
  5. shifted_test_features.csv

Files 2-5 are for offline training and testing only. All generated values are synthetic.
Install backend/requirements.txt first. Run `python generate_data.py --help` for options.
"""

from __future__ import annotations

import argparse
import sys
import time
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
sys.path.insert(0, str(BACKEND_DIR))

from app.features import FEATURE_COLUMNS, compute_features  # noqa: E402

LIVE_TARGETS: list[tuple[str, float, float, float, str]] = [
    ("DMA-GUL-014", 700.0, 18.2, 735.0, "2025-11-28"),
    ("DMA-DHN-003", 380.2, 12.4, 390.0, "2025-11-28"),
    ("DMA-MDP-007", 510.0, 15.0, 520.0, "2025-11-28"),
    ("DMA-JTR-002", 445.0, 14.1, 460.0, "2025-12-01"),
    ("DMA-UTT-011", 398.0, 11.2, 405.0, "2025-12-01"),
    ("DMA-BRD-005", 378.0, 8.5, 400.0, "2025-12-01"),
    ("DMA-MOT-012", 238.0, 7.1, 250.0, "2025-12-01"),
    ("DMA-MDP-019", 590.0, 16.2, 600.0, "2025-12-01"),
]

LIVE_COLUMNS: list[str] = [
    "dma_id",
    "ts",
    "metered_consumption_kl",
    "night_flow_kl_h",
    "inflow_kl",
    "data_quality_flags",
    "ground_truth_tag",
    "source",
    "is_generated",
    "obs_kind",
]

SYNTH_RAW_COLUMNS: list[str] = LIVE_COLUMNS + [
    "pattern_label",
    "event_id",
    "true_leak_kl_day",
    "true_demand_delta_kl_day",
    "label_ambiguous",
    "split",
]

FEATURE_META_COLUMNS: list[str] = [
    "dma_id",
    "ts",
    "pattern_label",
    "label_ambiguous",
    "split",
]

PATTERN_LABELS: list[str] = [
    "normal",
    "physical_loss_suspected",
    "billing_artifact",
    "demand_surge",
    "demand_plus_loss",
]


def _make_ts_strings(start_day: date, n_days: int) -> list[str]:
    return [
        f"{(start_day + timedelta(days=i)).isoformat()}T00:00:00Z"
        for i in range(n_days)
    ]


def generate_live_history(seed: int) -> pd.DataFrame:
    """Generate 60 days of clean baseline history prior to first_real_day for the 8 DMAs."""
    rng = np.random.default_rng(seed + 101)
    rows: list[dict[str, object]] = []
    n_days = 60

    for dma_id, target_met, target_nf, target_inf, first_real_str in LIVE_TARGETS:
        first_real = date.fromisoformat(first_real_str)
        start_day = first_real - timedelta(days=n_days)
        target_loss = target_inf - target_met
        ts_list = _make_ts_strings(start_day, n_days)

        # Weekly pattern <= 2%, day-to-day noise ~1.2%
        phase = rng.uniform(0.0, 2.0 * np.pi)
        dow = np.array([(start_day + timedelta(days=i)).weekday() for i in range(n_days)], dtype=float)
        weekly = 0.012 * np.sin(2.0 * np.pi * dow / 7.0 + phase)
        weekly_nf = 0.008 * np.sin(2.0 * np.pi * dow / 7.0 + phase)

        while True:
            met_raw = target_met * (1.0 + weekly + rng.normal(0.0, 0.012, n_days))
            loss_raw = target_loss * (1.0 + rng.normal(0.0, 0.035, n_days))
            loss_raw = np.maximum(loss_raw, max(1.0, 0.3 * target_loss))
            inf_raw = met_raw + loss_raw
            nf_raw = target_nf * (1.0 + weekly_nf + rng.normal(0.0, 0.011, n_days))

            met = np.round(met_raw, 2)
            inf = np.round(inf_raw, 2)
            nf = np.round(nf_raw, 2)

            if np.any(nf >= inf / 24.0):
                continue

            # Verify medians of [-28d..-1d] (indices 32..59) and [-35d..-8d] (indices 25..52)
            ok = True
            for arr, tgt in ((met, target_met), (nf, target_nf), (inf, target_inf)):
                m1 = float(np.median(arr[32:60]))
                m2 = float(np.median(arr[25:53]))
                if abs(m1 - tgt) / tgt > 0.008 or abs(m2 - tgt) / tgt > 0.008:
                    ok = False
                    break
            if ok:
                break

        for i in range(n_days):
            rows.append(
                {
                    "dma_id": dma_id,
                    "ts": ts_list[i],
                    "metered_consumption_kl": float(met[i]),
                    "night_flow_kl_h": float(nf[i]),
                    "inflow_kl": float(inf[i]),
                    "data_quality_flags": "ok",
                    "ground_truth_tag": "",
                    "source": "generated_v1",
                    "is_generated": "true",
                    "obs_kind": "daily",
                }
            )

    return pd.DataFrame(rows, columns=LIVE_COLUMNS)


def _sample_safe_k(
    rng: np.random.Generator,
    nf_base_arr: np.ndarray,
    inf_base_arr: np.ndarray,
    leak_arr: np.ndarray,
    demand_arr: np.ndarray,
) -> float:
    """Sample k in [1.0, 2.5] such that night_flow stays strictly below inflow/24 without clipping."""
    active = leak_arr > 0.0
    if not np.any(active):
        return float(rng.uniform(1.0, 2.5))
    # Leave ~3% margin for Gaussian/estimated noise
    headroom = 0.96 * (inf_base_arr[active] + leak_arr[active] + demand_arr[active]) / 24.0 - nf_base_arr[active]
    max_k_per_day = headroom * 24.0 / np.maximum(leak_arr[active], 1e-6)
    max_k = float(np.min(max_k_per_day))
    upper = min(2.5, max_k)
    if upper <= 1.0:
        return max(0.5, upper * 0.95)
    for _ in range(25):
        k = float(rng.uniform(1.0, upper))
        if k <= upper:
            return k
    return float(0.5 * (1.0 + upper))


def generate_synthetic_dataset(
    n_dmas: int,
    prefix: str,
    source_name: str,
    shifted: bool,
    seed: int,
) -> pd.DataFrame:
    """Generate a large labelled synthetic dataset (training_raw or shifted_test_raw)."""
    rng = np.random.default_rng(seed)
    n_days = 120
    base_start = date(2025, 1, 1)

    if shifted:
        splits = ["shifted_test"] * n_dmas
        noise_lo, noise_hi = 0.03, 0.07
        loss_lo, loss_hi = 0.08, 0.20
        weekly_lo, weekly_hi = 0.05, 0.12
        leak_lo, leak_hi = 0.03, 0.12
        stale_rate, est_rate, miss_rate, blank_inf_rate = 0.04, 0.015, 0.02, 0.02
    else:
        n_train = int(round(0.70 * n_dmas))
        n_val = int(round(0.15 * n_dmas))
        n_test = n_dmas - n_train - n_val
        split_pool = np.array(["train"] * n_train + ["val"] * n_val + ["test"] * n_test)
        rng.shuffle(split_pool)
        splits = split_pool.tolist()
        noise_lo, noise_hi = 0.005, 0.04
        loss_lo, loss_hi = 0.015, 0.12
        weekly_lo, weekly_hi = 0.00, 0.08
        leak_lo, leak_hi = 0.03, 0.35
        stale_rate, est_rate, miss_rate, blank_inf_rate = 0.02, 0.01, 0.01, 0.01

    # Archetypes across DMAs:
    # 0: 20% no events (with hard negatives)
    # 1: 30% leak (40-46d) + 2 overlapping surges + 1 billing (4 events)
    # 2: 26% leak (36-42d) + 1 standalone surge + 2 billing (4 events)
    # 3: 10% 2 surges + 2 billing (4 events)
    # 4: 14% 1 surge + 3 billing (4 events)
    arch_choices = rng.choice(5, size=n_dmas, p=[0.20, 0.30, 0.26, 0.10, 0.14])

    all_blocks: list[pd.DataFrame] = []
    event_counter = 0

    for d_idx in range(n_dmas):
        dma_id = f"{prefix}-{d_idx + 1:05d}"
        split_name = splits[d_idx]
        start_offset = int(rng.integers(0, 240))
        start_day = base_start + timedelta(days=start_offset)
        ts_list = _make_ts_strings(start_day, n_days)

        # Baseline DMA properties
        met_base = float(np.exp(rng.uniform(np.log(100.0), np.log(2000.0))))
        loss_frac_base = float(rng.uniform(loss_lo, loss_hi))
        inf_base = met_base / (1.0 - loss_frac_base)
        loss_base = inf_base - met_base
        nf_share_base = float(rng.uniform(0.45, 0.80))
        nf_base = nf_share_base * (inf_base / 24.0)

        noise_cv = float(rng.uniform(noise_lo, noise_hi))
        weekly_amp = float(rng.uniform(weekly_lo, weekly_hi))
        is_commercial = bool(rng.random() < 0.30)
        trend_total = float(rng.uniform(-0.05, 0.05))

        t_arr = np.arange(n_days, dtype=float)
        dow = np.array([(start_day + timedelta(days=i)).weekday() for i in range(n_days)], dtype=int)
        # Residential peaks slightly Thu/Fri/Sat; commercial dips Fri/Sat
        if is_commercial:
            dow_weights = np.array([0.5, 0.5, 0.5, 0.4, 0.3, -1.0, -1.2])
        else:
            dow_weights = np.array([-0.4, -0.3, -0.2, 0.0, 0.4, 0.7, 0.5])
        weekly_factor = weekly_amp * dow_weights[dow]
        trend_factor = trend_total * (t_arr / (n_days - 1) - 0.5)

        met_clean = met_base * (1.0 + weekly_factor + trend_factor)
        loss_clean = np.full(n_days, loss_base, dtype=float)
        inf_clean = met_clean + loss_clean
        nf_clean = nf_base * (1.0 + 0.5 * weekly_factor + 0.7 * trend_factor)

        # Hard negatives (labelled normal) placed on non-event days
        hard_neg_nf = np.zeros(n_days, dtype=float)
        hard_neg_dem = np.zeros(n_days, dtype=float)

        # Track per-day events
        leak_delta = np.zeros(n_days, dtype=float)
        leak_nf_delta = np.zeros(n_days, dtype=float)
        post_repair_nf = np.zeros(n_days, dtype=float)
        demand_delta = np.zeros(n_days, dtype=float)
        billing_mult = np.zeros(n_days, dtype=float)  # extra fraction on metered
        leak_active = np.zeros(n_days, dtype=bool)
        surge_active = np.zeros(n_days, dtype=bool)
        billing_active = np.zeros(n_days, dtype=bool)
        early_ramp_mask = np.zeros(n_days, dtype=bool)
        event_ids = np.array([""] * n_days, dtype=object)

        arch = int(arch_choices[d_idx])

        if arch == 0:
            # Add occasional hard negatives: 1-day NF spike or 1-2 day holiday dip
            if rng.random() < 0.45:
                s_day = int(rng.integers(42, 118))
                spike_frac = float(rng.uniform(0.08, 0.22))
                max_safe = max(0.02, 0.90 * (inf_clean[s_day] / 24.0) / nf_clean[s_day] - 1.0)
                hard_neg_nf[s_day] = nf_clean[s_day] * min(spike_frac, max_safe)
            if rng.random() < 0.45:
                h_day = int(rng.integers(42, 116))
                h_len = int(rng.integers(1, 3))
                dip = float(rng.uniform(0.10, 0.22))
                for dd in range(h_day, min(n_days, h_day + h_len)):
                    # Cap dip so night_flow stays strictly < inflow / 24
                    min_inf_needed = nf_clean[dd] * 24.0 * 1.08
                    max_dip = max(0.0, (inf_clean[dd] - min_inf_needed) / met_clean[dd])
                    hard_neg_dem[dd] = -met_clean[dd] * min(dip, max_dip)
        else:
            # Build event schedules strictly in days [42, 119]
            if arch in (1, 2):
                # Leak event: ~45% ongoing until day 119, ~55% repaired before day 119
                event_counter += 1
                leak_eid = f"EVT-{event_counter:06d}"
                is_repaired = bool(rng.random() < 0.55)
                if arch == 1:
                    l_dur = int(rng.integers(40, 47))
                else:
                    l_dur = int(rng.integers(36, 43))

                if is_repaired:
                    l_start = int(rng.integers(48, max(50, n_days - l_dur - 12)))
                    l_end = l_start + l_dur
                else:
                    l_start = n_days - l_dur
                    l_end = n_days

                L_target = float(rng.uniform(leak_lo, leak_hi) * inf_base)
                is_ramp = bool(rng.random() < 0.40)
                ramp_days = int(rng.integers(3, 22)) if is_ramp else 1

                for dd in range(l_start, l_end):
                    if is_ramp and (dd - l_start) < ramp_days:
                        frac = float(dd - l_start + 1) / float(ramp_days)
                    else:
                        frac = 1.0
                    cur_L = L_target * frac
                    leak_delta[dd] = cur_L
                    leak_active[dd] = True
                    event_ids[dd] = leak_eid
                    if is_ramp and cur_L < 0.02 * inf_base:
                        early_ramp_mask[dd] = True

                if is_repaired and l_end < n_days:
                    residual_frac = float(rng.uniform(0.0, 0.04))
                    post_repair_nf[l_end:] = nf_base * residual_frac

                # Demand surges: arch 1 places 2 overlapping surges inside first 22d of leak;
                # arch 2 places 1 standalone surge outside leak (or overlapping if no room)
                if arch == 1:
                    placed_surges: list[tuple[int, int]] = []
                    surge_hi = min(l_end - 2, l_start + 26)
                    valid_surge_starts = list(range(l_start + (2 if is_ramp else 0), max(l_start + 3, surge_hi - 5)))
                    for _ in range(2):
                        if not valid_surge_starts:
                            break
                        for _try in range(20):
                            s_dur = int(rng.integers(7, 11))
                            s_st = int(rng.choice(valid_surge_starts))
                            s_en = min(l_end, s_st + s_dur)
                            if s_en - s_st < 5:
                                continue
                            if any(not (s_en <= ps or s_st >= pe) for ps, pe in placed_surges):
                                continue
                            placed_surges.append((s_st, s_en))
                            event_counter += 1
                            s_eid = f"EVT-{event_counter:06d}"
                            s_amp = float(rng.uniform(0.05, 0.20))
                            for dd in range(s_st, s_en):
                                demand_delta[dd] = s_amp * met_clean[dd]
                                surge_active[dd] = True
                                event_ids[dd] = f"{leak_eid}+{s_eid}"
                            break
                else:
                    # Arch 2: 1 standalone surge outside the leak window
                    free_s = ~leak_active
                    free_s[:42] = False
                    s_dur = int(rng.integers(7, 11))
                    cands_s = [d for d in range(42, n_days - s_dur + 1) if np.all(free_s[d : d + s_dur])]
                    if cands_s:
                        s_st = int(rng.choice(cands_s))
                        event_counter += 1
                        s_eid = f"EVT-{event_counter:06d}"
                        s_amp = float(rng.uniform(0.05, 0.20))
                        for dd in range(s_st, s_st + s_dur):
                            demand_delta[dd] = s_amp * met_clean[dd]
                            surge_active[dd] = True
                            event_ids[dd] = s_eid

                # Compute k AFTER demand_delta is known so night flow never hits inflow/24
                k_val = _sample_safe_k(rng, nf_clean, inf_clean, leak_delta, demand_delta)
                leak_nf_delta = k_val * leak_delta / 24.0

                # Place 1 or 2 non-overlapping billing artifacts
                n_bill = 1 if arch == 1 else 2
                free_mask = ~leak_active & ~surge_active
                free_mask[:42] = False
                for _ in range(n_bill):
                    b_dur = int(rng.choice([1, 2, 3], p=[0.02, 0.13, 0.85]))
                    candidates = [
                        d for d in range(42, n_days - b_dur + 1)
                        if np.all(free_mask[d : d + b_dur])
                    ]
                    if not candidates:
                        break
                    b_st = int(rng.choice(candidates))
                    event_counter += 1
                    b_eid = f"EVT-{event_counter:06d}"
                    # Ensure apparent loss goes strictly negative even for high baseline loss
                    min_jump = max(0.20, loss_frac_base / (1.0 - loss_frac_base) + 0.10)
                    b_jump = float(rng.uniform(min(min_jump, 0.45), 0.50))
                    for dd in range(b_st, b_st + b_dur):
                        billing_mult[dd] = b_jump
                        billing_active[dd] = True
                        free_mask[dd] = False
                        event_ids[dd] = b_eid

            else:
                # Arch 3: 2 surges + 2 billing; Arch 4: 1 surge + 3 billing
                n_surges = 2 if arch == 3 else 1
                n_bill = 2 if arch == 3 else 3
                free_mask = np.ones(n_days, dtype=bool)
                free_mask[:42] = False

                for _ in range(n_surges):
                    s_dur = int(rng.integers(7, 11))
                    candidates = [
                        d for d in range(42, n_days - s_dur + 1)
                        if np.all(free_mask[d : d + s_dur])
                    ]
                    if not candidates:
                        break
                    s_st = int(rng.choice(candidates))
                    event_counter += 1
                    s_eid = f"EVT-{event_counter:06d}"
                    s_amp = float(rng.uniform(0.05, 0.20))
                    for dd in range(s_st, s_st + s_dur):
                        demand_delta[dd] = s_amp * met_clean[dd]
                        surge_active[dd] = True
                        free_mask[dd] = False
                        event_ids[dd] = s_eid

                for _ in range(n_bill):
                    b_dur = int(rng.choice([1, 2, 3], p=[0.02, 0.13, 0.85]))
                    candidates = [
                        d for d in range(42, n_days - b_dur + 1)
                        if np.all(free_mask[d : d + b_dur])
                    ]
                    if not candidates:
                        break
                    b_st = int(rng.choice(candidates))
                    event_counter += 1
                    b_eid = f"EVT-{event_counter:06d}"
                    min_jump = max(0.20, loss_frac_base / (1.0 - loss_frac_base) + 0.10)
                    b_jump = float(rng.uniform(min(min_jump, 0.45), 0.50))
                    for dd in range(b_st, b_st + b_dur):
                        billing_mult[dd] = b_jump
                        billing_active[dd] = True
                        free_mask[dd] = False
                        event_ids[dd] = b_eid

        # Apply daily noise
        eps_met = rng.normal(0.0, noise_cv, n_days)
        eps_loss = rng.normal(0.0, max(0.02, noise_cv), n_days)
        eps_nf = rng.normal(0.0, noise_cv * 0.85, n_days)

        met_val = met_clean * (1.0 + eps_met) + hard_neg_dem + demand_delta
        met_val = np.maximum(met_val, 1.0)
        loss_val = np.maximum(loss_clean * (1.0 + eps_loss), 0.5)
        inf_val = met_val + loss_val + leak_delta

        # Apply billing jump AFTER inflow is set so inflow and night flow do not change
        met_val = met_val * (1.0 + billing_mult)
        # Guarantee apparent loss < 0 on billing_artifact rows even under extreme noise
        for dd in np.flatnonzero(billing_active):
            if met_val[dd] <= inf_val[dd]:
                met_val[dd] = inf_val[dd] * float(rng.uniform(1.06, 1.18))

        nf_val = nf_clean * (1.0 + eps_nf) + hard_neg_nf + leak_nf_delta + post_repair_nf
        nf_val = np.maximum(nf_val, 0.1)

        # Data quality corruptions (missing rows, estimated extra noise, stale repeat, billing_batch flag)
        is_missing = rng.random(n_days) < miss_rate
        is_missing[0] = False  # keep day 0 so stale always has a prior row

        is_est = (~is_missing) & (rng.random(n_days) < est_rate)
        is_stale = (~is_missing) & (~is_est) & (rng.random(n_days) < stale_rate)
        is_stale[0] = False
        is_blank_inf = (~is_missing) & (rng.random(n_days) < blank_inf_rate)

        # Estimated rows get extra measurement noise
        for dd in np.flatnonzero(is_est):
            met_val[dd] = max(1.0, met_val[dd] * (1.0 + rng.normal(0.0, 0.045)))
            if not billing_active[dd]:
                inf_val[dd] = max(met_val[dd] + 0.5, inf_val[dd] * (1.0 + rng.normal(0.0, 0.045)))
            nf_val[dd] = max(0.1, nf_val[dd] * (1.0 + rng.normal(0.0, 0.04)))

        # Guarantee apparent loss < 0 on every non-stale billing_artifact row after noise & rounding
        for dd in np.flatnonzero(billing_active):
            if met_val[dd] <= inf_val[dd] + 0.05:
                met_val[dd] = inf_val[dd] * float(rng.uniform(1.06, 1.18))

        # Enforce night_flow < inflow / 24 strictly after rounding
        met_val = np.round(met_val, 2)
        inf_val = np.round(inf_val, 2)
        nf_val = np.round(nf_val, 2)
        for dd in range(n_days):
            max_nf = np.floor((inf_val[dd] / 24.0 - 0.01) * 100.0) / 100.0
            if nf_val[dd] >= inf_val[dd] / 24.0:
                nf_val[dd] = max(0.01, max_nf)

        # Labels (prior to stale carry-forward)
        labels = np.array(["normal"] * n_days, dtype=object)
        for dd in range(n_days):
            if billing_active[dd]:
                labels[dd] = "billing_artifact"
            elif leak_active[dd] and surge_active[dd]:
                if early_ramp_mask[dd]:
                    labels[dd] = "demand_surge"
                else:
                    labels[dd] = "demand_plus_loss"
            elif leak_active[dd]:
                if early_ramp_mask[dd]:
                    labels[dd] = "normal"
                else:
                    labels[dd] = "physical_loss_suspected"
            elif surge_active[dd]:
                labels[dd] = "demand_surge"

        # Apply stale carry-forward from last present non-missing row
        last_met, last_nf, last_inf = met_val[0], nf_val[0], inf_val[0]
        for dd in range(n_days):
            if is_missing[dd]:
                continue
            if is_stale[dd]:
                met_val[dd] = last_met
                nf_val[dd] = last_nf
                inf_val[dd] = last_inf
            else:
                last_met, last_nf, last_inf = met_val[dd], nf_val[dd], inf_val[dd]

        # Build flags & emit present rows
        keep_idx = np.flatnonzero(~is_missing)
        flags_col: list[str] = []
        ambig_col: list[int] = []
        inf_col: list[object] = []

        for dd in keep_idx:
            tokens: list[str] = []
            if is_stale[dd]:
                tokens.append("stale")
            if is_est[dd]:
                tokens.append("estimated")
            if billing_active[dd]:
                if rng.random() < 0.70:
                    tokens.append("billing_batch")
            elif labels[dd] == "normal" and not is_stale[dd]:
                if rng.random() < 0.005:
                    tokens.append("billing_batch")
            if not tokens:
                tokens.append("ok")
            flags_col.append("|".join(tokens))

            is_amb = 1 if (is_stale[dd] or early_ramp_mask[dd]) else 0
            ambig_col.append(is_amb)
            inf_col.append(np.nan if is_blank_inf[dd] else float(inf_val[dd]))

        block = pd.DataFrame(
            {
                "dma_id": dma_id,
                "ts": [ts_list[dd] for dd in keep_idx],
                "metered_consumption_kl": met_val[keep_idx],
                "night_flow_kl_h": nf_val[keep_idx],
                "inflow_kl": inf_col,
                "data_quality_flags": flags_col,
                "ground_truth_tag": "",
                "source": source_name,
                "is_generated": "true",
                "obs_kind": "daily",
                "pattern_label": labels[keep_idx],
                "event_id": event_ids[keep_idx],
                "true_leak_kl_day": np.round(leak_delta[keep_idx], 2),
                "true_demand_delta_kl_day": np.round(demand_delta[keep_idx], 2),
                "label_ambiguous": ambig_col,
                "split": split_name,
            },
            columns=SYNTH_RAW_COLUMNS,
        )
        all_blocks.append(block)

    return pd.concat(all_blocks, ignore_index=True)


def run_all_checks(
    live_df: pd.DataFrame,
    train_raw: pd.DataFrame,
    shift_raw: pd.DataFrame,
    train_feat: pd.DataFrame,
    shift_feat: pd.DataFrame,
    seed: int,
    n_dmas: int,
) -> list[tuple[str, bool, str]]:
    """Run checks 1..12 and raise RuntimeError if any check fails."""
    results: list[tuple[str, bool, str]] = []

    def record(name: str, cond: bool, detail: str) -> None:
        results.append((name, bool(cond), detail))

    # Check 1: No negative or infinite values in raw metrics
    c1_ok = True
    c1_msgs = []
    for name, d in (("live_history", live_df), ("training_raw", train_raw), ("shifted_test_raw", shift_raw)):
        for col in ("metered_consumption_kl", "night_flow_kl_h", "inflow_kl"):
            vals = pd.to_numeric(d[col], errors="coerce").dropna()
            if np.any(vals < 0) or not np.all(np.isfinite(vals)):
                c1_ok = False
                c1_msgs.append(f"{name}.{col}")
    record("Check 1 (no negative/inf raw metrics)", c1_ok, "clean" if c1_ok else f"bad: {c1_msgs}")

    # Check 2: night_flow_kl_h < inflow_kl / 24 where inflow_kl present, AFTER rounding
    c2_ok = True
    c2_bad = 0
    for name, d in (("live_history", live_df), ("training_raw", train_raw), ("shifted_test_raw", shift_raw)):
        sub = d.dropna(subset=["inflow_kl"])
        viol = sub["night_flow_kl_h"] >= (sub["inflow_kl"] / 24.0)
        if viol.any():
            c2_ok = False
            c2_bad += int(viol.sum())
    record("Check 2 (night_flow < inflow/24 after rounding)", c2_ok, f"violations={c2_bad}")

    # Check 3: Apparent loss < 0 in every non-stale billing_artifact row with inflow_kl
    c3_ok = True
    c3_bad = 0
    for name, d in (("training_raw", train_raw), ("shifted_test_raw", shift_raw)):
        mask = (
            (d["pattern_label"] == "billing_artifact")
            & (~d["data_quality_flags"].str.contains("stale", na=False))
            & d["inflow_kl"].notna()
        )
        sub = d.loc[mask]
        loss = sub["inflow_kl"] - sub["metered_consumption_kl"]
        bad = loss >= 0
        if bad.any():
            c3_ok = False
            c3_bad += int(bad.sum())
    record("Check 3 (billing_artifact non-stale negative loss)", c3_ok, f"violations={c3_bad}")

    # Check 4: File 1 median rules and exact 480 rows
    c4_ok = len(live_df) == 480
    max_rel_err = 0.0
    for dma_id, t_met, t_nf, t_inf, first_real_str in LIVE_TARGETS:
        first_real = pd.Timestamp(f"{first_real_str}T00:00:00Z")
        sub = live_df[live_df["dma_id"] == dma_id].copy()
        sub_ts = pd.to_datetime(sub["ts"], utc=True)
        if (sub_ts >= first_real).any():
            c4_ok = False
        w1 = sub[(sub_ts >= first_real - pd.Timedelta(days=28)) & (sub_ts < first_real)]
        w2 = sub[(sub_ts >= first_real - pd.Timedelta(days=35)) & (sub_ts <= first_real - pd.Timedelta(days=8))]
        if len(w1) != 28 or len(w2) != 28:
            c4_ok = False
        for col, tgt in (("metered_consumption_kl", t_met), ("night_flow_kl_h", t_nf), ("inflow_kl", t_inf)):
            e1 = abs(float(w1[col].median()) - tgt) / tgt
            e2 = abs(float(w2[col].median()) - tgt) / tgt
            max_rel_err = max(max_rel_err, e1, e2)
            if e1 > 0.01 or e2 > 0.01:
                c4_ok = False
    record("Check 4 (live_history 480 rows & <=1% medians)", c4_ok, f"rows={len(live_df)}, max_err={max_rel_err:.4%}")

    # Check 5: No DMA in >1 split, no duplicate (dma_id, ts)
    dma_splits = train_raw.groupby("dma_id")["split"].nunique()
    cross_split = int((dma_splits > 1).sum())
    dup_count = 0
    for d in (live_df, train_raw, shift_raw, train_feat, shift_feat):
        dup_count += int(d.duplicated(subset=["dma_id", "ts"]).sum())
    c5_ok = cross_split == 0 and dup_count == 0
    record("Check 5 (disjoint splits & unique (dma_id, ts))", c5_ok, f"cross_split={cross_split}, dups={dup_count}")

    # Check 6: Label shares (>=3% each, normal 55%-75%)
    shares_train = train_raw["pattern_label"].value_counts(normalize=True).to_dict()
    shares_shift = shift_raw["pattern_label"].value_counts(normalize=True).to_dict()
    c6_ok = True
    for sh in (shares_train, shares_shift):
        for lbl in PATTERN_LABELS:
            if sh.get(lbl, 0.0) < 0.03:
                c6_ok = False
        if not (0.55 <= sh.get("normal", 0.0) <= 0.75):
            c6_ok = False
    record(
        "Check 6 (label shares >=3%, normal 55-75%)",
        c6_ok,
        f"train_normal={shares_train.get('normal', 0):.2%}, min_train={min(shares_train.values()):.2%}",
    )

    # Check 7: No future data leakage, tested at several cutoffs on DMAs that have leaks
    leak_dmas = train_raw.loc[train_raw["true_leak_kl_day"] > 0, "dma_id"].unique()[:60]
    sub_orig = train_raw[train_raw["dma_id"].isin(leak_dmas)]
    feat_orig = compute_features(sub_orig)
    row_no = sub_orig.groupby("dma_id").cumcount()
    c7_ok = len(leak_dmas) > 0
    cutoffs = (55, 70, 85, 100, 112)
    for cutoff in cutoffs:
        past = row_no <= cutoff
        sub_mut = sub_orig.copy()
        for col in ("metered_consumption_kl", "night_flow_kl_h", "inflow_kl"):
            sub_mut.loc[~past, col] = 999.0
        sub_mut.loc[~past, "data_quality_flags"] = "ok"
        for other in (compute_features(sub_mut)[past], compute_features(sub_orig[past])):
            c7_ok = c7_ok and np.allclose(feat_orig[past], other, equal_nan=True)
    record("Check 7 (no future data leakage)", c7_ok, f"{len(leak_dmas)} leak DMAs, {len(cutoffs)} cutoffs, future changed and removed")

    # Check 8: Same seed, same output
    lh_a = generate_live_history(seed)
    lh_b = generate_live_history(seed)
    smoke_n = min(30, n_dmas)
    tr_a = generate_synthetic_dataset(smoke_n, "SYN", "synthetic_train_v1", False, seed + 202)
    tr_b = generate_synthetic_dataset(smoke_n, "SYN", "synthetic_train_v1", False, seed + 202)
    c8_ok = lh_a.equals(lh_b) and tr_a.equals(tr_b)
    record("Check 8 (same seed, same output)", c8_ok, f"live_eq={lh_a.equals(lh_b)}, synth_eq={tr_a.equals(tr_b)}")

    # Check 9: Real-row check in memory only (never written to disk)
    probe_rows = [
        ("DMA-GUL-014", "2025-12-01T00:00:00Z", 706.0, 21.5, 778.0, "ok"),
        ("DMA-DHN-003", "2025-11-30T00:00:00Z", 520.8, 12.5, 391.5, "billing_batch"),
        ("DMA-MDP-007", "2025-11-29T00:00:00Z", 548.0, 15.2, 558.0, "ok"),
        ("DMA-MDP-007", "2025-11-30T00:00:00Z", 552.5, 22.8, 708.0, "ok"),
        ("DMA-JTR-002", "2025-12-02T00:00:00Z", 612.0, 14.1, 462.0, "billing_batch"),
        ("DMA-MDP-007", "2025-12-03T00:00:00Z", 598.0, 24.3, 765.0, "ok"),
        ("DMA-GUL-014", "2025-12-02T00:00:00Z", 707.0, 18.9, 745.0, "ok"),
    ]
    probe_df = pd.DataFrame(
        [
            {
                "dma_id": d,
                "ts": t,
                "metered_consumption_kl": m,
                "night_flow_kl_h": nf,
                "inflow_kl": inf,
                "data_quality_flags": fl,
                "ground_truth_tag": "",
                "source": "probe",
                "is_generated": "false",
                "obs_kind": "daily",
            }
            for d, t, m, nf, inf, fl in probe_rows
        ],
        columns=LIVE_COLUMNS,
    )
    combined = pd.concat([live_df, probe_df], ignore_index=True)
    probe_feats = compute_features(combined).iloc[-len(probe_rows) :].reset_index(drop=True)

    c9_checks = [
        1.16 <= float(probe_feats.loc[0, "night_flow_ratio"]) <= 1.20,
        float(probe_feats.loc[1, "loss_is_negative"]) == 1.0 and float(probe_feats.loc[1, "metered_ratio"]) > 1.30,
        float(probe_feats.loc[2, "metered_ratio"]) > 1.05 and float(probe_feats.loc[2, "night_flow_ratio"]) < 1.04,
        float(probe_feats.loc[3, "night_flow_ratio"]) > 1.45,
        float(probe_feats.loc[4, "loss_is_negative"]) == 1.0 and float(probe_feats.loc[4, "night_flow_ratio"]) < 1.04,
        float(probe_feats.loc[5, "metered_ratio"]) > 1.12 and float(probe_feats.loc[5, "night_flow_ratio"]) > 1.50,
        float(probe_feats.loc[6, "night_flow_ratio"]) < 1.06,
    ]
    c9_ok = all(c9_checks)
    record("Check 9 (real-row in-memory verification)", c9_ok, f"passed={sum(c9_checks)}/7")

    # Check 10: Scenario C rows have flags but no values. They keep the last known values
    # and must not disturb the real row of the same day.
    blank = probe_df.iloc[[0]].assign(
        ts="2025-12-01T18:00:00Z",
        metered_consumption_kl=np.nan,
        night_flow_kl_h=np.nan,
        inflow_kl=np.nan,
        data_quality_flags="stale|estimated",
    )
    gul = pd.concat([live_df[live_df["dma_id"] == "DMA-GUL-014"], probe_df.iloc[[0]]], ignore_index=True)
    before = compute_features(gul).iloc[-1]
    after = compute_features(pd.concat([gul, blank], ignore_index=True)).iloc[-2:]
    metric_cols = [c for c in FEATURE_COLUMNS if c not in ("is_stale", "is_estimated")]
    c10_ok = (
        np.allclose(before, after.iloc[0], equal_nan=True)
        and np.allclose(before[metric_cols], after.iloc[1][metric_cols], equal_nan=True)
        and after.iloc[1]["is_stale"] == 1.0
    )
    record("Check 10 (flag-only rows keep last known values)", c10_ok, "Scenario C, DMA-GUL-014")

    # Check 11: After a repair is closed (Scenario E), CUSUM restarts
    gul = pd.concat([gul, probe_df.iloc[[6]]], ignore_index=True)
    cusum_open = float(compute_features(gul)["night_flow_cusum_14d"].iloc[-1])
    closed = {"DMA-GUL-014": ["2025-12-01T20:15:00Z"]}
    cusum_closed = float(compute_features(gul, repairs=closed)["night_flow_cusum_14d"].iloc[-1])
    c11_ok = cusum_open > 0.10 and cusum_closed < 0.05
    record("Check 11 (CUSUM restarts after repair)", c11_ok, f"before={cusum_open:.3f}, after={cusum_closed:.3f}")

    # Check 12: A leak must not become its own baseline. Compare leaks of 22+ days with
    # the same DMAs' second week.
    leak_day = pd.to_datetime(train_raw["ts"], utc=True).where(train_raw["true_leak_kl_day"] > 0)
    age = (leak_day - leak_day.groupby(train_raw["dma_id"]).transform("min")).dt.days
    excess = train_feat["night_flow_ratio"].where(train_raw["label_ambiguous"] == 0) - 1.0
    old_leak, young_leak = float(excess[age >= 22].median()), float(excess[age.between(7, 13)].median())
    c12_ok = old_leak > 0.8 * young_leak
    record("Check 12 (old leaks stay visible)", c12_ok, f"median uplift days 7-13={young_leak:.1%}, day 22+={old_leak:.1%}")

    if not all(ok for _, ok, _ in results):
        for name, ok, detail in results:
            status = "PASS" if ok else "FAIL"
            print(f"[{status}] {name}: {detail}", file=sys.stderr)
        raise RuntimeError("One or more verification checks failed.")

    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate synthetic Probaho DMA datasets and features.")
    parser.add_argument("--seed", type=int, default=42, help="Random seed (default: 42)")
    parser.add_argument("--n-dmas", type=int, default=2000, help="Number of training DMAs (default: 2000)")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=None,
        help="Write all files here (default: live_history.csv to backend/app/data/, the rest to the script directory)",
    )
    args = parser.parse_args()

    t0 = time.perf_counter()
    out_dir: Path = args.out_dir or Path(__file__).resolve().parent
    live_dir: Path = args.out_dir or BACKEND_DIR / "app" / "data"
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Generate raw datasets
    live_df = generate_live_history(args.seed)
    train_raw = generate_synthetic_dataset(
        n_dmas=args.n_dmas,
        prefix="SYN",
        source_name="synthetic_train_v1",
        shifted=False,
        seed=args.seed + 202,
    )
    shift_raw = generate_synthetic_dataset(
        n_dmas=300,
        prefix="SHF",
        source_name="synthetic_shifted_v1",
        shifted=True,
        seed=args.seed + 303,
    )

    # 2. Compute features (using raw columns only; pure function)
    raw_input_cols = [
        "dma_id",
        "ts",
        "metered_consumption_kl",
        "night_flow_kl_h",
        "inflow_kl",
        "data_quality_flags",
    ]
    train_feats_only = compute_features(train_raw[raw_input_cols])
    shift_feats_only = compute_features(shift_raw[raw_input_cols])

    train_feat = pd.concat([train_raw[FEATURE_META_COLUMNS], train_feats_only], axis=1)
    shift_feat = pd.concat([shift_raw[FEATURE_META_COLUMNS], shift_feats_only], axis=1)

    # 3. Write all 5 files
    p_live = live_dir / "live_history.csv"
    p_train_raw = out_dir / "training_raw.csv"
    p_shift_raw = out_dir / "shifted_test_raw.csv"
    p_train_feat = out_dir / "training_features.csv"
    p_shift_feat = out_dir / "shifted_test_features.csv"

    live_df.to_csv(p_live, index=False, lineterminator="\n")
    train_raw.to_csv(p_train_raw, index=False, lineterminator="\n")
    shift_raw.to_csv(p_shift_raw, index=False, lineterminator="\n")
    train_feat.to_csv(p_train_feat, index=False, lineterminator="\n")
    shift_feat.to_csv(p_shift_feat, index=False, lineterminator="\n")

    # Reload raw CSVs to verify rounded on-disk values too
    live_reloaded = pd.read_csv(p_live, keep_default_na=False)
    live_reloaded["ground_truth_tag"] = live_reloaded["ground_truth_tag"].astype(str)
    train_reloaded = pd.read_csv(p_train_raw)
    shift_reloaded = pd.read_csv(p_shift_raw)

    # 4. Run all 9 checks
    check_results = run_all_checks(
        live_df=live_reloaded,
        train_raw=train_reloaded,
        shift_raw=shift_reloaded,
        train_feat=train_feat,
        shift_feat=shift_feat,
        seed=args.seed,
        n_dmas=args.n_dmas,
    )

    elapsed = time.perf_counter() - t0

    # 5. Summary report (row counts, label shares per split, feature medians per label, check statuses)
    print(f"=== Probaho Synthetic Data Generation Complete ({elapsed:.2f}s) ===")
    print("\n--- Row Count Per File ---")
    for fname, df_cur in (
        ("live_history.csv", live_reloaded),
        ("training_raw.csv", train_reloaded),
        ("shifted_test_raw.csv", shift_reloaded),
        ("training_features.csv", train_feat),
        ("shifted_test_features.csv", shift_feat),
    ):
        print(f"  {fname:28s}: {len(df_cur):>8,d} rows")

    print("\n--- Label Shares Per Split ---")
    combined_meta = pd.concat(
        [
            train_reloaded[["split", "pattern_label"]],
            shift_reloaded[["split", "pattern_label"]],
        ],
        ignore_index=True,
    )
    share_tbl = pd.crosstab(combined_meta["split"], combined_meta["pattern_label"], normalize="index")
    share_tbl = share_tbl.reindex(columns=PATTERN_LABELS, fill_value=0.0)
    print((share_tbl * 100.0).round(2).to_string())

    print("\n--- Median of Each Feature Per Label (training_features.csv) ---")
    med_tbl = train_feat.groupby("pattern_label")[FEATURE_COLUMNS].median().reindex(PATTERN_LABELS)
    print(med_tbl.round(4).T.to_string())

    print("\n--- Verification Checks ---")
    for name, ok, detail in check_results:
        print(f"  [{'PASS' if ok else 'FAIL'}] {name} ({detail})")


if __name__ == "__main__":
    main()
