"""Scenario replay A-E against the real Data_Pack (memory-only store, no database).

    docker compose run --rm -e SUPABASE_URL= -e SUPABASE_SERVICE_ROLE_KEY= api pytest -q tests/test_scenarios.py
"""

import os

os.environ.pop("SUPABASE_URL", None)
os.environ.setdefault("DATA_PACK_DIR", "/data/pack")

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.main as main  # noqa: F401 — the router reads the global store from here
from app import scenarios
from app.db import Supabase
from app.routes_scenarios import router
from app.store import Store

PACK = Path(os.environ["DATA_PACK_DIR"])


@pytest.fixture(scope="module")
def store():
    s = Store(PACK, Supabase(None, None))
    s.boot()
    main.store = s
    return s


@pytest.fixture()
def api(store):
    store.reset()
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


def snapshot(store) -> dict:
    """Everything a replay can change, minus per-batch ids."""
    strip = lambda r: {k: v for k, v in r.items() if k != "batch_id"}  # noqa: E731
    return {
        "tables": {t: sorted((tuple(map(str, k)), tuple(sorted(map(str, strip(v).items())))) for k, v in rows.items()) for t, rows in store.tables.items()},
        "truth": sorted((k, v["ground_truth_tag"]) for k, v in store.truth.items()),
        "sensors": dict(store.sensors),
        "global": store.global_ingest_status,
        "audit": [{k: v for k, v in a.items() if k != "wall_time"} for a in store.work_order_audit],
        "applied": sorted(store.scenarios_applied),
    }


def rows(store, entity, **match):
    return [r for r in store.rows(entity) if all(r.get(k) == v for k, v in match.items())]


@pytest.mark.parametrize("sid", scenarios.IDS)
def test_each_scenario_applies_and_is_idempotent(api, store, sid):
    r = api.post("/api/scenarios/replay", json={"ids": [sid]}).json()
    assert r["results"][0]["ok"], r["results"][0]["errors"]
    assert r["results"][0]["rejected"] == 0
    first = snapshot(store)
    v1 = store.version
    assert api.post("/api/scenarios/replay", json={"id": sid}).json()["results"][0]["ok"]
    assert snapshot(store) == first  # same rows, same sensors, no second audit entry
    assert store.version > v1  # every replay refreshes the caches


def test_sources_are_recorded_per_scenario(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["A", "B", "D"]})
    assert {r["source"] for r in rows(store, "dma_metrics", dma_id="DMA-JTR-002", ts="2025-12-02T00:00:00Z")} == {"scenario_a"}
    assert {r["source"] for r in rows(store, "citizen_reports") if r["report_id"].startswith("RPT-B-")} == {"scenario_b"}
    assert len(rows(store, "citizen_reports")) == 5 + 10
    assert ("DMA-JTR-002", "2025-12-02T00:00:00Z", "daily") in store.truth  # ground truth stays in the validation store
    assert not any("ground_truth_tag" in r for r in store.rows("dma_metrics"))


def test_b_overlay_is_an_intraday_check(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["B"]})
    (row,) = rows(store, "dma_metrics", dma_id="DMA-DHN-003", ts="2025-12-01T18:00:00Z")
    assert row["obs_kind"] == "intraday_check" and row["data_quality_flags"] == ["ok"]


def test_b_and_c_compose_in_either_order(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["B", "C"]})
    bc = snapshot(store)
    store.reset()
    api.post("/api/scenarios/replay", json={"ids": ["C", "B"]})
    assert snapshot(store) == bc
    assert bc["applied"] == ["B", "C"]


