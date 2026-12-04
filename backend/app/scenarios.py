"""Scenario replay (problem statement section 9): the organizers' A-E files applied to the live state.

Every replay goes through the same validation and batch log as any upload, so a bad file is
rejected and logged, never half-applied. Replays are idempotent (rows are keyed upserts, the
sensor table is keyed by sensor_id, a work-order update that changes nothing writes no second audit
entry) and composable: no scenario reads rows another scenario wrote, so B+C equals C+B.

Sensors, the global ingest status and the work-order audit live in memory only; the metric, report
and work-order rows they came with are written through to Supabase like any other batch. After a
restart that reloads from Supabase, replay C (and E for its audit entry) again.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path

from jsonschema import Draft202012Validator

from .ingest import _FORMATS, Batch, to_utc
from .logs import log_event

FEED_FILE = "pressure_feed_status.json"
WO_FILE = "work_order_update.json"

CATALOG: list[dict] = [
    {
        "id": "A", "title": "Billing spike", "folder": "scenario_a_billing_spike", "demo_pick": False,
        "condition": "A billing batch lands on DMA-JTR-002: metered consumption jumps to 612 kL while inflow barely moves, so apparent loss goes negative.",
        "expected": "Billing-data artifact, not a leak. The loss estimate stays at the last clean day, confidence in a leak does not rise, "
                    "and the next step is a meter/billing data review. The open work order stays as it was.",
        "files": ["dma_metrics_overlay.csv"],
    },
    {
        "id": "B", "title": "Citizen report flood", "folder": "scenario_b_report_flood", "demo_pick": True,
        "condition": "Ten reports about low pressure at Dhanmondi 27 arrive in 18 minutes (Bangla, English, social, app, call centre), "
                     "with an 18:00Z intraday check where the DMA's metrics are flat.",
        "expected": "Duplicates collapse into a few independent clusters, reports without a DMA hint are matched by landmark. Metrics are flat and the feed is live, "
                    "so reports are not corroborated: verification first, review required, moderate rank, no crew suggestion.",
        "files": ["citizen_reports_burst.csv", "dma_metrics_overlay.csv"],
    },
    {
        "id": "C", "title": "Stale pressure feed", "folder": "scenario_c_stale_pressure", "demo_pick": True,
        "condition": "Two pressure sensors stop reporting: SNS-GUL-14A goes stale (last live 14:32Z), SNS-MDP-07B goes offline (last live 10:05Z). "
                     "Global ingest is degraded. The metric overlay carries flags only, no new values.",
        "expected": "A degraded banner. The last readings are kept with their original timestamps and marked stale or estimated. "
                    "Confidence is capped (stale 0.60, offline 0.45 with review required), ranks of affected DMAs are marked frozen, and nothing shows high certainty on stale data.",
        "files": [FEED_FILE],
    },
    {
        "id": "D", "title": "Combined stress", "folder": "scenario_d_combined_stress", "demo_pick": False,
        "condition": "DMA-MDP-007 sees a heat-driven demand surge on top of an ongoing suspected leak (night flow about 15 kL/h in mid-November, 24 kL/h now): inflow up, night flow still far above baseline.",
        "expected": "Reported as demand plus loss: the narrative separates the demand share from the loss share, and night flow stays well above baseline.",
        "files": ["dma_metrics_overlay.csv"],
    },
    {
        "id": "E", "title": "Case closure", "folder": "scenario_e_case_closure", "demo_pick": False,
        "condition": "WO-8831 is closed (leak repaired) by a partial update that carries no owner, followed by a normalised metrics row for DMA-GUL-014.",
        "expected": "The update is merged by work-order id and the assignee is preserved. Closure time, resolution code and notes go to the audit. "
                    "The linked case closes and DMA-GUL-014 drops in rank.",
        "files": [WO_FILE, "dma_metrics_normalize.csv"],
    },
]
IDS = [c["id"] for c in CATALOG]
_BY_ID = {c["id"]: c for c in CATALOG}
_lock = threading.Lock()  # one replay at a time; each ingest still takes the store lock itself


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _read(store, sc: dict, name: str) -> bytes | None:
    path: Path = store.pack / "scenarios" / sc["folder"] / name
    return path.read_bytes() if path.is_file() else None


def _failed(store, entity: str, filename: str, source: str, error: str) -> Batch:
    return store._apply(Batch(entity=entity, filename=filename, source=source, error=error))


def _csv(store, sc: dict, name: str, entity: str) -> Batch:
    data = _read(store, sc, name)
    if data is None:
        return _failed(store, entity, name, f"scenario_{sc['id'].lower()}", "scenario file is missing from the Data_Pack")
    return store.ingest_bytes(entity, data, filename=name, source=f"scenario_{sc['id'].lower()}")


def _json(store, sc: dict, name: str, schema_name: str, entity: str) -> tuple[dict | None, Batch | None]:
    """Parse and validate a replay JSON file against the organizers' schema. A bad file is a logged, rejected batch."""
    source = f"scenario_{sc['id'].lower()}"
    data = _read(store, sc, name)
    if data is None:
        return None, _failed(store, entity, name, source, "scenario file is missing from the Data_Pack")
    try:
        doc = json.loads(data.decode("utf-8-sig"))
    except (ValueError, UnicodeDecodeError) as e:
        return None, _failed(store, entity, name, source, f"not valid JSON ({type(e).__name__})")
    schema = json.loads((store.pack / "schemas" / f"{schema_name}.schema.json").read_text(encoding="utf-8"))
    errors = sorted(Draft202012Validator(schema, format_checker=_FORMATS).iter_errors(doc), key=lambda e: list(e.absolute_path))
    if errors:
        msg = "; ".join(f"{'/'.join(str(p) for p in e.absolute_path) or 'file'}: {e.message}"[:140] for e in errors[:4])
        return None, _failed(store, entity, name, source, f"does not match {schema_name}.schema.json: {msg}")
    return doc, None


