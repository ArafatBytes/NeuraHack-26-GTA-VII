"""GET /api/queue end to end on the real Data_Pack: contract, crew plan, chaos toggles, cache latency.

    docker compose run --rm api pytest -q tests/test_queue.py
"""

import os

os.environ.pop("SUPABASE_URL", None)  # tests never touch the real database
os.environ.setdefault("DATA_PACK_DIR", "/data/pack")

import logging
import statistics
import time

import pytest
from fastapi.testclient import TestClient

from app import fusion, logs, main, scenarios
from app.db import Supabase
from app.fusion import CAP_OFFLINE, CAP_ROLE_DOWN, CAP_STALE, WEIGHTS
from app.main import app
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
GUL, MDP = "DMA-GUL-014", "DMA-MDP-007"
TOP_KEYS = {"clock", "policy_version", "model_versions", "ranker", "degraded", "weights", "items", "crew_plan", "computed_ms"}
ITEM_KEYS = {"rank", "dma_id", "name", "centroid", "priority", "priority_raw", "factors", "confidence", "confidence_band", "review_required",
             "review_reasons", "pattern", "pattern_label", "hypotheses", "next_step", "rules_fired", "disagreements", "human_decisions",
             "caveats", "frozen", "roles", "evidence_card", "crew_suggestion"}
PLAN_KEYS = {"method", "assignments", "unassigned", "crews", "excluded", "note"}


@pytest.fixture(scope="module")
def api():
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def fresh(api):
    """Every test starts from the baseline with no role disabled."""
    main.disabled_roles.clear()
    api.post("/api/admin/reset")
    yield
    main.disabled_roles.clear()


def queue(api) -> dict:
    r = api.get("/api/queue")
    assert r.status_code == 200
    return r.json()


def test_contract_keys_and_ranks(api):
    q = queue(api)
    assert set(q) == TOP_KEYS
    assert q["ranker"] == "fusion" and q["policy_version"]
    assert q["weights"] == WEIGHTS
    assert q["clock"]["now"] == "2025-12-01T16:14:00Z" and q["clock"]["basis"] == main.store.clock()["basis"]  # the event that set the clock
    assert set(q["crew_plan"]) == PLAN_KEYS
    assert q["computed_ms"] > 0
    assert q["degraded"] == {"active": False, "roles_down": [], "stale_feeds": [], "notes": []}  # all feeds live on the baseline
    items = q["items"]
    assert len(items) == 8 and [i["rank"] for i in items] == list(range(1, 9))
    assert [i["priority"] for i in items] == sorted((i["priority"] for i in items), reverse=True)
    for i in items:
        assert set(i) == ITEM_KEYS
        assert [f["key"] for f in i["factors"]] == ["risk", "impact", "urgency", "corroboration"]
        assert abs(sum(h["weight"] for h in i["hypotheses"]) - 1) < 1e-6


def test_baseline_order_and_card(api):
    items = queue(api)["items"]
    assert [i["dma_id"] for i in items[:3]] == [GUL, MDP, "DMA-JTR-002"]
    top = items[0]
    assert top["pattern"] == "physical_loss" and top["next_step"]["key"] == "acoustic_survey" and not top["review_required"]
    assert top["evidence_card"]["header"] == f"PRIORITY CASE: {GUL} | Rank #1"


def test_crew_suggestions_match_plan_and_capacity(api):
    q = queue(api)
    plan = q["crew_plan"]
    assigned = {a["dma_id"]: a for a in plan["assignments"]}
    for i in q["items"]:
        s = i["crew_suggestion"]
        if i["dma_id"] in assigned:
            a = assigned[i["dma_id"]]
            assert s == {k: a[k] for k in ("crew_id", "crew_name", "job_no", "reason")}
        else:
            assert s is None
    for c in plan["crews"]:
        assert c["assigned"] <= c["capacity"]
        assert c["assigned"] == sum(a["crew_id"] == c["crew_id"] for a in plan["assignments"])
    top = q["items"][0]
    assert top["next_step"]["crew_type"] == "acoustic_survey"
    assert top["crew_suggestion"]["crew_id"] == "CREW-N1" and top["crew_suggestion"]["job_no"] == 1
    # an item that needs no crew, or needs a human first, never gets one
    assert all(i["crew_suggestion"] is None for i in q["items"] if i["review_required"] or not i["next_step"]["crew_type"])