def test_c_keeps_original_observation_times_and_sets_flags(api, store):
    before = {d: max((m for m in rows(store, "dma_metrics", dma_id=d)), key=lambda m: m["ts"]) for d in ("DMA-GUL-014", "DMA-MDP-007")}
    api.post("/api/scenarios/replay", json={"ids": ["C"]})
    for dma, flags in (("DMA-GUL-014", ["stale", "estimated"]), ("DMA-MDP-007", ["stale"])):
        (ov,) = rows(store, "dma_metrics", dma_id=dma, obs_kind="flag_overlay")
        last = before[dma]
        assert ov["ts"] == "2025-12-01T18:00:00Z" and ov["flags_applied_at"] == "2025-12-01T18:00:00Z"
        assert ov["values_observed_at"] == last["ts"] != ov["ts"]
        assert all(ov[f] == last[f] for f in ("metered_consumption_kl", "night_flow_kl_h", "inflow_kl"))
        assert ov["data_quality_flags"] == flags
        # the real observation row itself is untouched
        assert rows(store, "dma_metrics", dma_id=dma, ts=last["ts"], obs_kind=last["obs_kind"])[0]["data_quality_flags"] == last["data_quality_flags"]
    assert not rows(store, "dma_metrics", dma_id="DMA-DHN-003", obs_kind="flag_overlay")  # DHN-003 is unaffected
    assert store.global_ingest_status == "degraded"
    assert store.sensors["SNS-GUL-14A"]["feed_status"] == "stale" and store.sensors["SNS-GUL-14A"]["last_live_at"] == "2025-12-01T14:32:00Z"
    assert store.sensors["SNS-MDP-07B"]["feed_status"] == "offline"
    assert store.sensors["SNS-DHN-03"]["feed_status"] == "live"


def test_c_state_reports_silence_at_the_platform_clock(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["C"]})
    s = api.get("/api/scenarios/state").json()
    assert s["clock"]["now"] == "2025-12-01T18:00:00Z"
    silent = {x["sensor_id"]: x["silent_minutes"] for x in s["sensors"]}
    assert silent["SNS-GUL-14A"] == 208 and silent["SNS-MDP-07B"] == 475 and silent["SNS-DHN-03"] == 0


def test_e_merges_work_order_and_writes_audit(api, store):
    before = rows(store, "work_orders", wo_id="WO-8831")[0]
    assert before["status"] == "open" and before["assignee_role"] == "crew_lead_night"
    r = api.post("/api/scenarios/replay", json={"ids": ["E"]}).json()
    assert r["results"][0]["ok"]
    wo = rows(store, "work_orders", wo_id="WO-8831")[0]
    assert wo["status"] == "closed" and wo["closed_at"] == "2025-12-01T20:15:00Z" and wo["resolution_code"] == "leak_repaired"
    assert wo["assignee_role"] == "crew_lead_night" and wo["priority_hint"] == before["priority_hint"] and wo["opened_at"] == before["opened_at"]
    (a,) = store.work_order_audit
    assert a["wo_id"] == "WO-8831" and a["source"] == "scenario_e" and a["resolution_code"] == "leak_repaired"
    assert a["changes"]["status"] == {"old": "open", "new": "closed"} and "assignee_role" not in a["changes"]
    assert a["at"] >= "2025-12-01T20:15:00Z" and a["notes"].startswith("Acoustic survey")
    assert rows(store, "dma_metrics", dma_id="DMA-GUL-014", ts="2025-12-02T00:00:00Z")[0]["source"] == "scenario_e"
    assert api.get("/api/scenarios/state").json()["work_order_audit"][0]["wo_id"] == "WO-8831"


def test_e_calls_the_case_hook_when_the_module_exists(api, store, monkeypatch):
    import sys
    import types

    calls = []
    mod = types.ModuleType("app.cases")
    mod.on_work_order_closed = lambda st, wo, audit: calls.append((wo["wo_id"], wo["status"], audit["wo_id"])) or ["CASE-1"]
    monkeypatch.setitem(sys.modules, "app.cases", mod)
    monkeypatch.setattr("app.cases", mod, raising=False)
    api.post("/api/scenarios/replay", json={"ids": ["E"]})
    assert calls == [("WO-8831", "closed", "WO-8831")] and store.work_order_audit[0]["cases_closed"] == ["CASE-1"]
    api.post("/api/scenarios/replay", json={"ids": ["E"]})  # nothing changed: the hook is not called again
    assert len(calls) == 1


