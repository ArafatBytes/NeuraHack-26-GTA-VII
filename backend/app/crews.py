"""Crew optimizer: suggests which crew should verify which queue item. Never dispatches.

WHY an assignment problem: crews are scarce (one acoustic crew, two jobs, on shift), so
"send the nearest crew to every item" double-books them. Hungarian assignment over
(crew, job-slot) columns gives the globally best use of the slots that exist.

Cost of putting item i in slot (crew c, job j), lower is better:
    (1 - priority_i)            a high-priority item is cheap, so scarce slots go to it
  + ZONE_PENALTY  (0.10)        if the crew's base zone differs from the DMA's zone (travel);
                                an unknown base zone counts as different
  + JOB_STEP      (0.05)*(j-1)  later jobs finish later in the shift
  = INFEASIBLE (1e6)            if the crew type does not match the item's next-step crew type
Infeasible pairs are dropped after solving, so they can never become suggestions. Because each
crew serves one type, the feasible pairs split into one complete block per type, and the solver
fills every slot of a type before leaving an item of that type unassigned.

Ties: the solver matrix (not the reported cost) adds TIE_BREAK per queue position, so equal
costs go to the higher-ranked item by design rather than by solver internals.

The job step is separable (same total whichever item takes job 1 or 2), so the solver is
indifferent to the order inside one crew; we renumber each crew's jobs by queue rank so
job 1 is always the highest-ranked item, and report the cost with that final job number.

On shift means the rostered window (shift_start <= clock < shift_end) and status "available".
A later daily repeat of the window is only used to say when a crew next starts; it never makes a
crew eligible, because the roster carries no status for it.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta, timezone

import numpy as np
from scipy.optimize import linear_sum_assignment

METHOD = "Hungarian assignment (scipy.optimize.linear_sum_assignment) over crew job slots"
NOTE = "Suggestions only. A coordinator assigns; nothing is dispatched automatically."
MIN_CONFIDENCE = 0.50  # below this the queue says "human review" (fusion F11), so no crew suggestion
ZONE_PENALTY = 0.10
JOB_STEP = 0.05
INFEASIBLE = 1e6
TIE_BREAK = 1e-9  # per queue position; far below any priority difference fusion reports
DAY = timedelta(days=1)


def _ts(iso: str) -> datetime:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(timezone.utc)


def _iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def _zone(dma_id: str) -> str:
    """DMA-GUL-014 -> GUL."""
    parts = dma_id.split("-")
    return parts[1] if len(parts) > 2 else ""


def _finite(x: object) -> bool:
    return isinstance(x, (int, float)) and math.isfinite(x)


def _exclusion(item: Mapping) -> str | None:
    """Why an item gets no crew suggestion, or None when it is eligible. Missing or NaN numbers exclude."""
    if item.get("review_required"):
        reasons = "; ".join(item.get("review_reasons") or []) or "no reason recorded"
        return f"review required: {reasons}"
    frozen = item.get("frozen") or {}
    if frozen.get("is_frozen"):
        return f"frozen: {frozen.get('reason') or 'feed stale'}; no crew suggestion on stale data"
    conf = item.get("confidence")
    if not _finite(conf):
        return "confidence not available: human review first"
    if conf < MIN_CONFIDENCE:
        return f"confidence {conf:.2f} is below {MIN_CONFIDENCE:.2f}: human review first"
    if not _finite(item.get("priority")):
        return "priority not computed: human review first"
    step = item.get("next_step") or {}
    if not step.get("crew_type"):
        return f"next step '{step['key']}' needs no crew" if step.get("key") else "no next step recorded"
    return None


def _capacity(c: Mapping) -> int:
    # max_jobs_per_shift is optional in the schema; its minimum (1) is the most a missing value guarantees
    return int(c.get("max_jobs_per_shift") or 1)


def _crew_row(c: Mapping, now: datetime | None) -> dict:
    start, end = _ts(c["shift_start"]), _ts(c["shift_end"])
    return {
        "crew_id": c["crew_id"], "crew_name": c["crew_name"], "crew_type": c["crew_type"],
        "status": c["status"], "on_shift": now is not None and start <= now < end,
        "shift_start": c["shift_start"], "shift_end": c["shift_end"],
        "capacity": _capacity(c), "assigned": 0,
    }


def _off_shift_note(c: Mapping, now: datetime | None) -> str:
    """When a crew that cannot take a job now is next on shift, from its rostered window."""
    cid = c["crew_id"]
    if now is None:
        return f"{cid} cannot be planned (no platform clock yet)"
    start, end = _ts(c["shift_start"]), _ts(c["shift_end"])
    if start > now:
        return f"{cid} starts {_iso(start)}"  # rostered, not begun: a fact, no assumption needed
    k = (now - start) // DAY  # whole days since the rostered start
    if now < end + k * DAY:  # inside the rostered window (k = 0) or a daily repeat of it
        if k == 0:
            return f"{cid} is marked {c['status']} in the roster"
        return f"{cid}: its rostered shift ended {c['shift_end']}; the roster has no status for the current shift"
    return f"{cid} starts {_iso(start + (k + 1) * DAY)} (assuming the daily shift repeats)"


def _why_unassigned(crew_type: str, crews: Sequence[Mapping], rows: dict[str, dict],
                    jobs: dict[str, list[str]], now: datetime | None) -> str:
    """Name what is missing for `crew_type`: who is busy, who is full and with what, who starts when."""
    same = [c for c in crews if c["crew_type"] == crew_type]
    if not same:
        return f"no {crew_type} crew in the roster"
    notes: list[str] = []
    for c in same:
        r = rows[c["crew_id"]]
        if r["status"] == "busy":
            notes.append(f"{c['crew_id']} is busy")
        elif r["status"] == "available" and r["on_shift"]:
            taken = ", ".join(jobs.get(c["crew_id"], []))
            notes.append(f"{c['crew_id']} is full ({r['assigned']}/{r['capacity']} jobs: {taken})")
        else:
            notes.append(_off_shift_note(c, now))
    return f"no {crew_type} crew free now; " + "; ".join(notes)


def plan(items: Sequence[Mapping], crews: Sequence[Mapping], clock_iso: str | None) -> dict:
    """Suggest crew jobs for `items` (QueueItems) given `crews` rows at `clock_iso`. Pure, no I/O."""
    now = _ts(clock_iso) if clock_iso else None
    excluded, eligible = [], []
    for it in sorted(items, key=lambda i: (i["rank"], i["dma_id"])):
        why = _exclusion(it)
        if why:
            excluded.append({"dma_id": it["dma_id"], "reason": why})
        else:
            eligible.append(it)

    crews = sorted(crews, key=lambda c: c["crew_id"])
    rows = {c["crew_id"]: _crew_row(c, now) for c in crews}
    slots = [(c, j) for c in crews if c["status"] == "available" and rows[c["crew_id"]]["on_shift"]
             for j in range(1, rows[c["crew_id"]]["capacity"] + 1)]

    def cost_of(it: Mapping, c: Mapping, job: int) -> float:
        base = c.get("base_zone_code")
        return (1 - it["priority"]) + (0 if base and base == _zone(it["dma_id"]) else ZONE_PENALTY) + JOB_STEP * (job - 1)

    matched: dict[int, Mapping] = {}  # eligible index -> crew
    if eligible and slots:
        cost = np.full((len(eligible), len(slots)), INFEASIBLE)
        for i, it in enumerate(eligible):
            for k, (c, j) in enumerate(slots):
                if c["crew_type"] == it["next_step"]["crew_type"]:
                    cost[i, k] = cost_of(it, c, j) + TIE_BREAK * i
        for i, k in zip(*linear_sum_assignment(cost)):
            if cost[i, k] < INFEASIBLE:
                matched[int(i)] = slots[k][0]

    by_crew: dict[str, list[int]] = {}
    for i in sorted(matched):  # eligible is rank-sorted, so each crew's list is too
        by_crew.setdefault(matched[i]["crew_id"], []).append(i)
    jobs = {cid: [f"{eligible[i]['dma_id']} #{eligible[i]['rank']}" for i in idx] for cid, idx in by_crew.items()}
    for cid, idx in by_crew.items():
        rows[cid]["assigned"] = len(idx)

    assignments, unassigned = [], []
    for i, it in enumerate(eligible):
        if i not in matched:
            need = it["next_step"]["crew_type"]
            unassigned.append({"dma_id": it["dma_id"], "rank": it["rank"], "needs": need,
                               "reason": _why_unassigned(need, crews, rows, jobs, now)})
            continue
        c = matched[i]
        job = by_crew[c["crew_id"]].index(i) + 1
        zone, base = _zone(it["dma_id"]), c.get("base_zone_code")
        near = (f"base zone {base} matches {zone}" if base and base == zone
                else f"base zone {base or 'unknown'} differs from {zone} (+{ZONE_PENALTY:.2f} cost)")
        assignments.append({
            "crew_id": c["crew_id"], "crew_name": c["crew_name"], "crew_type": c["crew_type"],
            "dma_id": it["dma_id"], "rank": it["rank"], "job_no": job, "cost": round(cost_of(it, c, job), 3),
            "reason": (f"priority {it['priority']:.2f}, rank #{it['rank']}; crew type {c['crew_type']} matches the next step; "
                       f"{near}; job {job} of {rows[c['crew_id']]['capacity']}"),
        })
    return {"method": METHOD, "assignments": assignments, "unassigned": unassigned,
            "crews": list(rows.values()), "excluded": excluded, "note": NOTE}