def test_disabling_temporal_switches_to_fallback_ranker(api):
    r = api.post("/api/admin/roles/temporal/disable")
    assert r.status_code == 200 and next(x for x in r.json() if x["role"] == "temporal")["disabled"]
    q = queue(api)
    assert q["ranker"] == "fallback" and "temporal" in q["degraded"]["roles_down"]
    assert all(i["review_required"] and i["confidence"] <= 0.40 for i in q["items"])
    assert all(i["crew_suggestion"] is None for i in q["items"]) and not q["crew_plan"]["assignments"]
    assert api.get("/api/health").json()["ranker"] == "fallback"
    api.post("/api/admin/roles/temporal/enable")
    q = queue(api)
    assert q["ranker"] == "fusion" and q["items"][0]["dma_id"] == GUL and q["items"][0]["crew_suggestion"]


def test_disabling_reports_fires_f8_and_caps_confidence(api):
    api.post("/api/admin/roles/reports/disable")
    q = queue(api)
    assert q["ranker"] == "fusion" and q["degraded"]["roles_down"] == ["reports"]
    for i in q["items"]:
        assert "F8" in [r["id"] for r in i["rules_fired"]]
        assert i["confidence"] <= CAP_ROLE_DOWN + 1e-9 and i["review_required"]
    assert not q["crew_plan"]["assignments"]  # review-required rows get no crew suggestion
    api.post("/api/admin/roles/reports/enable")
    q = queue(api)
    assert not q["degraded"]["roles_down"]
    assert all("F8" not in [r["id"] for r in i["rules_fired"]] for i in q["items"])
    assert q["items"][0]["confidence"] > CAP_ROLE_DOWN


def test_role_admin_validates_names(api):
    assert api.post("/api/admin/roles/nope/disable").status_code == 404
    assert api.post("/api/admin/roles/nope/enable").status_code == 404
    roles = api.get("/api/admin/roles").json()
    assert [r["role"] for r in roles] == ["temporal", "hydraulic", "reports", "impact"] and not any(r["disabled"] for r in roles)


def test_cached_queue_is_fast_and_stable(api):
    first = queue(api)
    times = []
    for _ in range(50):
        t0 = time.perf_counter()
        r = api.get("/api/queue")
        times.append((time.perf_counter() - t0) * 1000)
        assert r.status_code == 200
    assert statistics.median(times) < 20, f"median {statistics.median(times):.1f} ms"
    assert r.json() == first  # served from the cache: the same computation, not a recompute


def test_queue_recomputes_when_data_changes(api):
    before = main.queue()
    assert main.queue() is before
    api.post("/api/admin/reset")  # state version moves
    assert main.queue() is not before


def test_single_item_and_unknown_dma(api):
    r = api.get(f"/api/queue/{MDP}")
    assert r.status_code == 200
    body = r.json()
    assert body["item"]["dma_id"] == MDP and body["item"]["rank"] == 2 and body["ranker"] == "fusion"
    assert api.get("/api/queue/DMA-NOPE-000").status_code == 404


def test_health_reports_policy_version(api, monkeypatch):
    h = api.get("/api/health").json()
    assert h["policy_version"] == queue(api)["policy_version"] and h["ranker"] == "fusion" and h["phase"] == main.PHASE
    assert h["global_ingest_status"] == "ok"

    def broken() -> dict:
        raise RuntimeError("injected")

    monkeypatch.setattr(main, "queue", broken)  # the container health check must survive a broken ranking
    r = api.get("/api/health")
    assert r.status_code == 200 and r.json()["ranker"] == "unavailable" and r.json()["status"] == "degraded"


