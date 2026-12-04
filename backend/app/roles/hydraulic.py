"""Role 2: hydraulic stress from pressure events, sensor feed state and open work orders.

Hybrid rules with explicit weights. Every constant is in WEIGHTS and is published in `extra`.

  pressure     the DMA's latest pressure event: SEVERITY weight, full while ongoing, halving every
               HALF_LIFE_H hours after it ended.
  work_orders  each open order scores WO_TYPE x (priority, SLA hours left, age at the platform clock,
               mixed by WO_MIX); several orders combine by noisy-OR.
  score        1 - (1 - pressure) * (1 - work_orders): either source alone raises concern, both raise it
               further, and a DMA without a sensor rests on its work orders alone.

The pressure-vs-demand check does not move the score. It says whether the dip supports or weakens a
loss reading (evidence kind and details.demand_check.effect), so fusion weighs it once, not twice.
A stale or offline feed freezes the view at the sensor's last live reading and caps confidence.
There is no nominal pressure in the data, so kPa is reported as evidence and never scored.
"""

from __future__ import annotations

import math
from datetime import datetime

from ..features import SUSPECT_NIGHT_FLOW_RATIO
from .base import Ctx, clamp01, envelope, evidence

NAME = "hydraulic"
TITLE = "Hydraulic stress"
VERSION = "1.0"
TECHNIQUES = ["severity-weighted pressure events", "exponential recency decay", "pressure-vs-demand consistency rule",
              "work-order urgency scoring", "noisy-OR combination", "feed-state confidence caps"]

SEVERITY = {"low": 0.3, "medium": 0.6, "high": 1.0}
HALF_LIFE_H = 24.0  # a dip that ended a day ago counts half: still relevant to tonight's triage
WO_TYPE = {"suspected_leak": 1.0, "pressure_survey": 0.6, "meter_audit": 0.2, "illegal_connection_review": 0.2}  # how hydraulic the order is
PRIORITY = {"low": 0.3, "medium": 0.6, "high": 1.0}
WO_MIX = {"priority": 0.4, "sla": 0.3, "age": 0.3}
SLA_HORIZON_H = 168.0  # SLA a week or more away adds no urgency; due or breached adds full urgency
AGE_FULL_DAYS = 14.0  # an order open two weeks counts as a full backlog
FINDING_MIN = 0.15  # a component under this is not named in the finding (e.g. a low dip one half-life old)
DEMAND_UP_PCT = 5.0
NIGHT_FLOW_UP_PCT = round((SUSPECT_NIGHT_FLOW_RATIO - 1) * 100, 6)  # the uplift features.py already treats as suspect
# A live sensor sees pressure directly, but one sensor per DMA and no nominal pressure leave room for doubt.
CONFIDENCE = {"live": 0.85, "stale": 0.60, "offline": 0.45, "no_sensor": 0.35}

WEIGHTS = {
    "severity": SEVERITY, "half_life_h": HALF_LIFE_H, "work_order_type": WO_TYPE, "priority_hint": PRIORITY,
    "work_order_mix": WO_MIX, "sla_horizon_h": SLA_HORIZON_H, "age_full_days": AGE_FULL_DAYS, "finding_min": FINDING_MIN,
    "demand_up_pct": DEMAND_UP_PCT, "night_flow_up_pct": NIGHT_FLOW_UP_PCT, "confidence": CONFIDENCE,
}
FORMULAS = {
    "pressure": "severity x 0.5 ** (hours_since_end / half_life_h); 1 x severity while ongoing",
    "work_order": "type x (0.4 priority + 0.3 (1 - sla_hours / sla_horizon_h) + 0.3 min(1, age_days / age_full_days))",
    "work_orders": "1 - prod(1 - work_order)",
    "score": "1 - (1 - pressure) x (1 - work_orders)",
}
TYPE_LABEL = {"suspected_leak": "suspected leak", "pressure_survey": "pressure survey", "meter_audit": "meter audit",
              "illegal_connection_review": "connection review (category only)"}