def test_e_with_the_real_case_module_reports_closed_cases_as_a_list(api, store):
    """The UI says "linked case closed" only for a non-empty list; an empty one must not read as a closure."""
    api.post("/api/scenarios/replay", json={"ids": ["E"]})
    (a,) = store.work_order_audit
    assert isinstance(a.get("cases_closed"), list)


def test_invalid_files_are_rejected_and_logged(api, store, tmp_path):
    pack = tmp_path / "pack"
    import shutil

    shutil.copytree(PACK, pack)
    feed = pack / "scenarios" / "scenario_c_stale_pressure" / "pressure_feed_status.json"
    upd = pack / "scenarios" / "scenario_e_case_closure" / "work_order_update.json"
    s = Store(pack, Supabase(None, None))
    s.boot()
    feed.write_text('{"global_ingest_status": "fine", "sensors": [], "dma_metric_overlay": []}')  # not in the enum
    upd.write_text("{not json")
    out = scenarios.replay(s, ["C", "E"])
    c, e = out["results"]
    assert not c["ok"] and "pressure_feed_status.schema.json" in c["errors"][0]
    assert not e["ok"] and "not valid JSON" in e["errors"][0]
    assert s.sensors == {} and s.global_ingest_status == "ok" and s.work_order_audit == []
    assert rows(s, "work_orders", wo_id="WO-8831")[0]["status"] == "open"
    assert [b for b in s.batches if b["source"] in ("scenario_c", "scenario_e") and b["rejected"]]  # visible in the Ingest Monitor
    upd.write_text('{"wo_id": "WO-0000", "status": "closed"}')
    assert "not an existing work order" in scenarios.replay(s, ["E"])["results"][0]["errors"][0]
    upd.write_text('{"wo_id": "WO-8831", "status": "done"}')  # status outside the enum
    assert not scenarios.replay(s, ["E"])["results"][0]["ok"]


def test_unknown_ids_change_nothing(api, store):
    v = store.version
    assert api.post("/api/scenarios/replay", json={"ids": ["B", "Z"]}).status_code == 422
    assert api.post("/api/scenarios/replay", json={"ids": 5}).status_code == 422
    assert store.version == v and not store.scenarios_applied


def test_reset_clears_scenario_state(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["A", "B", "C", "D", "E"]})
    assert store.sensors and store.work_order_audit and store.scenarios_applied
    store.reset()  # what POST /api/admin/reset calls
    assert store.sensors == {} and store.global_ingest_status == "ok" and store.work_order_audit == [] and store.scenarios_applied == {}
    assert rows(store, "work_orders", wo_id="WO-8831")[0]["status"] == "open"
    assert not rows(store, "dma_metrics", obs_kind="flag_overlay")


def test_catalog_lists_files_and_applied(api, store):
    api.post("/api/scenarios/replay", json={"ids": ["B"]})
    cat = api.get("/api/scenarios").json()
    assert [c["id"] for c in cat["scenarios"]] == list("ABCDE")
    b = next(c for c in cat["scenarios"] if c["id"] == "B")
    assert b["applied"] and b["files"] == b["files_present"] and len(b["files"]) == 2 and cat["demo_picks"] == ["B", "C"]
    assert not next(c for c in cat["scenarios"] if c["id"] == "A")["applied"]


def test_roles_still_run_after_every_scenario(api, store):
    """The overlay rows (flag_overlay, intraday) must not break the intelligence roles."""
    from app import roles

    api.post("/api/scenarios/replay", json={"ids": list("ABCDE")})
    out = roles.run_all(roles.build_ctx(store))
    assert {r["status"] for r in out.values()} <= {"ok", "degraded"}, {n: r["error"] for n, r in out.items()}  # degraded = a DMA flagged low-quality, not a crash