def test_fusion_exception_falls_back_to_the_fallback_ranker(api, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("injected")

    monkeypatch.setattr(fusion, "_fuse_dma", boom)
    api.post("/api/admin/reset")  # new state version, so the queue is rebuilt with the broken fusion
    q = queue(api)
    assert q["ranker"] == "fallback" and "fusion failed (RuntimeError)" in q["degraded"]["notes"][0]
    assert all(i["review_required"] and i["confidence"] <= 0.40 and i["crew_suggestion"] is None for i in q["items"])
    assert any(e["event"] == "fusion.failed" for e in logs.recent(80))


def test_crew_planner_failure_keeps_the_ranked_queue(api, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("injected")

    monkeypatch.setattr(main.crews_mod, "plan", boom)
    api.post("/api/admin/reset")
    q = queue(api)
    assert q["ranker"] == "fusion" and [i["dma_id"] for i in q["items"][:2]] == [GUL, MDP]
    assert q["crew_plan"]["assignments"] == [] and "unavailable" in q["crew_plan"]["note"] and set(q["crew_plan"]) == PLAN_KEYS
    assert all(i["crew_suggestion"] is None for i in q["items"])
    assert any(e["event"] == "crews.failed" for e in logs.recent(80))


def test_a_new_store_never_reads_the_old_stores_cache(api):
    """A new Store counts its version from 0 again (a restart, or a test swapping main.store): same number, different data."""
    old = main.store
    before = main.queue()
    s = Store(old.pack, Supabase(None, None))
    s.boot()
    s.version = old.version
    main.store = s
    try:
        assert main.queue() is not before and main.intelligence()["state_version"] == s.version
    finally:
        main.store = old


def test_scenario_c_degrades_the_queue_and_health(api):
    scenarios.replay(main.store, ["C"])
    q = queue(api)
    d = q["degraded"]
    assert d["active"] and d["notes"][0].startswith("Ingest status reported by the pressure feed-status file: degraded")
    assert {(f["dma_id"], f["feed_status"]) for f in d["stale_feeds"]} == {(GUL, "stale"), (MDP, "offline")}
    items = {i["dma_id"]: i for i in q["items"]}
    gul, mdp, dhn = items[GUL], items[MDP], items["DMA-DHN-003"]
    assert gul["confidence"] <= CAP_STALE and gul["frozen"]["since"] == "2025-12-01T14:32:00Z"  # the sensor's last live time, not the flag time
    # the flag-only overlay carries the 1 Dec daily values forward: the caveat names when they were observed, not when the flags came
    assert "values last observed 2025-12-01T00:00:00Z, flags applied 18:00 UTC" in gul["evidence_card"]["caveat"]
    assert mdp["confidence"] <= CAP_OFFLINE and mdp["review_required"] and mdp["frozen"]["is_frozen"]
    assert gul["crew_suggestion"] is None and mdp["crew_suggestion"] is None and not q["crew_plan"]["assignments"]
    assert not dhn["frozen"]["is_frozen"] and "F6" not in [r["id"] for r in dhn["rules_fired"]]  # DHN-003's feed is live
    assert all(i["confidence_band"] != "high" for i in q["items"] if i["frozen"]["is_frozen"])
    assert api.get("/api/health").json()["global_ingest_status"] == "degraded"
    api.post("/api/admin/reset")
    assert not queue(api)["degraded"]["active"]


def test_recompute_logs_queue_and_decisions(api):
    api.post("/api/admin/reset")  # moves the state version, so the next call recomputes
    main.queue()
    events = logs.recent(40)
    summary = next(e for e in events if e["event"] == "fusion.queue")
    assert summary["ranker"] == "fusion" and len(summary["top3"]) == 3 and "review_count" in summary
    decisions = [e for e in events if e["event"] == "fusion.decision"]
    assert {d["dma_id"] for d in decisions} >= {GUL, MDP}
    assert next(d for d in decisions if d["dma_id"] == GUL)["rules"] == ["F1"]
