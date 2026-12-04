"""Crew optimizer (app/crews.py): hand-built queues and the real crews.csv.

Run inside the API container:
    docker compose run --rm api pytest -q tests/test_crews.py
"""

import logging
import time
from pathlib import Path

import pytest

from app.crews import MIN_CONFIDENCE, NOTE, plan
from app.db import Supabase
from app.roles import build_ctx
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
CLOCK = "2025-12-01T16:14:00Z"


def crew(cid, ctype, status="available", zone="GUL", jobs=2, start="2025-12-01T16:00:00Z", end="2025-12-02T02:00:00Z"):
    return {"crew_id": cid, "crew_name": f"Crew {cid}", "crew_type": ctype, "status": status, "base_zone_code": zone,
            "max_jobs_per_shift": jobs, "shift_start": start, "shift_end": end}


def item(rank, dma, priority, ctype="acoustic_survey", confidence=0.8, review=False, frozen=False, reasons=()):
    return {"rank": rank, "dma_id": f"DMA-{dma}", "priority": priority, "confidence": confidence,
            "review_required": review, "review_reasons": list(reasons),
            "frozen": {"is_frozen": frozen, "since": None, "reason": "pressure feed stale" if frozen else None},
            "next_step": {"key": ctype or "monitor", "crew_type": ctype}}


def boot() -> Store:
    s = Store(Path("/data/pack"), Supabase(None, None))
    s.boot()
    return s


@pytest.fixture(scope="module")
def ctx():
    return build_ctx(boot())


def assert_invariants(p, items, crews, clock=CLOCK):
    by_id = {c["crew_id"]: c for c in crews}
    types = {i["dma_id"]: i["next_step"]["crew_type"] for i in items}
    per_crew: dict[str, int] = {}
    for a in p["assignments"]:
        c = by_id[a["crew_id"]]
        assert c["status"] == "available"
        assert c["shift_start"] <= clock < c["shift_end"]
        assert c["crew_type"] == types[a["dma_id"]]
        per_crew[a["crew_id"]] = per_crew.get(a["crew_id"], 0) + 1
    for cid, n in per_crew.items():
        assert n <= int(by_id[cid]["max_jobs_per_shift"])
        assert sorted(a["job_no"] for a in p["assignments"] if a["crew_id"] == cid) == list(range(1, n + 1))
    assert {r["crew_id"]: r["assigned"] for r in p["crews"] if r["assigned"]} == per_crew
    assert len({a["dma_id"] for a in p["assignments"]}) == len(p["assignments"])  # one crew per item
    assert not {a["dma_id"] for a in p["assignments"]} & {e["dma_id"] for e in p["excluded"]}


def test_empty_inputs():
    p = plan([], [], CLOCK)
    assert p["assignments"] == p["unassigned"] == p["crews"] == p["excluded"] == [] and p["note"] == NOTE
    assert plan([], [crew("C1", "acoustic_survey")], CLOCK)["crews"][0]["assigned"] == 0
    p = plan([item(1, "GUL-014", 0.8)], [], CLOCK)
    assert p["assignments"] == [] and "no acoustic_survey crew in the roster" in p["unassigned"][0]["reason"]


def test_highest_priority_gets_job_1_even_if_listed_last():
    items = [item(2, "JTR-002", 0.6), item(1, "GUL-014", 0.9)]
    p = plan(items, [crew("C1", "acoustic_survey")], CLOCK)
    got = {a["dma_id"]: (a["job_no"], a["cost"]) for a in p["assignments"]}
    # cost = (1 - priority) + 0.10 if zones differ + 0.05 x (job - 1)
    assert got == {"DMA-GUL-014": (1, pytest.approx(0.1)), "DMA-JTR-002": (2, pytest.approx(0.55))}
    assert_invariants(p, items, [crew("C1", "acoustic_survey")])


def test_scarce_slots_go_to_highest_priority_not_first_listed():
    items = [item(3, "AAA-001", 0.2), item(1, "BBB-001", 0.9), item(2, "CCC-001", 0.5)]
    p = plan(items, [crew("C1", "acoustic_survey", jobs=1)], CLOCK)
    assert [a["dma_id"] for a in p["assignments"]] == ["DMA-BBB-001"]
    assert [u["dma_id"] for u in p["unassigned"]] == ["DMA-CCC-001", "DMA-AAA-001"]
    assert all("C1 is full (1/1 jobs: DMA-BBB-001 #1)" in u["reason"] for u in p["unassigned"])


