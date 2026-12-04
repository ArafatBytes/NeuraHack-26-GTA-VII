"""Per-DMA facts computed from ingested data: what the landing page and the hero scene show.

Nothing here is a model output or a judgement. Every value is a row from the Data_Pack or a direct
computation on rows (night flow against the DMA's own baseline uses features.py, the same code
the intelligence roles will use), measured at the platform clock.
"""

from __future__ import annotations

import math
from datetime import datetime

import pandas as pd

from .features import compute_features

REPORT_WINDOW_H = 6


def _t(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00"))


def _metres(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6_371_000 * 2 * math.asin(math.sqrt(a))


def build(store) -> dict:
    clock = store.clock()["now"]
    now = _t(clock) if clock else None
    master = sorted(store.rows("dma_master"), key=lambda d: d["dma_id"])
    metrics = [m for m in store.rows("dma_metrics") if m.get("night_flow_kl_h") is not None]
    reports = store.rows("citizen_reports")
    wos = store.rows("work_orders")
    events = store.rows("pressure_events")
    sites = store.rows("critical_sites")
    crews = store.rows("crews")

    feats = pd.DataFrame()
    if metrics:
        df = pd.DataFrame(metrics)
        feats = pd.concat([df[["dma_id", "ts", "night_flow_kl_h", "inflow_kl", "metered_consumption_kl", "data_quality_flags"]],
                           compute_features(df)], axis=1)

    out = []
    for d in master:
        did = d["dma_id"]
        row: dict = {k: d.get(k) for k in ("dma_id", "name", "centroid_lat", "centroid_lon", "population_est", "pipe_km_est")}

        mine = feats[feats["dma_id"] == did].sort_values("ts") if len(feats) else feats
        if len(mine):
            last = mine.iloc[-1]
            ratio = last["night_flow_ratio"]
            row["latest"] = {
                "ts": last["ts"],
                "night_flow_kl_h": float(last["night_flow_kl_h"]),
                "baseline_night_flow_kl_h": None if pd.isna(ratio) else round(float(last["night_flow_kl_h"] / ratio), 2),
                "night_flow_uplift_pct": None if pd.isna(ratio) else round(float((ratio - 1) * 100), 1),
                "flags": list(last["data_quality_flags"]),
            }
            ok = mine[mine["data_quality_flags"].apply(lambda f: list(f) == ["ok"]) & mine["inflow_kl"].notna()].tail(3)
            losses = (ok["inflow_kl"] - ok["metered_consumption_kl"]).round(1).tolist()
            row["apparent_loss_recent"] = {"from": ok["ts"].iloc[0] if len(ok) else None, "to": ok["ts"].iloc[-1] if len(ok) else None,
                                           "min_kl_day": min(losses) if losses else None, "max_kl_day": max(losses) if losses else None}
            flagged = mine[mine["data_quality_flags"].apply(lambda f: list(f) != ["ok"])]
            row["flagged_rows"] = [{"ts": r["ts"], "flags": list(r["data_quality_flags"])} for _, r in flagged.tail(5).iterrows()]
        else:
            row["latest"], row["apparent_loss_recent"], row["flagged_rows"] = None, None, []

        # reports tied to the DMA by their hint; landmark matching and dedup by similarity come with the NLP role
        mine_r = [r for r in reports if r.get("dma_id_hint") == did]
        recent = [r for r in mine_r if now and 0 <= (now - _t(r["ts"])).total_seconds() <= REPORT_WINDOW_H * 3600]
        row["reports"] = {
            "window_h": REPORT_WINDOW_H,
            "in_window": len(recent),
            "explicit_duplicates_in_window": sum(1 for r in recent if r.get("duplicate_of")),
            "total": len(mine_r),
            "items": [{k: r.get(k) for k in ("report_id", "ts", "channel", "text", "language", "duplicate_of")} for r in sorted(mine_r, key=lambda r: r["ts"])],
        }

        row["open_work_orders"] = [
            {"wo_id": w["wo_id"], "type": w["type"], "status": w["status"], "opened_at": w["opened_at"], "sla_hours_remaining": w.get("sla_hours_remaining"),
             "age_days": None if not now else math.floor((now - _t(w["opened_at"])).total_seconds() / 86400)}
            for w in sorted(wos, key=lambda w: w["opened_at"]) if w["dma_id"] == did and w["status"] != "closed"
        ]

        ev = sorted((e for e in events if e["dma_id"] == did), key=lambda e: e["ts_start"])
        row["pressure"] = None if not ev else {k: ev[-1].get(k) for k in ("event_id", "ts_start", "ts_end", "severity", "pressure_kpa", "sensor_id", "feed_status")}

        near = sorted(({"site_id": s["site_id"], "name": s["name"], "site_type": s["site_type"],
                        "distance_m": round(_metres(d["centroid_lat"], d["centroid_lon"], s["lat"], s["lon"]))}
                       for s in sites if s["dma_id"] == did), key=lambda s: s["distance_m"])
        row["critical_sites"] = near
        out.append(row)

    return {
        "clock": store.clock(),
        "dmas": out,
        "crews_available": [{k: c.get(k) for k in ("crew_id", "crew_name", "crew_type", "max_jobs_per_shift")} for c in crews if c["status"] == "available"],
        "pressure_events": sorted(({k: e.get(k) for k in ("event_id", "dma_id", "ts_start", "ts_end", "severity", "pressure_kpa", "feed_status")} for e in events), key=lambda e: e["pressure_kpa"]),
        "work_orders": sorted(({k: w.get(k) for k in ("wo_id", "dma_id", "type", "status", "opened_at", "sla_hours_remaining")} for w in wos), key=lambda w: (w["sla_hours_remaining"] is None, w["sla_hours_remaining"])),
    }