ROW_COLUMNS = ["dma_id", "ts", "data_quality_flags", "metered_ratio", "night_flow_ratio", "loss_is_negative", "is_stale", "is_estimated"]


def _dt(iso: str | None) -> datetime | None:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")) if iso else None


def _hours(start: datetime | None, end: datetime | None) -> float | None:
    return (end - start).total_seconds() / 3600 if start and end else None


def _num(x) -> float | None:
    """None for a missing or NaN number: NaN would break the API's JSON and fake an urgency."""
    return None if x is None or x != x else float(x)


def _pct(ratio) -> float | None:
    """A baseline ratio as a % change; None when the baseline was not usable."""
    r = _num(ratio)
    return None if r is None else round((r - 1) * 100, 1)


def run(ctx: Ctx) -> dict:
    events: dict[str, dict] = {}
    for e in sorted(ctx.pressure_events, key=lambda e: e["ts_start"]):
        events[e["dma_id"]] = e  # the latest event per DMA wins
    sensors: dict[str, list[dict]] = {}
    for s in ctx.sensors:
        sensors.setdefault(s["dma_id"], []).append(s)
    orders: dict[str, list[dict]] = {}
    for w in ctx.work_orders:
        if w.get("status") != "closed":
            orders.setdefault(w["dma_id"], []).append(w)
    rows: dict[str, list[dict]] = {}
    if not ctx.features.empty:
        rows = {d: g.to_dict("records") for d, g in ctx.features[ROW_COLUMNS].groupby("dma_id", sort=False)}
    dmas = {d["dma_id"]: _assess(ctx, d["dma_id"], events.get(d["dma_id"]), sensors.get(d["dma_id"], []),
                                 orders.get(d["dma_id"], []), rows.get(d["dma_id"], [])) for d in ctx.dmas}
    return {"dmas": dmas, "extra": {"weights": WEIGHTS, "formulas": FORMULAS}}


def _pressure(ev: dict, as_of: datetime | None) -> dict:
    """Stress from one event, seen from `as_of` (the clock, or the last live reading of a frozen feed)."""
    since_end = _hours(_dt(ev.get("ts_end")), as_of)
    ongoing = not ev.get("ts_end") or (since_end is not None and since_end < 0)  # ended after as_of: ongoing then
    if ongoing:
        since_end = None
    weight = SEVERITY.get(ev.get("severity"), 0.0) * (0.5 ** (since_end / HALF_LIFE_H) if since_end else 1.0)
    return {"event_id": ev.get("event_id"), "severity": ev.get("severity"), "kpa": _num(ev.get("pressure_kpa")),
            "ts_start": ev.get("ts_start"), "ts_end": ev.get("ts_end"), "ongoing": ongoing,
            "hours_since_end": None if since_end is None else round(since_end, 2), "weight": round(weight, 3)}


def _row_at(rows: list[dict], at: datetime | None) -> dict | None:
    """Latest metric row at or before `at`: the demand seen while the dip happened (rows are sorted by ts)."""
    return next((r for r in reversed(rows) if at is None or _dt(r["ts"]) <= at), None)


def _demand_check(row: dict | None, has_dip: bool) -> dict:
    met = _pct(row.get("metered_ratio")) if row else None
    nf = _pct(row.get("night_flow_ratio")) if row else None
    # billed volume rose with inflow flat: a billing batch, not people drawing more water
    billing = bool(row) and ("billing_batch" in (row.get("data_quality_flags") or "") or row.get("loss_is_negative") == 1)
    if not has_dip:
        reading, effect = "no pressure dip to compare", "none"
    elif met is None:
        reading, effect = "demand change unknown: no usable metric baseline", "none"
    elif met < DEMAND_UP_PCT:
        reading, effect = "pressure dip without extra demand: consistent with suspected loss", "strengthens"
    elif billing:
        reading, effect = "metered rise looks like a billing batch, not extra demand: demand check skipped", "none"
    elif nf is not None and nf >= NIGHT_FLOW_UP_PCT:
        reading, effect = "pressure dip with higher demand, but night flow is up too: demand may not explain all of it", "mixed"
    else:
        reading, effect = "pressure dip consistent with higher demand", "weakens"
    return {"metered_change_pct": met, "night_flow_change_pct": nf, "reading": reading, "effect": effect,
            "row_ts": row["ts"] if row else None, "flags": row.get("data_quality_flags") if row else None,
            "stale_or_estimated": bool(row) and (row.get("is_stale") == 1 or row.get("is_estimated") == 1)}


