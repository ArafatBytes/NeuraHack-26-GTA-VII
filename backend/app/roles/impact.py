"""Role 4: Impact ranker. How much a DMA matters IF its suspected loss is real, and how urgent it is.

This role does not judge whether there is a problem (roles 1-3 do) and does not rank or assign
crews (fusion and the crew optimizer, Phase 3). Every weight lives in WEIGHTS and is published in
`extra`, so an operator can see why one DMA outweighs another:

    impact  = 0.35 population + 0.30 critical_sites + 0.30 volume + 0.05 pipe_km
    urgency = max(sla, leak_age, pressure)
    score   = 0.6 impact + 0.4 urgency

    population      population_est / the largest population_est in ctx.dmas
    critical_sites  sum over the DMA's sites of type weight x distance factor, capped at 1; the
                    distance factor is 1 within 500 m of the DMA centroid, falling linearly to 0 at 1500 m
    volume          excess apparent loss above the DMA's own baseline on its latest clean daily row,
                    / 150 kL/day, capped at 1. A fixed reference, so one DMA's score does not move
                    when another DMA changes
    pipe_km         pipe_km_est / the longest pipe_km_est in ctx.dmas (minor context)
    sla             1 at <= 24 h left on the DMA's most pressing open work order, 0 at >= 120 h
    leak_age        age of the oldest open suspected_leak order at ctx.clock, 1 at >= 14 days
    pressure        severity weight of an ongoing pressure event (ts_end empty)

Urgency is the most pressing factor, not a sum: a deadline within 24 h is fully urgent on its own.
"""

from __future__ import annotations

import math

from ..features import MIN_BASELINE_DAYS, _flag_tokens
from .base import Ctx, clamp01, envelope, evidence

NAME = "impact"
TITLE = "Impact ranker"
VERSION = "1.0.0"
TECHNIQUES = ["multi-criteria weighted scoring", "haversine distance decay", "SLA urgency ramp"]

WEIGHTS = {
    "score": {"impact": 0.6, "urgency": 0.4},
    "impact": {"population": 0.35, "critical_sites": 0.30, "volume": 0.30, "pipe_km": 0.05},
    "site_type": {"hospital": 1.0, "clinic": 0.7, "school": 0.5, "other": 0.3},
    "site_distance_m": {"full_within": 500, "zero_at": 1500},
    "volume_full_at_kl_day": 150,
    "sla_hours": {"most_urgent_at": 24, "least_urgent_at": 120},
    "leak_age_full_at_days": 14,
    "pressure_severity": {"high": 1.0, "medium": 0.7, "low": 0.4},
    "urgency_rule": "max of sla, leak_age, pressure",
}
CONFIDENCE_BASE = 0.9  # population, sites and pipe length are static master data
MISSING_FACTOR_PENALTY = 0.2  # population or loss volume could not be used
STALE_PENALTY = 0.15  # loss volume held at an older clean day while the latest row is stale / estimated
FINDINGS = [(0.6, "high_impact", "High impact"), (0.3, "moderate_impact", "Moderate impact"), (0.0, "low_impact", "Low impact")]


def _num(x: object) -> float | None:
    """A finite float, or None for missing, NaN or non-numeric values."""
    try:
        x = float(x)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def _ramp(x: float, full: float, zero: float) -> float:
    """1 at `full` (and beyond it), 0 at `zero` (and beyond it), linear between; works in either direction."""
    return clamp01((zero - x) / (zero - full))


def _distance_m(lat1: object, lon1: object, lat2: object, lon2: object) -> float | None:
    """Haversine distance in metres; None when a coordinate is missing."""
    pts = [_num(v) for v in (lat1, lon1, lat2, lon2)]
    if None in pts:
        return None
    p1, l1, p2, l2 = map(math.radians, pts)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin((l2 - l1) / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(a))


def _latest_rows(ctx: Ctx) -> tuple[dict, dict]:
    """Per DMA: its latest metric row of any kind, and its latest clean ("ok") daily row."""
    latest, clean = {}, {}
    if ctx.features.empty:
        return latest, clean
    for r in ctx.features.to_dict("records"):  # sorted by (dma_id, ts), so the last row wins
        latest[r["dma_id"]] = r
        if r.get("obs_kind") == "daily" and _flag_tokens(r.get("data_quality_flags")) == {"ok"}:
            clean[r["dma_id"]] = r
    return latest, clean


def _volume(row: dict | None) -> tuple[float | None, str | None]:
    """Excess apparent loss above the DMA's own baseline in kL/day, or None and why it is missing.

    loss_change_frac = (loss - baseline loss) / baseline inflow and inflow_ratio = inflow / baseline
    inflow, so loss_change_frac x inflow / inflow_ratio is the excess in kL/day.
    """
    if row is None:
        return None, "no clean daily metric row"
    day = str(row["ts"])[:10]
    inflow, ratio, change = _num(row.get("inflow_kl")), _num(row.get("inflow_ratio")), _num(row.get("loss_change_frac"))
    if inflow is None:
        return None, f"inflow not reported on {day}"
    if ratio is None or ratio <= 0 or change is None:
        days = int(_num(row.get("baseline_days_available")) or 0)
        return None, f"no baseline on {day}: {days} clean days, {MIN_BASELINE_DAYS} needed"
    return max(0.0, change * inflow / ratio), None