def _reject(b: Batch, n: int, code: str, field: str | None, message: str, preview: dict) -> None:
    b.rejections.append({"row_number": n, "reasons": [{"code": code, "field": field, "message": message}], "row_preview": preview})


# ---------- scenario C ----------


def _event_sensors(store) -> dict[str, dict]:
    """Until a feed-status file arrives, the pressure events carry the feed state; keep those sensors too."""
    latest: dict[str, dict] = {}
    for e in sorted(store.rows("pressure_events"), key=lambda e: e["ts_start"]):
        if e.get("sensor_id"):
            latest[e["sensor_id"]] = {"sensor_id": e["sensor_id"], "dma_id": e["dma_id"], "feed_status": e.get("feed_status") or "live",
                                      "last_live_at": None, "source": "pressure_events"}
    return latest


def _last_known(store, dma_id: str, ts: str) -> dict | None:
    """Latest real observation of a DMA at or before ts: the values a flag-only overlay must keep."""
    rows = [m for m in store.rows("dma_metrics") if m["dma_id"] == dma_id and m["obs_kind"] != "flag_overlay" and m["ts"] <= ts]
    return max(rows, key=lambda m: (m["ts"], m["obs_kind"] == "daily"), default=None)


def _apply_c(store, sc: dict) -> dict:
    doc, bad = _json(store, sc, FEED_FILE, "pressure_feed_status", "pressure_feed_status")
    if bad:
        return {"batches": [bad], "notes": []}
    known = store.dma_ids()
    feed = Batch(entity="pressure_feed_status", filename=FEED_FILE, source="scenario_c")
    sensors: dict[str, dict] = {}
    for i, s in enumerate(doc["sensors"]):
        if s["dma_id"] not in known:
            _reject(feed, i + 1, "unknown_dma", "dma_id", f"{s['dma_id']} is not in dma_master", s)
            continue
        sensors[s["sensor_id"]] = {"sensor_id": s["sensor_id"], "dma_id": s["dma_id"], "feed_status": s["feed_status"],
                                   "last_live_at": to_utc(s["last_live_at"]), "source": "scenario_c"}
    feed.accepted = list(sensors.values())
    feed.quirks[f"global ingest status set to {doc['global_ingest_status']}"] += 1

    # flag-only overlay: last known values and their ORIGINAL timestamp, new flags, overlay time = flags_applied_at
    ov = Batch(entity="dma_metrics", filename=f"{FEED_FILE} (dma_metric_overlay)", source="scenario_c")
    for i, o in enumerate(doc["dma_metric_overlay"]):
        ts = to_utc(o["ts"])
        last = _last_known(store, o["dma_id"], ts) if o["dma_id"] in known else None
        if last is None:
            _reject(ov, i + 1, "no_observation_to_carry", "dma_id", f"{o['dma_id']} has no metric row at or before {ts} to carry forward", o)
            continue
        ov.accepted.append({**last, "ts": ts, "data_quality_flags": list(dict.fromkeys(o["data_quality_flags"])), "obs_kind": "flag_overlay",
                            "values_observed_at": last.get("values_observed_at") or last["ts"], "flags_applied_at": ts,
                            "source": "scenario_c", "batch_id": ov.batch_id})
    ov.quirks["flags only: last known values kept with their original observation time"] += len(ov.accepted)

    with store.lock:
        if not store.sensors:
            store.sensors.update(_event_sensors(store))
        store.sensors.update(sensors)
        store.global_ingest_status = doc["global_ingest_status"]
    batches = [store._apply(feed), store._apply(ov)]
    return {"batches": batches, "notes": [f"global ingest status: {doc['global_ingest_status']}", f"{len(sensors)} sensors updated"]}