def test_zone_penalty_prefers_the_local_crew():
    crews = [crew("C-FAR", "acoustic_survey", zone="DHN", jobs=1), crew("C-NEAR", "acoustic_survey", zone="GUL", jobs=1)]
    p = plan([item(1, "GUL-014", 0.8)], crews, CLOCK)
    a = p["assignments"][0]
    assert a["crew_id"] == "C-NEAR" and a["cost"] == pytest.approx(0.2) and "matches GUL" in a["reason"]
    far = plan([item(1, "JTR-002", 0.8)], [crew("C-FAR", "acoustic_survey", zone="DHN", jobs=1)], CLOCK)["assignments"][0]
    assert far["cost"] == pytest.approx(0.3) and "differs from JTR" in far["reason"]


def test_zone_tradeoff_reason_names_the_jobs_it_lost_to():
    """A local item within 0.10 priority beats a far one for the last slot; the reason must say who, not claim rank."""
    p = plan([item(1, "DHN-003", 0.85), item(2, "GUL-014", 0.80)], [crew("C1", "acoustic_survey", jobs=1)], CLOCK)
    assert [a["dma_id"] for a in p["assignments"]] == ["DMA-GUL-014"]
    assert "C1 is full (1/1 jobs: DMA-GUL-014 #2)" in p["unassigned"][0]["reason"]


def test_job_step_spreads_work_across_equal_crews():
    """Two local crews, two items: a second job costs +0.05, so each crew takes one."""
    crews = [crew("C1", "acoustic_survey"), crew("C2", "acoustic_survey")]
    p = plan([item(1, "GUL-014", 0.9), item(2, "GUL-015", 0.8)], crews, CLOCK)
    assert {a["crew_id"] for a in p["assignments"]} == {"C1", "C2"} and {a["job_no"] for a in p["assignments"]} == {1}


def test_type_mismatch_never_assigned():
    items = [item(1, "GUL-014", 0.9, "acoustic_survey"), item(2, "MDP-007", 0.8, "pressure_survey")]
    p = plan(items, [crew("C1", "excavation_repair"), crew("C2", "meter_audit")], CLOCK)
    assert p["assignments"] == []
    assert {u["dma_id"]: u["needs"] for u in p["unassigned"]} == {"DMA-GUL-014": "acoustic_survey", "DMA-MDP-007": "pressure_survey"}
    # a pressure item must not consume the acoustic slot even though it is higher priority
    p = plan([item(1, "MDP-007", 0.95, "pressure_survey"), item(2, "GUL-014", 0.4)], [crew("C1", "acoustic_survey")], CLOCK)
    assert [a["dma_id"] for a in p["assignments"]] == ["DMA-GUL-014"]


def test_busy_and_off_shift_crews_never_assigned():
    crews = [crew("BUSY", "acoustic_survey", status="busy"),
             crew("OFF", "acoustic_survey", status="off_shift", start="2025-12-01T02:00:00Z", end="2025-12-01T12:00:00Z"),
             crew("MARKED", "acoustic_survey", status="off_shift"),  # window covers the clock, status says off
             crew("EARLY", "acoustic_survey", start="2025-12-01T17:00:00Z", end="2025-12-02T03:00:00Z"),  # available, shift not started
             crew("ENDED", "acoustic_survey", start="2025-12-01T06:00:00Z", end="2025-12-01T16:14:00Z")]  # end is exclusive
    p = plan([item(1, "GUL-014", 0.9)], crews, CLOCK)
    assert p["assignments"] == []
    reason = p["unassigned"][0]["reason"]
    assert "BUSY is busy" in reason
    assert "OFF starts 2025-12-02T02:00:00Z (assuming the daily shift repeats)" in reason
    assert "MARKED is marked off_shift in the roster" in reason
    assert "EARLY starts 2025-12-01T17:00:00Z;" in reason  # a rostered start is a fact, not an assumption
    assert "ENDED starts 2025-12-02T06:00:00Z" in reason
    assert {r["crew_id"]: r["on_shift"] for r in p["crews"]} == {"BUSY": True, "OFF": False, "MARKED": True, "EARLY": False, "ENDED": False}