def _assess(ctx: Ctx, d: dict, latest: dict | None, clean: dict | None, max_pop: float | None, max_pipe: float | None) -> dict:
    """One DMA's envelope: impact factors, urgency factors, their weighted sum and the evidence behind each."""
    dma_id = d["dma_id"]
    w = WEIGHTS
    caveats: list[str] = []
    penalty = 0.0

    # ---- impact factors
    pop, pipe = _num(d.get("population_est")), _num(d.get("pipe_km_est"))
    if pop is None:
        caveats.append("Population estimate is missing, so the population factor counts as 0 and impact may be understated.")
        penalty += MISSING_FACTOR_PENALTY

    sites = []
    for s in ctx.critical_sites:
        if s.get("dma_id") != dma_id:
            continue
        dist = _distance_m(d.get("centroid_lat"), d.get("centroid_lon"), s.get("lat"), s.get("lon"))
        near = 1.0 if dist is None else _ramp(dist, w["site_distance_m"]["full_within"], w["site_distance_m"]["zero_at"])
        sites.append({"site_id": s.get("site_id"), "name": s.get("name"), "site_type": s.get("site_type"),
                      "distance_m": None if dist is None else round(dist),
                      "weight": round(w["site_type"].get(s.get("site_type"), w["site_type"]["other"]) * near, 3)})

    excess, missing = _volume(clean)
    if missing:
        caveats.append(f"Loss volume cannot be computed ({missing}), so the volume factor counts as 0.")
        penalty += MISSING_FACTOR_PENALTY
    else:
        flags = _flag_tokens(latest.get("data_quality_flags")) - {"ok"} if latest else set()
        if flags:
            caveats.append(f"The latest metric row ({latest['ts']}) is flagged {', '.join(sorted(flags))}; "
                           f"the loss volume is held at the last clean day ({str(clean['ts'])[:10]}).")
            if flags & {"stale", "estimated"}:
                penalty += STALE_PENALTY

    # ---- urgency factors
    open_wos = [o for o in ctx.work_orders if o.get("dma_id") == dma_id and o.get("status") != "closed"]
    sla_wo = min((o for o in open_wos if _num(o.get("sla_hours_remaining")) is not None),
                 key=lambda o: _num(o["sla_hours_remaining"]), default=None)
    sla = _num(sla_wo["sla_hours_remaining"]) if sla_wo else None
    ages = [(h / 24, o) for o in open_wos if o.get("type") == "suspected_leak" and (h := ctx.hours_since(o.get("opened_at"))) is not None]
    oldest_days, oldest_wo = max(ages, key=lambda t: t[0], default=(None, None))
    severity = w["pressure_severity"]
    ongoing = [e for e in ctx.pressure_events if e.get("dma_id") == dma_id and not e.get("ts_end")]
    event = max(ongoing, key=lambda e: severity.get(e.get("severity"), 0.0), default=None)
    if event:
        sensor = next((s for s in ctx.sensors if s.get("sensor_id") == event.get("sensor_id")), None)
        if sensor and sensor.get("feed_status") not in (None, "live"):
            last = f", last live {sensor['last_live_at']}" if sensor.get("last_live_at") else ""
            caveats.append(f"Pressure event {event.get('event_id')} is counted as ongoing from its last reading; "
                           f"sensor {sensor['sensor_id']} is {sensor['feed_status']}{last}.")

    factors = {
        "sla": _ramp(sla, w["sla_hours"]["most_urgent_at"], w["sla_hours"]["least_urgent_at"]) if sla is not None else 0.0,
        "leak_age": _ramp(oldest_days, w["leak_age_full_at_days"], 0) if oldest_days is not None else 0.0,
        "pressure": severity.get(event.get("severity"), 0.0) if event else 0.0,
    }
    urgency = max(factors.values())
    driver = max(factors, key=factors.get) if urgency > 0 else None

    # ---- combine
    comp = {
        "population": pop / max_pop if pop is not None and max_pop else 0.0,
        "critical_sites": clamp01(sum(s["weight"] for s in sites)),
        "volume": _ramp(excess, w["volume_full_at_kl_day"], 0) if excess is not None else 0.0,
        "pipe_km": pipe / max_pipe if pipe is not None and max_pipe else 0.0,
        "urgency": urgency,
    }
    impact = sum(w["impact"][k] * comp[k] for k in w["impact"])
    contrib = {k: w["score"]["impact"] * w["impact"][k] * comp[k] for k in w["impact"]} | {"urgency": w["score"]["urgency"] * urgency}
    score = sum(contrib.values())
    finding, head = next((f, h) for t, f, h in FINDINGS if score >= t)

    # ---- evidence: one item per factor
    def adds(k: str) -> str:
        return f"adds {contrib[k]:.3f} to score"

    def urgency_label(name: str, k: str) -> str:
        sets = f"; sets urgency, {adds('urgency')}" if k == driver else ""
        return f"{name} (urgency factor {factors[k]:.2f}{sets})"

    def kind(c: float) -> str:
        """Judged at the precision the label shows, so "adds 0.000" is never marked as support."""
        return "support" if round(c, 3) > 0 else "context"

    site_text = ", ".join(f"{s['site_type']} {s['distance_m']} m" if s["distance_m"] is not None else f"{s['site_type']} (no coordinates)"
                          for s in sites)
    ev = [
        evidence(f"Population served ({adds('population')})", d.get("population_est"), unit="people", baseline=max_pop,
                 source=f"dma_master {dma_id}", kind=kind(contrib["population"])),
        evidence(f"Critical sites from the DMA centroid ({adds('critical_sites')})", site_text or "none on record",
                 source="critical_sites " + (", ".join(s["site_id"] for s in sites) or "(none for this DMA)"), kind=kind(contrib["critical_sites"])),
        evidence(f"Loss above own baseline ({adds('volume')})", excess, unit="kL/day", baseline=w["volume_full_at_kl_day"],
                 source=f"dma_metrics {dma_id} {str(clean['ts'])[:10]}" if clean else f"dma_metrics {dma_id}", kind=kind(contrib["volume"])),
        evidence(f"Pipe length ({adds('pipe_km')})", d.get("pipe_km_est"), unit="km", baseline=max_pipe,
                 source=f"dma_master {dma_id}", kind=kind(contrib["pipe_km"])),
        evidence(urgency_label("Least SLA time left on an open work order", "sla"), sla, unit="h",
                 source=f"work_orders {sla_wo['wo_id']}" if sla_wo else "work_orders (none open)", kind=kind(factors["sla"])),
        evidence(urgency_label("Oldest open suspected-leak order", "leak_age"), None if oldest_days is None else round(oldest_days, 1), unit="days",
                 source=f"work_orders {oldest_wo['wo_id']}" if oldest_wo else "work_orders (none open)", kind=kind(factors["leak_age"])),
        evidence(urgency_label("Ongoing pressure event", "pressure"),
                 f"{event.get('event_id')}, {event.get('severity')}, since {event.get('ts_start')}" if event else "none",
                 source=f"pressure_events {event.get('event_id')}" if event else "pressure_events (none ongoing)", kind=kind(factors["pressure"])),
    ]

    if excess is None:
        loss_text = "loss volume unknown"
    elif round(excess) > 0:
        loss_text = f"suspected loss about {excess:.0f} kL/day above its own baseline"
    else:
        loss_text = "loss within its own baseline"
    urgent = [f"nearest SLA {sla:g} h" if sla is not None else "",
              f"suspected-leak order open {oldest_days:.1f} days" if oldest_days is not None else "",
              f"pressure event {event.get('event_id')} ongoing" if event else ""]
    summary = (f"{head} if a problem is verified here: "
               f"{f'{int(pop):,} people' if pop is not None else 'population unknown'}, "
               f"{site_text + ' from the centroid' if sites else 'no critical sites on record'}, {loss_text}; "
               f"{', '.join(u for u in urgent if u) or 'no open work orders or ongoing pressure events'}.")

    return envelope(
        dma_id,
        score=score,
        confidence=CONFIDENCE_BASE - penalty,
        finding=finding,
        summary=summary,
        evidence=ev,
        caveats=caveats,
        status="degraded" if penalty else "ok",
        details={
            "impact": round(impact, 3),
            "components": {k: round(v, 3) for k, v in comp.items()},
            "contributions": {k: round(v, 3) for k, v in contrib.items()},
            "weights": WEIGHTS,
            "critical_sites": sites,
            "volume": {"excess_kl_day": None if excess is None else round(excess, 1), "from_ts": clean["ts"] if excess is not None else None},
            "urgency_factors": {k: round(v, 3) for k, v in factors.items()},
            "sla_hours_min": sla,
            "oldest_open_leak_days": None if oldest_days is None else round(oldest_days, 1),
            "ongoing_pressure_event": event and {k: event.get(k) for k in ("event_id", "severity", "ts_start", "pressure_kpa", "sensor_id")},
        },
    )


def run(ctx: Ctx) -> dict:
    latest, clean = _latest_rows(ctx)
    max_pop = max((d["population_est"] for d in ctx.dmas if _num(d.get("population_est")) is not None), default=None)
    max_pipe = max((d["pipe_km_est"] for d in ctx.dmas if _num(d.get("pipe_km_est")) is not None), default=None)
    dmas = {d["dma_id"]: _assess(ctx, d, latest.get(d["dma_id"]), clean.get(d["dma_id"]), max_pop, max_pipe) for d in ctx.dmas}
    return {"dmas": dmas, "extra": {"weights": WEIGHTS}}