# ---------- scenario E ----------


def _apply_e(store, sc: dict) -> dict:
    doc, bad = _json(store, sc, WO_FILE, "work_order_update", "work_orders")
    if bad:
        return {"batches": [bad], "notes": []}
    wo_id = doc["wo_id"]
    with store.lock:
        old = store.tables["work_orders"].get((wo_id,))
    if old is None:
        return {"batches": [_failed(store, "work_orders", WO_FILE, "scenario_e", f"{wo_id} is not an existing work order; nothing was changed")], "notes": []}
    new = {k: (to_utc(v) if k == "closed_at" and v else v) for k, v in doc.items() if k != "wo_id"}
    changes = {k: {"old": old.get(k), "new": v} for k, v in new.items() if old.get(k) != v}
    batches: list[Batch] = []
    audit = None
    notes: list[str] = []
    if changes:
        merged = {**old, **new}  # fields not in the update (assignee_role, priority_hint, ...) are kept
        props = store.schemas.props["work_orders"]
        errs = [e.message for e in store.schemas.validators["work_orders"].iter_errors({k: v for k, v in merged.items() if k in props})]
        if errs:
            return {"batches": [_failed(store, "work_orders", WO_FILE, "scenario_e", f"merged work order is invalid: {errs[0][:140]}")], "notes": []}
        b = Batch(entity="work_orders", filename=WO_FILE, source="scenario_e")
        b.accepted = [{**merged, "source": "scenario_e", "batch_id": b.batch_id}]
        b.quirks["partial update merged by wo_id, unchanged fields kept"] += 1
        batches.append(store._apply(b))
        audit = {"wo_id": wo_id, "at": store.clock()["now"], "wall_time": _now(), "changes": changes, "closed_at": merged.get("closed_at"),
                 "resolution_code": merged.get("resolution_code"), "notes": merged.get("notes"), "assignee_role": merged.get("assignee_role"),
                 "source": "scenario_e"}
        with store.lock:
            store.work_order_audit.append(audit)
        try:  # the case module (when present) closes the case linked to this work order
            from . import cases

            if merged.get("status") == "closed":  # only a closure resolves a case
                audit["cases_closed"] = list(cases.on_work_order_closed(store, store.tables["work_orders"][(wo_id,)], audit) or [])
        except ImportError:
            notes.append("no case module: the linked case was not closed here")
        except Exception as e:  # noqa: BLE001 — a failing case hook must not undo the closure
            log_event("scenario.case_hook_failed", level="error", error=f"{type(e).__name__}: {str(e)[:200]}")
            notes.append("the case hook failed; see the logs")
    else:
        notes.append(f"{wo_id} already carries this update; no second audit entry written")
    batches.append(_csv(store, sc, "dma_metrics_normalize.csv", "dma_metrics"))
    return {"batches": batches, "notes": notes, "audit": audit}