def test_exclusions_carry_reasons():
    items = [
        item(1, "AAA-001", 0.9, review=True, reasons=["reports without metric support"]),
        item(2, "BBB-001", 0.9, confidence=MIN_CONFIDENCE - 0.01),
        item(3, "CCC-001", 0.9, frozen=True),
        item(4, "DDD-001", 0.9, ctype=None),
        item(5, "EEE-001", 0.9, confidence=MIN_CONFIDENCE),  # exactly at the floor is eligible
    ]
    p = plan(items, [crew("C1", "acoustic_survey")], CLOCK)
    ex = {e["dma_id"]: e["reason"] for e in p["excluded"]}
    assert ex["DMA-AAA-001"] == "review required: reports without metric support"
    assert "below 0.50" in ex["DMA-BBB-001"]
    assert "pressure feed stale" in ex["DMA-CCC-001"]
    assert ex["DMA-DDD-001"] == "next step 'monitor' needs no crew"
    assert [a["dma_id"] for a in p["assignments"]] == ["DMA-EEE-001"]
    assert len(p["excluded"]) == 4 and not p["unassigned"]


def test_missing_or_nan_numbers_never_get_a_crew():
    nan = float("nan")
    items = [item(1, "AAA-001", nan), item(2, "BBB-001", 0.9, confidence=nan), item(3, "CCC-001", 0.9, confidence=None),
             {**item(4, "DDD-001", 0.9), "next_step": None}, item(5, "GUL-001", 0.6)]
    bare = {k: v for k, v in crew("C1", "acoustic_survey").items() if k not in ("base_zone_code", "max_jobs_per_shift")}
    p = plan(items, [bare], CLOCK)
    ex = {e["dma_id"]: e["reason"] for e in p["excluded"]}
    assert ex == {"DMA-AAA-001": "priority not computed: human review first",
                  "DMA-BBB-001": "confidence not available: human review first",
                  "DMA-CCC-001": "confidence not available: human review first",
                  "DMA-DDD-001": "no next step recorded"}
    a = p["assignments"][0]  # optional roster fields: capacity falls to the schema minimum, unknown base zone pays travel
    assert (a["dma_id"], a["cost"]) == ("DMA-GUL-001", pytest.approx(0.5)) and "base zone unknown" in a["reason"]
    assert p["crews"][0]["capacity"] == 1


def test_no_clock_means_no_crew_on_shift():
    p = plan([item(1, "GUL-014", 0.9)], [crew("C1", "acoustic_survey")], None)
    assert p["assignments"] == [] and not p["crews"][0]["on_shift"]
    assert "no platform clock yet" in p["unassigned"][0]["reason"]


def test_ties_go_to_the_higher_rank():
    """0.9 far and 0.8 local cost the same; float noise alone would hand the slot to rank 2."""
    p = plan([item(1, "DHN-003", 0.9), item(2, "GUL-014", 0.8)], [crew("C1", "acoustic_survey", jobs=1)], CLOCK)
    assert [a["dma_id"] for a in p["assignments"]] == ["DMA-DHN-003"]
    items = [item(1, "BBB-001", 0.7), item(2, "AAA-001", 0.7), item(3, "CCC-001", 0.7)]
    crews = [crew("C2", "acoustic_survey", jobs=1), crew("C1", "acoustic_survey", jobs=1)]
    first = plan(items, crews, CLOCK)
    for perm in (items[::-1], items[1:] + items[:1]):
        assert plan(perm, crews[::-1], CLOCK) == first
    assert [a["dma_id"] for a in first["assignments"]] == ["DMA-BBB-001", "DMA-AAA-001"]


