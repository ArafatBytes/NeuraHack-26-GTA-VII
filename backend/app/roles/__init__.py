"""Intelligence roles and the guard that runs them.

Each role runs on its own snapshot of the data inside a guard: an exception or a disabled role
gives status "down" for that role only, and the others still report. The fusion layer (Phase 3)
reads whatever came back and surfaces the gap.
"""

from __future__ import annotations

import importlib
import time
import traceback
from datetime import datetime

import pandas as pd

from ..features import compute_features
from ..logs import log_event
from .base import Ctx

ROLE_MODULES = ["temporal", "hydraulic", "reports", "impact"]


def build_ctx(store) -> Ctx:
    """Snapshot the store into a Ctx. Features are computed once and shared by every role."""
    with store.lock:
        clock = store.clock()["now"]
        rows = {e: [dict(r) for r in store.rows(e)] for e in ("dma_master", "dma_metrics", "citizen_reports", "work_orders",
                                                             "pressure_events", "critical_sites", "crews", "landmark_gazetteer")}
        sensors = [dict(s) for s in getattr(store, "sensors", {}).values()]
        version = store.version
    metrics = sorted(rows["dma_metrics"], key=lambda m: (m["dma_id"], m["ts"], m["obs_kind"]))
    # a leak repaired and closed restarts the trend features the next day (Scenario E)
    repairs: dict[str, list[str]] = {}
    for w in rows["work_orders"]:
        if w.get("status") == "closed" and w.get("closed_at") and w.get("type") == "suspected_leak":
            repairs.setdefault(w["dma_id"], []).append(w["closed_at"])
    if metrics:
        df = pd.DataFrame(metrics)
        features = pd.concat([df, compute_features(df, repairs=repairs)], axis=1)
    else:
        features = pd.DataFrame()
    if not sensors:  # until a feed-status file arrives (Scenario C), the pressure events carry the feed state
        latest: dict[str, dict] = {}
        for e in sorted(rows["pressure_events"], key=lambda e: e["ts_start"]):
            if e.get("sensor_id"):
                latest[e["sensor_id"]] = {"sensor_id": e["sensor_id"], "dma_id": e["dma_id"], "feed_status": e.get("feed_status") or "live",
                                          "last_live_at": None, "source": "pressure_events"}
        sensors = list(latest.values())
    return Ctx(
        clock=clock,
        now=datetime.fromisoformat(clock.replace("Z", "+00:00")) if clock else None,
        dmas=sorted(rows["dma_master"], key=lambda d: d["dma_id"]),
        metrics=metrics,
        reports=sorted(rows["citizen_reports"], key=lambda r: r["ts"]),
        work_orders=rows["work_orders"],
        pressure_events=rows["pressure_events"],
        critical_sites=rows["critical_sites"],
        crews=rows["crews"],
        gazetteer=rows["landmark_gazetteer"],
        sensors=sensors,
        features=features,
        state_version=version,
    )


def run_all(ctx: Ctx, disabled: set[str] | frozenset[str] = frozenset()) -> dict:
    """Run every role under a guard. Returns {name: result}; a failed role has status "down"."""
    out = {}
    for name in ROLE_MODULES:
        t0 = time.perf_counter()
        try:
            mod = importlib.import_module(f".{name}", __name__)
        except Exception as e:  # noqa: BLE001 — a role that cannot even load is down, the rest still run
            out[name] = {"role": name, "title": name, "version": "?", "techniques": [], "status": "down", "error": f"cannot load: {type(e).__name__}: {e}"[:300],
                         "latency_ms": 0.0, "dmas": {}, "extra": {}}
            log_event("role.failed", level="error", role=name, error=str(e)[:300])
            continue
        meta = {"role": name, "title": getattr(mod, "TITLE", name), "version": getattr(mod, "VERSION", "0"), "techniques": getattr(mod, "TECHNIQUES", [])}
        if name in disabled:
            out[name] = {**meta, "status": "down", "error": "disabled by operator (chaos control)", "latency_ms": 0.0, "dmas": {}, "extra": {}}
            continue
        try:
            res = mod.run(ctx)
            dmas = res.get("dmas", {})
            missing = [d["dma_id"] for d in ctx.dmas if d["dma_id"] not in dmas]
            status = "degraded" if missing or any(e["status"] != "ok" for e in dmas.values()) else "ok"
            out[name] = {**meta, "status": status, "error": f"no output for {', '.join(missing)}" if missing else None,
                         "latency_ms": round((time.perf_counter() - t0) * 1000, 1), "dmas": dmas, "extra": res.get("extra", {})}
        except Exception as e:  # noqa: BLE001 — the guard exists to contain any failure
            out[name] = {**meta, "status": "down", "error": f"{type(e).__name__}: {e}"[:300], "latency_ms": round((time.perf_counter() - t0) * 1000, 1), "dmas": {}, "extra": {}}
            log_event("role.failed", level="error", role=name, error=str(e)[:300], trace=traceback.format_exc()[-800:])
        log_event("role.run", role=name, status=out[name]["status"], ms=out[name]["latency_ms"], state_version=ctx.state_version)
    return out