# ---------- replay ----------


def _apply(store, sid: str) -> dict:
    sc = _BY_ID[sid]
    if sid == "C":
        out = _apply_c(store, sc)
    elif sid == "E":
        out = _apply_e(store, sc)
    else:
        batches = [_csv(store, sc, f, "citizen_reports" if f.startswith("citizen_reports") else "dma_metrics") for f in sc["files"]]
        out = {"batches": batches, "notes": []}
    batches = [{**b.summary(), "error": b.error, "rejections": [{k: v for k, v in r.items() if not k.startswith("_")} for r in b.rejections[:20]]} for b in out["batches"]]
    ok = bool(batches) and not any(b["error"] for b in batches) and sum(b["accepted"] for b in batches) > 0
    res = {"id": sid, "title": sc["title"], "ok": ok, "batches": batches, "notes": out["notes"], "audit": out.get("audit"),
           "accepted": sum(b["accepted"] for b in batches), "rejected": sum(b["rejected"] for b in batches),
           "errors": [b["error"] for b in batches if b["error"]]}
    return res


def replay(store, ids: list[str]) -> dict:
    """Apply scenarios in the order given. Unknown ids raise ValueError before anything changes."""
    ids = list(dict.fromkeys(i.strip().upper() for i in ids))
    bad = [i for i in ids if i not in _BY_ID]
    if bad or not ids:
        raise ValueError(f"unknown scenario {', '.join(bad) or '(none given)'}; use A-E")
    with _lock:
        results = []
        for sid in ids:
            res = _apply(store, sid)
            with store.lock:
                if res["ok"]:
                    store.scenarios_applied[sid] = {"id": sid, "applied_at": _now(), "platform_clock": store.clock()["now"],
                                                    "accepted": res["accepted"], "rejected": res["rejected"]}
                store.version += 1  # every cache (roles, queue, overview) refreshes, even when only sensors changed
            log_event("scenario.replayed", scenario=sid, ok=res["ok"], accepted=res["accepted"], rejected=res["rejected"], errors=res["errors"])
            results.append(res)
    return {"replayed": ids, "results": results, "state_version": store.version, "clock": store.clock(), "applied": sorted(store.scenarios_applied)}


def catalog(store) -> list[dict]:
    out = []
    for c in CATALOG:
        present = [f for f in c["files"] if (store.pack / "scenarios" / c["folder"] / f).is_file()]
        out.append({**{k: v for k, v in c.items() if k != "folder"}, "folder": f"scenarios/{c['folder']}", "files_present": present,
                    "applied": store.scenarios_applied.get(c["id"])})
    return out


def state(store) -> dict:
    """Scenario-owned state with each sensor's silence measured at the platform clock."""
    clock = store.clock()
    now = datetime.fromisoformat(clock["now"].replace("Z", "+00:00")) if clock["now"] else None
    sensors = []
    for s in sorted(store.sensors.values(), key=lambda s: s["sensor_id"]):
        silent = None
        if now and s.get("last_live_at"):
            silent = round((now - datetime.fromisoformat(s["last_live_at"].replace("Z", "+00:00"))).total_seconds() / 60)
        sensors.append({**s, "silent_minutes": silent})
    return {"clock": clock, "applied": sorted(store.scenarios_applied), "applied_detail": store.scenarios_applied, "global_ingest_status": store.global_ingest_status,
            "sensors": sensors, "work_order_audit": list(store.work_order_audit), "state_version": store.version}