def _work_order(w: dict, now: datetime | None) -> dict:
    age_h = _hours(_dt(w.get("opened_at")), now)
    age_days = None if age_h is None else max(0.0, age_h / 24)
    sla = _num(w.get("sla_hours_remaining"))
    sla_urgency = 1 - clamp01(sla / SLA_HORIZON_H) if sla is not None else 0.0  # unknown SLA adds nothing
    age_factor = clamp01(age_days / AGE_FULL_DAYS) if age_days is not None else 0.0
    weight = WO_TYPE.get(w.get("type"), 0.0) * (WO_MIX["priority"] * PRIORITY.get(w.get("priority_hint"), 0.0)
                                                + WO_MIX["sla"] * sla_urgency + WO_MIX["age"] * age_factor)
    return {"wo_id": w.get("wo_id"), "type": w.get("type"), "status": w.get("status"),
            "age_days": None if age_days is None else round(age_days, 2), "sla_hours_remaining": sla,
            "priority_hint": w.get("priority_hint"), "weight": round(weight, 3)}


def _wo_text(w: dict) -> str:
    text = f"{TYPE_LABEL.get(w['type'], w['type'])} order {w['wo_id']} open"
    if w["age_days"] is not None:
        days = round(w["age_days"])
        text += f" {days} day{'' if days == 1 else 's'}"
    if w["sla_hours_remaining"] is not None:
        text += f", SLA {w['sla_hours_remaining']:g} h left"
    return text