def test_real_crews_baseline(ctx):
    """On the store's own clock: CREW-N1 takes two acoustic jobs, the third waits for CREW-D1."""
    assert ctx.clock == CLOCK
    items = [item(1, "GUL-014", 0.81), item(2, "MDP-007", 0.74, "pressure_survey"),
             item(3, "JTR-002", 0.60), item(4, "DHN-003", 0.30), item(5, "UTT-011", 0.1, None)]
    p = plan(items, ctx.crews, ctx.clock)
    assert_invariants(p, items, ctx.crews)
    assert set(p) == {"method", "assignments", "unassigned", "crews", "excluded", "note"}
    assert all(set(a) == {"crew_id", "crew_name", "crew_type", "dma_id", "rank", "job_no", "cost", "reason"} for a in p["assignments"])
    assert all(set(u) == {"dma_id", "rank", "needs", "reason"} for u in p["unassigned"])
    assert all(set(e) == {"dma_id", "reason"} for e in p["excluded"])
    assert all(set(r) == {"crew_id", "crew_name", "crew_type", "status", "on_shift", "shift_start", "shift_end", "capacity", "assigned"}
               for r in p["crews"])
    n1 = [a for a in p["assignments"] if a["crew_id"] == "CREW-N1"]
    assert [(a["dma_id"], a["job_no"]) for a in n1] == [("DMA-GUL-014", 1), ("DMA-JTR-002", 2)]
    assert n1[0]["crew_name"] == "Night Acoustic Crew 1"
    reason = next(u["reason"] for u in p["unassigned"] if u["dma_id"] == "DMA-DHN-003")
    assert "CREW-N1 is full (2/2 jobs: DMA-GUL-014 #1, DMA-JTR-002 #3)" in reason
    assert "CREW-D1 starts 2025-12-02T02:00:00Z (assuming the daily shift repeats)" in reason
    mdp = next(u for u in p["unassigned"] if u["dma_id"] == "DMA-MDP-007")
    assert mdp["needs"] == "pressure_survey" and "CREW-D2 starts 2025-12-02T02:00:00Z" in mdp["reason"]
    by_id = {r["crew_id"]: r for r in p["crews"]}
    assert (by_id["CREW-N1"]["on_shift"], by_id["CREW-N1"]["assigned"], by_id["CREW-N1"]["capacity"]) == (True, 2, 2)
    assert by_id["CREW-N2"]["status"] == "busy" and by_id["CREW-D1"]["on_shift"] is False
    assert [e["dma_id"] for e in p["excluded"]] == ["DMA-UTT-011"]


def test_real_crews_third_acoustic_item_unassigned(ctx):
    items = [item(i, f"X{i}-00{i}", 0.9 - i / 10) for i in (1, 2, 3)]
    p = plan(items, ctx.crews, ctx.clock)
    top = next(a for a in p["assignments"] if a["dma_id"] == "DMA-X1-001")
    assert (top["crew_id"], top["job_no"]) == ("CREW-N1", 1)
    assert [u["rank"] for u in p["unassigned"]] == [3]
    assert "CREW-D1 starts 2025-12-02T02:00:00Z" in p["unassigned"][0]["reason"]


def test_scenario_d_clock_is_past_the_roster():
    """Scenario D moves the clock to Dec 3; the Dec 1 roster puts nobody on shift and says why."""
    s = boot()
    s.ingest_bytes("dma_metrics", Path("/data/pack/scenarios/scenario_d_combined_stress/dma_metrics_overlay.csv").read_bytes(),
                   filename="d.csv", source="scenario_d")
    c = build_ctx(s)
    assert c.clock == "2025-12-03T00:00:00Z"
    p = plan([item(1, "MDP-007", 0.85)], c.crews, c.clock)
    assert p["assignments"] == [] and not any(r["on_shift"] for r in p["crews"])
    reason = p["unassigned"][0]["reason"]
    assert "CREW-D1 starts 2025-12-03T02:00:00Z (assuming the daily shift repeats)" in reason
    assert "CREW-N1: its rostered shift ended 2025-12-02T02:00:00Z; the roster has no status for the current shift" in reason


def test_reasons_cite_priority_rank_type_and_zone():
    a = plan([item(4, "GUL-014", 0.77)], [crew("C1", "acoustic_survey")], CLOCK)["assignments"][0]
    for part in ("priority 0.77", "rank #4", "crew type acoustic_survey matches", "base zone GUL matches GUL", "job 1 of 2"):
        assert part in a["reason"]


def test_fast_and_pure():
    items = [item(i, f"Z{i % 9}-{i:03d}", 1 - i / 100) for i in range(1, 40)]
    crews = [crew(f"C{n}", "acoustic_survey", zone=f"Z{n}", jobs=3) for n in range(8)]
    snapshot = repr((items, crews))
    t = time.perf_counter()
    p = plan(items, crews, CLOCK)
    assert time.perf_counter() - t < 0.1
    assert repr((items, crews)) == snapshot and len(p["assignments"]) == 24 and len(p["unassigned"]) == 15
    assert_invariants(p, items, crews)