def _assess(ctx: Ctx, dma: str, ev: dict | None, dma_sensors: list[dict], open_orders: list[dict], rows: list[dict]) -> dict:
    sensor = next((s for s in dma_sensors if ev and s.get("sensor_id") == ev.get("sensor_id")), dma_sensors[0] if dma_sensors else None)
    if sensor is None and ev:  # an event without a registered sensor still carries its own feed state
        sensor = {"sensor_id": ev.get("sensor_id"), "feed_status": ev.get("feed_status"), "last_live_at": None}
    feed = (sensor or {}).get("feed_status") or "live"
    frozen = sensor is not None and feed in ("stale", "offline")
    last_live = sensor.get("last_live_at") if sensor else None
    as_of_iso = last_live if frozen and last_live and (not ctx.clock or _dt(last_live) < _dt(ctx.clock)) else ctx.clock
    as_of, now = _dt(as_of_iso), _dt(ctx.clock)

    pressure = _pressure(ev, as_of) if ev else None
    p = pressure["weight"] if pressure else 0.0
    ref = _dt(ev.get("ts_end")) if pressure and not pressure["ongoing"] else as_of
    demand = _demand_check(_row_at(rows, ref), has_dip=pressure is not None)
    wos = sorted((_work_order(w, now) for w in open_orders), key=lambda w: -w["weight"])
    w = 1.0 - math.prod(1 - x["weight"] for x in wos)
    score = 1 - (1 - p) * (1 - w)

    if sensor is None:
        finding = "no_sensor"
    elif p >= FINDING_MIN and w >= FINDING_MIN:
        finding = "pressure_and_backlog"
    elif p >= FINDING_MIN:
        finding = "pressure_stress"
    elif w >= FINDING_MIN:
        finding = "work_order_backlog"
    else:
        finding = "no_signal"

    ev_items, caveats = [], []
    if sensor is None:
        caveats.append("no pressure sensor in this DMA")
    else:
        ev_items.append(evidence(f"Pressure feed {sensor.get('sensor_id') or '(unnamed)'}", feed, source=sensor.get("source") or "sensor feed status", kind="context"))
    if frozen:
        since = f"since its last live reading at {last_live}" if last_live else "and its last live time is unknown"
        caveats.append(f"pressure feed {sensor.get('sensor_id')} is {feed} {since}; the hydraulic view is frozen at the last live reading"
                       + ("; needs verification on site" if feed == "offline" else ""))
    if pressure:
        if pressure["ongoing"]:
            state = "ongoing at the last live reading" if frozen else "ongoing"
        elif pressure["hours_since_end"] is None:  # no platform clock to age it against
            state = "ended"
        else:
            state = f"ended {pressure['hours_since_end']:.0f} h before " + ("the last live reading" if frozen else "the platform clock")
        ev_items.append(evidence(f"Pressure event {pressure['event_id']} ({pressure['severity']}, {state})", pressure["kpa"],
                                 unit="kPa", source=f"pressure_events {pressure['event_id']}",
                                 kind="support" if p >= FINDING_MIN else "context"))  # a faded dip is history, not support
        if demand["row_ts"]:
            src = f"dma_metrics {dma} {demand['row_ts']}"
            kind = {"strengthens": "support", "weakens": "against"}.get(demand["effect"], "context")
            ev_items.append(evidence(f"Pressure vs demand: {demand['reading']}", demand["metered_change_pct"],
                                     unit="% metered vs 28-day baseline", source=src, kind=kind))
            ev_items.append(evidence("Night flow vs 28-day baseline", demand["night_flow_change_pct"], unit="%", source=src, kind="context"))
        if demand["stale_or_estimated"]:
            caveats.append(f"the demand check uses metric values flagged stale or estimated ({demand['row_ts']})")
    for x in wos:
        ev_items.append(evidence(f"Open work order: {_wo_text(x)}, {x['priority_hint'] or 'no'} priority", x["age_days"], unit="days open",
                                 source=f"work_orders {x['wo_id']}", kind="support" if WO_TYPE.get(x["type"], 0) >= 0.5 else "context"))

    wo_text = _wo_text(wos[0]) + (f" (+{len(wos) - 1} more)" if len(wos) > 1 else "") if wos else ""
    if finding == "no_sensor":
        summary = f"No pressure sensor in this DMA; the score rests on the {wo_text}." if wos else "No pressure sensor in this DMA and no open work orders."
    elif finding in ("pressure_and_backlog", "pressure_stress"):
        kpa = f" to {pressure['kpa']:g} kPa" if pressure["kpa"] is not None else ""
        dip = f"{pressure['severity'].capitalize()} pressure dip{kpa}, {state}"
        if finding == "pressure_and_backlog":
            dip += f", with the {wo_text}"
        summary = f"{dip}; {demand['reading']} (needs verification)."
    elif finding == "work_order_backlog":
        summary = f"{wo_text[0].upper()}{wo_text[1:]}: operational backlog, needs verification."
    else:
        summary = "No current pressure stress or hydraulic work-order backlog" + (f"; the last dip {pressure['event_id']} has faded." if pressure else ".")

    details = {
        "sensor": sensor and {"sensor_id": sensor.get("sensor_id"), "feed_status": feed, "last_live_at": last_live,
                              "frozen_at": as_of_iso if frozen else None},
        "pressure": pressure,
        "demand_check": demand,
        "work_orders": wos,
        "components": {"pressure": round(p, 3), "work_orders": round(w, 3)},
    }
    confidence = CONFIDENCE["no_sensor"] if sensor is None else CONFIDENCE[feed] if frozen else CONFIDENCE["live"]
    return envelope(dma, score=score, confidence=confidence, finding=finding, summary=summary, evidence=ev_items, caveats=caveats,
                    status="degraded" if frozen else "ok", details=details)
