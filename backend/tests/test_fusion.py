"""Fusion policy layer on the organizers' real Data_Pack: baseline, scenarios A-E, role outages, fallback.

Run inside the API container (the Data_Pack is mounted at /data/pack):
    docker compose run --rm api pytest -q tests/test_fusion.py
"""

import copy
import dataclasses
import json
import logging
import re
from pathlib import Path

import pytest

from app import fusion
from app.db import Supabase
from app.roles import build_ctx, run_all
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
PACK = Path("/data/pack")
SCEN = PACK / "scenarios"
GUL, MDP, DHN, JTR, UTT = "DMA-GUL-014", "DMA-MDP-007", "DMA-DHN-003", "DMA-JTR-002", "DMA-UTT-011"
BANNED = re.compile(r"theft|illegal|fraud|proof|confirmed leak|dispatched", re.I)
ITEM_KEYS = {"rank", "dma_id", "name", "centroid", "priority", "priority_raw", "factors", "confidence", "confidence_band", "review_required",
             "review_reasons", "pattern", "pattern_label", "hypotheses", "next_step", "rules_fired", "disagreements", "human_decisions",
             "caveats", "frozen", "roles", "evidence_card"}  # crew_suggestion is added by the integrator
QUEUE_KEYS = {"clock", "policy_version", "model_versions", "ranker", "degraded", "weights", "items"}  # crew_plan, computed_ms likewise


def store(*overlays: tuple[str, str]) -> Store:
    s = Store(PACK, Supabase(None, None))
    s.boot()
    for entity, rel in overlays:
        s.ingest_bytes(entity, (SCEN / rel).read_bytes(), filename=rel, source=rel[:10])
    return s


def run(s: Store, *, sensors=None, disabled=frozenset(), ctx_edit=None):
    ctx = build_ctx(s)
    if sensors is not None:
        ctx = dataclasses.replace(ctx, sensors=sensors)
    if ctx_edit:
        ctx = ctx_edit(ctx)
    roles = run_all(ctx, disabled)
    return ctx, roles, fusion.build_queue(ctx, roles)


def by_dma(q: dict) -> dict:
    return {i["dma_id"]: i for i in q["items"]}


def rule_ids(item: dict) -> list[str]:
    return [r["id"] for r in item["rules_fired"]]


@pytest.fixture(scope="module")
def base():
    return run(store())


@pytest.fixture(scope="module")
def feeds():
    return json.loads((SCEN / "scenario_c_stale_pressure/pressure_feed_status.json").read_text())["sensors"]


# ---------- contract and invariants ----------

def test_contract_keys_and_invariants(base):
    ctx, roles, q = base
    assert set(q) == QUEUE_KEYS and q["policy_version"] == "fusion-1.0" and q["ranker"] == "fusion"
    assert q["weights"] == {"risk": 0.40, "impact": 0.25, "urgency": 0.20, "corroboration": 0.15} and abs(sum(q["weights"].values()) - 1) < 1e-9
    assert q["model_versions"] == {n: roles[n]["version"] for n in fusion.ROLES}
    assert q["clock"]["now"] == ctx.clock == "2025-12-01T16:14:00Z" and "BST" in q["clock"]["local"]
    assert q["degraded"] == {"active": False, "roles_down": [], "stale_feeds": [], "notes": []}
    items = q["items"]
    assert [i["rank"] for i in items] == list(range(1, 9)) and {i["dma_id"] for i in items} == {d["dma_id"] for d in ctx.dmas}
    pri = [(-i["priority"], -i["factors"][1]["value"], i["dma_id"]) for i in items]
    assert pri == sorted(pri)  # priority desc, ties by impact, then dma_id
    for i in items:
        assert set(i) == ITEM_KEYS
        assert [f["key"] for f in i["factors"]] == ["risk", "impact", "urgency", "corroboration"]
        for f in i["factors"]:
            assert 0 <= f["value"] <= 1 and f["weight"] == q["weights"][f["key"]] and f["why"]
            assert abs(f["contribution"] - f["weight"] * f["value"]) < 0.001
        assert abs(sum(f["contribution"] for f in i["factors"]) - i["priority_raw"]) < 0.002
        assert abs(i["priority"] - i["priority_raw"] * (0.6 + 0.4 * i["confidence"])) < 0.002
        hyp = i["hypotheses"]
        assert {h["key"] for h in hyp} == set(fusion.HYPOTHESES) and abs(sum(h["weight"] for h in hyp) - 1) < 1e-9
        assert [h["weight"] for h in hyp] == sorted((h["weight"] for h in hyp), reverse=True) and hyp[0]["key"] == i["pattern"]
        assert i["confidence_band"] == ("high" if i["confidence"] >= 0.75 else "medium" if i["confidence"] >= 0.5 else "low")
        assert i["review_required"] == bool(i["review_reasons"])
        step = i["next_step"]
        assert step["key"] in fusion.NEXT_STEPS and step["label"] == fusion.NEXT_STEPS[step["key"]][0] and step["why"]
        assert step["crew_type"] in (None, fusion.NEXT_STEPS[step["key"]][1])
        assert set(i["roles"]) == set(fusion.ROLES) and set(i["frozen"]) == {"is_frozen", "since", "reason"}
        assert set(i["evidence_card"]) == {"header", "pattern", "evidence", "impact", "next_step", "caveat"}
        assert i["evidence_card"]["header"] == f"PRIORITY CASE: {i['dma_id']} | Rank #{i['rank']}"
        for r in i["rules_fired"]:
            assert set(r) == {"id", "name", "effect", "detail"} and r["detail"]
        if i["next_step"]["key"] != "monitor" or i["review_required"]:
            assert i["human_decisions"], i["dma_id"]
        # each factor comes from where the spec says: loss hypotheses, the impact role's impact and urgency, 3 signal roles
        w = {h["key"]: h["weight"] for h in hyp}
        imp = roles["impact"]["dmas"][i["dma_id"]]["details"]
        f = {x["key"]: x["value"] for x in i["factors"]}
        assert f["risk"] == pytest.approx(w["physical_loss"] + w["demand_plus_loss"], abs=0.003), i["dma_id"]
        assert f["impact"] == imp["impact"] and f["urgency"] == imp["components"]["urgency"]
        assert round(f["corroboration"] * 3, 2) in (0, 1, 2, 3)
        if not roles["reports"]["dmas"][i["dma_id"]]["details"]["raw"]:  # nobody to call back
            assert "reporter" not in i["next_step"]["why"] and not any("reporter" in d for d in i["human_decisions"]), i["dma_id"]
    json.dumps(q, allow_nan=False)
    assert not BANNED.search(json.dumps(q)), BANNED.search(json.dumps(q))


def test_impact_never_votes_on_the_hypothesis(base):
    ctx, roles, q = base
    louder = copy.deepcopy(roles)
    for env in louder["impact"]["dmas"].values():
        env["score"], env["confidence"], env["details"]["impact"] = 1.0, 1.0, 1.0
    after = by_dma(fusion.build_queue(ctx, louder))
    for i in q["items"]:
        a = after[i["dma_id"]]
        assert a["hypotheses"] == i["hypotheses"] and a["confidence"] == i["confidence"] and a["pattern"] == i["pattern"]
        assert a["factors"][1]["value"] == 1.0  # it does move the impact factor, which is its job


def test_f1_boost_is_what_lifts_gul_by_its_stated_amount(base, monkeypatch):
    ctx, roles, q = base
    monkeypatch.setattr(fusion, "F1_BOOST", 0.0)
    unboosted = by_dma(fusion.build_queue(ctx, roles))[GUL]["confidence"]
    assert by_dma(q)[GUL]["confidence"] == pytest.approx(unboosted + 0.10, abs=0.001)


def test_robust_to_empty_inputs_and_a_missing_clock(base):
    ctx, roles, _ = base
    empty = dataclasses.replace(ctx, dmas=[])
    q = fusion.build_queue(empty, run_all(empty))
    assert q["ranker"] == "fusion" and q["items"] == []
    no_clock = dataclasses.replace(ctx, clock=None, now=None)
    q = fusion.build_queue(no_clock, run_all(no_clock))
    assert q["ranker"] == "fusion" and len(q["items"]) == 8 and q["clock"]["local"] is None  # no fusion failure, no fallback
    json.dumps(q, allow_nan=False)


def test_a_dma_with_no_metrics_is_not_called_normal():
    new = {"dma_id": "DMA-NEW-001", "name": "New area", "zone_code": "NEW", "centroid_lat": 23.75, "centroid_lon": 90.40, "population_est": None, "pipe_km_est": None}
    _, _, q = run(store(), ctx_edit=lambda c: dataclasses.replace(c, dmas=sorted([*c.dmas, new], key=lambda d: d["dma_id"])))
    item = by_dma(q)["DMA-NEW-001"]
    assert item["pattern_label"] == "No usable flow metrics" and item["evidence_card"]["evidence"] == "No flow metrics on record"
    assert "F9" in rule_ids(item) and item["confidence_band"] == "low" and item["review_required"] and item["human_decisions"]


def test_confidence_never_exceeds_the_cap_of_any_rule_that_fired(base, feeds):
    caps = {"F6": 0.60, "F7": 0.45, "F8": 0.60}
    queues = [base[2], run(store(), sensors=feeds)[2], run(store(), disabled={"reports"})[2], run(store(), disabled={"impact"})[2]]
    seen = set()
    for q in queues:
        for i in q["items"]:
            assert i["confidence"] <= 0.95 and (i["confidence"] <= 0.70 or i["pattern"] != "normal")
            for rid in rule_ids(i):
                if rid in caps:
                    seen.add(rid)
                    assert i["confidence"] <= caps[rid], (i["dma_id"], rid, i["confidence"])
    assert seen == set(caps)


# ---------- baseline ----------

def test_baseline_gul_and_mdp_lead_with_the_briefs_example_card(base):
    _, _, q = base
    top, items = q["items"], by_dma(q)
    assert [i["dma_id"] for i in top[:2]] == [GUL, MDP]
    gul = items[GUL]
    assert gul["pattern"] == "physical_loss" and gul["confidence_band"] == "high" and not gul["review_required"]
    assert gul["next_step"]["key"] == "acoustic_survey" and gul["next_step"]["crew_type"] == "acoustic_survey"
    assert "F1" in rule_ids(gul) and "corroborated by" in next(r for r in gul["rules_fired"] if r["id"] == "F1")["detail"]
    card = gul["evidence_card"]
    assert "+18% vs 28d baseline" in card["evidence"] and "3 reports in 6h (1.3 independent)" in card["evidence"] and "WO-8831 open 13d" in card["evidence"]
    assert "Excess loss ~37 kL/day" in card["impact"] and "clinic 147 m" in card["impact"]
    assert card["next_step"] == "Acoustic crew - verify before excavation" and card["caveat"] == "None: all feeds live"
    assert not gul["frozen"]["is_frozen"] and gul["disagreements"] == [] and len(gul["human_decisions"]) >= 2
    assert [f["value"] for f in gul["factors"]][3] == 1.0 and "temporal, hydraulic, reports" in gul["factors"][3]["why"]


def test_baseline_mdp_is_demand_plus_loss_with_a_two_cause_narrative(base):
    mdp = by_dma(base[2])[MDP]
    assert mdp["pattern"] == "demand_plus_loss" and mdp["next_step"]["key"] == "acoustic_survey"
    f5 = next(r for r in mdp["rules_fired"] if r["id"] == "F5")
    shares = [int(x) for x in re.findall(r"about (\d+)%", f5["detail"])]
    assert len(shares) == 2 and sum(shares) in (99, 100, 101) and shares[0] < shares[1]  # most of the extra water is loss
    assert "higher metered demand" in f5["detail"] and "unmetered" in f5["detail"] and "kL/day" in f5["detail"]
    assert f5["detail"].split(". ", 1)[1] in mdp["next_step"]["why"]
    assert "demand" in mdp["evidence_card"]["evidence"] and "loss" in mdp["evidence_card"]["evidence"]


def test_baseline_jtr_outranks_quiet_dmas_but_needs_review(base):
    items = by_dma(base[2])
    jtr, quiet = items[JTR], [items[d] for d in ("DMA-UTT-011", "DMA-BRD-005", "DMA-MOT-012", "DMA-MDP-019")]
    assert jtr["rank"] == 3 and all(jtr["priority"] > i["priority"] for i in quiet)
    assert jtr["review_required"] and jtr["confidence_band"] == "low" and "F11" in rule_ids(jtr)
    assert jtr["next_step"]["key"] == "remote_verify" and jtr["next_step"]["crew_type"] is None
    assert any("WO-9155" in d and "within baseline" in d for d in jtr["disagreements"])
    assert "hospital 143 m" in jtr["evidence_card"]["impact"] and "No pressure sensor" in jtr["evidence_card"]["caveat"]
    assert jtr["human_decisions"]


def test_baseline_dhn_and_quiet_dmas_are_never_high_confidence(base):
    items = by_dma(base[2])
    assert items[DHN]["confidence_band"] != "high" and items[DHN]["pattern"] == "normal"
    for i in items.values():
        if i["pattern"] == "normal":
            assert i["confidence_band"] != "high" and i["next_step"]["crew_type"] is None
    assert [round(items[d]["factors"][3]["value"], 2) for d in (GUL, MDP, JTR, DHN)] == [1.0, 0.67, 0.33, 0.0]


def test_baseline_dhn_explains_its_30_nov_billing_row(base):
    """Plan §6 baseline: DHN-003's Nov 30 row (metered 520.8, inflow 391.5, flagged billing_batch) is explained, not read as loss."""
    items = by_dma(base[2])
    dhn = items[DHN]
    assert "2025-11-30 row reads as a billing artifact (apparent loss -129 kL/day), not loss" in dhn["evidence_card"]["evidence"]
    assert any("metered 520.8 kL against inflow 391.5 kL" in c and "-129.3 kL/day" in c and "billing_batch" in c for c in dhn["caveats"])
    assert dhn["pattern"] == "normal" and dhn["factors"][0]["value"] < 0.05  # the artifact is not loss evidence
    assert not any("billing artifact" in i["evidence_card"]["evidence"] for d, i in items.items() if d != DHN)


# ---------- scenarios ----------

def test_scenario_a_billing_artifact_leads_and_suppresses_risk(base):
    _, _, q = run(store(("dma_metrics", "scenario_a_billing_spike/dma_metrics_overlay.csv")))
    jtr, before = by_dma(q)[JTR], by_dma(base[2])[JTR]
    assert jtr["pattern"] == "data_artifact" and "F3" in rule_ids(jtr)
    assert jtr["confidence_band"] != "high"  # an open leak order still points the other way: the leak confidence is not raised, and neither is this
    assert jtr["next_step"]["key"] == "meter_billing_review" and jtr["next_step"]["crew_type"] is None  # an analyst reviews data; no field crew
    risk, pre_risk = jtr["factors"][0], before["factors"][0]
    assert risk["value"] < 0.05 and risk["value"] < pre_risk["value"] and "x0.2" in risk["why"]
    f3 = next(r for r in jtr["rules_fired"] if r["id"] == "F3")
    assert "-150 kL/day" in f3["detail"] and "loss estimate frozen" in f3["detail"] and "2025-12-01" in f3["detail"]
    assert "frozen at the last clean day" in jtr["evidence_card"]["impact"] and "hospital" in jtr["evidence_card"]["impact"]
    assert jtr["factors"][2]["value"] == before["factors"][2]["value"] == 0.75  # WO-9155's urgency is untouched
    assert any("neither evidence for nor against" in d for d in jtr["disagreements"])
    assert by_dma(q)[GUL]["rank"] == 1 and jtr["rank"] == 3


def test_scenario_b_report_burst_is_verification_first_and_below_gul():
    ctx, _, q = run(store(("citizen_reports", "scenario_b_report_flood/citizen_reports_burst.csv"),
                          ("dma_metrics", "scenario_b_report_flood/dma_metrics_overlay.csv")))
    items = by_dma(q)
    dhn, gul = items[DHN], items[GUL]
    assert dhn["pattern"] == "report_driven_unverified" and "F2" in rule_ids(dhn)
    assert dhn["review_required"] and "reports without metric support" in dhn["review_reasons"]
    assert dhn["next_step"]["key"] == "remote_verify" and dhn["next_step"]["crew_type"] is None
    assert dhn["rank"] > gul["rank"] == 1 and dhn["priority"] < gul["priority"]
    assert dhn["roles"]["hydraulic"]["confidence"] == pytest.approx(0.85 * fusion.F2_HYDRAULIC_FACTOR, abs=0.001)  # one sensor cannot rule out a local outage
    assert any("Reports point at a problem" in d and "within baseline" in d for d in dhn["disagreements"])
    assert "10 reports in 6h" in dhn["evidence_card"]["evidence"] and not dhn["frozen"]["is_frozen"]
    assert dhn["confidence_band"] == "low" and dhn["factors"][0]["value"] < 0.05  # no loss pattern is claimed
    assert "pressure feed SNS-DHN-03 is live" in dhn["next_step"]["why"]


def test_scenario_b_without_a_sensor_does_not_claim_a_live_feed():
    burst = store(("citizen_reports", "scenario_b_report_flood/citizen_reports_burst.csv"), ("dma_metrics", "scenario_b_report_flood/dma_metrics_overlay.csv"))
    _, _, q = run(burst, ctx_edit=lambda c: dataclasses.replace(c, sensors=[s for s in c.sensors if s["dma_id"] != DHN],
                                                                pressure_events=[e for e in c.pressure_events if e["dma_id"] != DHN]))
    dhn = by_dma(q)[DHN]
    assert "F2" in rule_ids(dhn) and "is live" not in dhn["next_step"]["why"] and "no pressure sensor" in dhn["next_step"]["why"]


def test_scenario_c_stale_and_offline_feeds_cap_confidence_and_freeze(base, feeds):
    _, _, q = run(store(), sensors=feeds)
    items = by_dma(q)
    gul, mdp, dhn = items[GUL], items[MDP], items[DHN]
    assert "F6" in rule_ids(gul) and gul["confidence"] <= 0.60 and gul["confidence_band"] != "high"
    assert gul["frozen"] == {"is_frozen": True, "since": "2025-12-01T14:32:00Z", "reason": gul["frozen"]["reason"]} and "stale" in gul["frozen"]["reason"]
    assert gul["evidence_card"]["caveat"] == "Pressure feed SNS-GUL-14A stale since 14:32 UTC (rank frozen)"
    assert "F7" in rule_ids(mdp) and mdp["confidence"] <= 0.45 and mdp["review_required"] and mdp["next_step"]["crew_type"] is None
    assert mdp["frozen"]["since"] == "2025-12-01T10:05:00Z" and "offline since 10:05 UTC" in mdp["evidence_card"]["caveat"]
    assert "pressure feed SNS-MDP-07B offline since 10:05 UTC" in mdp["review_reasons"]
    assert rule_ids(dhn) == [] and not dhn["frozen"]["is_frozen"]  # DHN-003's feed is live
    assert q["degraded"]["active"] and q["degraded"]["roles_down"] == []
    assert {(f["dma_id"], f["feed_status"]) for f in q["degraded"]["stale_feeds"]} == {(GUL, "stale"), (MDP, "offline")}
    assert any("SNS-GUL-14A" in n and "14:32 UTC" in n for n in q["degraded"]["notes"]) and any("SNS-MDP-07B" in n and "review" in n for n in q["degraded"]["notes"])
    assert all(i["confidence_band"] != "high" for i in q["items"] if i["frozen"]["is_frozen"])
    assert gul["confidence"] < by_dma(base[2])[GUL]["confidence"]  # the same readings are trusted less once the feed is stale


def test_scenario_c_flagged_metric_rows_also_fire_f6():
    s = store()
    csv = "dma_id,ts,metered_consumption_kl,night_flow_kl_h,inflow_kl,data_quality_flags\nDMA-GUL-014,2025-12-01T18:00:00Z,706.0,21.5,778.0,stale|estimated\n"
    s.ingest_bytes("dma_metrics", csv.encode(), filename="flagged.csv", source="scenario_c")
    _, _, q = run(s)
    gul = by_dma(q)[GUL]
    assert "F6" in rule_ids(gul) and gul["confidence"] <= 0.60 and gul["frozen"]["is_frozen"] and "stale or estimated" in gul["evidence_card"]["caveat"]


def test_scenario_d_demand_plus_loss_with_demand_and_loss_shares(base):
    _, _, q = run(store(("dma_metrics", "scenario_d_combined_stress/dma_metrics_overlay.csv")))
    mdp = by_dma(q)[MDP]
    assert mdp["pattern"] == "demand_plus_loss" and "F5" in rule_ids(mdp) and q["items"][1]["dma_id"] == MDP
    f5 = next(r for r in mdp["rules_fired"] if r["id"] == "F5")
    demand, loss = (int(x) for x in re.findall(r"about (\d+)%", f5["detail"]))
    assert demand + loss in (99, 100, 101) and 20 < demand < 50 and loss > demand
    base_f5 = next(r for r in by_dma(base[2])[MDP]["rules_fired"] if r["id"] == "F5")
    assert f5["detail"] != base_f5["detail"]  # recomputed from the Dec 3 row, not copied
    assert "night flow +6" in f5["detail"] and mdp["next_step"]["key"] == "acoustic_survey"


def test_scenario_e_closed_leak_order_is_recovery_and_gul_drops(base):
    s = store(("dma_metrics", "scenario_e_case_closure/dma_metrics_normalize.csv"))
    update = json.loads((SCEN / "scenario_e_case_closure/work_order_update.json").read_text())
    with s.lock:
        s.tables["work_orders"][("WO-8831",)].update({k: v for k, v in update.items() if k != "wo_id"})
    _, _, q = run(s)
    gul, before = by_dma(q)[GUL], by_dma(base[2])[GUL]
    assert "F10" in rule_ids(gul) and gul["pattern"] == "normal" and gul["pattern_label"] == "Recovering after repair"
    assert gul["next_step"]["key"] == "monitor" and gul["rank"] > before["rank"] == 1 and gul["priority"] < before["priority"] / 3
    assert gul["factors"][0]["value"] < 0.05 and gul["factors"][2]["value"] <= fusion.F10_URGENCY_CAP and not gul["review_required"]
    assert "WO-8831" in next(r for r in gul["rules_fired"] if r["id"] == "F10")["detail"] and gul["human_decisions"]
    # PE-4401 (no end time, started 14:00Z) predates the 20:15Z repair: shown as history, not as an ongoing dip
    assert "PE-4401 medium dip 142 kPa began before the WO-8831 repair" in gul["evidence_card"]["evidence"] and "ongoing" not in gul["evidence_card"]["evidence"]


def test_scenario_e_a_dip_that_began_after_the_repair_keeps_the_case_open():
    s = store(("dma_metrics", "scenario_e_case_closure/dma_metrics_normalize.csv"))
    with s.lock:
        s.tables["work_orders"][("WO-8831",)].update({"status": "closed", "closed_at": "2025-12-01T20:15:00Z", "resolution_code": "leak_repaired"})
        s.tables["pressure_events"][("PE-4401",)].update({"ts_start": "2025-12-01T22:00:00Z", "severity": "high"})
    gul = by_dma(run(s)[2])[GUL]
    assert "F10" not in rule_ids(gul) and gul["pattern_label"] != "Recovering after repair" and gul["next_step"]["key"] != "monitor"
    assert any("PE-4401 began after the closure" in d for d in gul["disagreements"]) and gul["review_required"]


def test_scenario_e_without_a_reading_after_the_closure_is_not_recovery():
    s = store()
    with s.lock:
        s.tables["work_orders"][("WO-8831",)].update({"status": "closed", "closed_at": "2025-12-01T16:10:00Z", "resolution_code": "leak_repaired"})
    gul = by_dma(run(s)[2])[GUL]
    assert "F10" not in rule_ids(gul) and any("no night flow reading since" in d for d in gul["disagreements"])


# ---------- role outages and the fallback ranker ----------

def test_temporal_down_uses_the_fallback_ranker():
    ctx, roles, q = run(store(), disabled={"temporal"})
    assert q["ranker"] == "fallback" and set(q) == QUEUE_KEYS and q["degraded"]["active"] and q["degraded"]["roles_down"] == ["temporal"]
    assert any("temporal" in n.lower() and "Fallback ranker" in n for n in q["degraded"]["notes"])
    assert not any("fused" in n or "capped" in n for n in q["degraded"]["notes"])  # nothing is fused under the fallback
    assert [i["dma_id"] for i in q["items"][:3]] == [GUL, MDP, JTR]  # priority hint, SLA, work-order age, report count
    for i in q["items"]:
        assert set(i) == ITEM_KEYS and i["review_required"] and "fallback ranker: model unavailable" in i["review_reasons"]
        assert i["confidence"] <= 0.40 and i["confidence_band"] == "low" and i["pattern"] == "unassessed" and i["hypotheses"] == []
        assert [f["key"] for f in i["factors"]] == ["risk", "impact", "urgency", "corroboration"] and all(f["why"] for f in i["factors"])
        assert abs(sum(f["contribution"] for f in i["factors"]) - i["priority"]) < 0.002
        assert i["roles"]["temporal"]["status"] == "down" and i["next_step"]["crew_type"] is None
    gul = by_dma(q)[GUL]
    assert "WO-8831 priority hint high" in gul["factors"][0]["why"] and "SLA 36 h" in gul["factors"][2]["why"] and "3 raw reports" in gul["factors"][3]["why"]
    json.dumps(q, allow_nan=False)
    assert fusion.fallback_queue(ctx, roles, "manual test")["ranker"] == "fallback"


def test_a_fusion_failure_degrades_to_the_fallback_ranker(base):
    ctx, roles, _ = base
    broken = copy.deepcopy(roles)
    broken["temporal"]["dmas"][GUL]["details"]["probs"] = {"not_a_pattern": 1.0}
    q = fusion.build_queue(ctx, broken)
    assert q["ranker"] == "fallback" and any("fusion failed" in n for n in q["degraded"]["notes"]) and len(q["items"]) == 8


@pytest.mark.parametrize("role", ["reports", "hydraulic", "impact"])
def test_one_role_down_fuses_the_rest_with_f8_and_a_cap(role):
    _, _, q = run(store(), disabled={role})
    assert q["ranker"] == "fusion" and q["degraded"]["roles_down"] == [role] and q["degraded"]["active"]
    assert len(q["degraded"]["notes"]) == 1 and "disabled by operator" in q["degraded"]["notes"][0]
    for i in q["items"]:
        assert "F8" in rule_ids(i) and i["confidence"] <= 0.60 and i["roles"][role]["status"] == "down"
        assert i["review_required"] and any(f"{role} role down" in r for r in i["review_reasons"])  # losing evidence never clears a review
        assert any(f"{role} role has no reading" in c for c in i["caveats"])
    gul = by_dma(q)[GUL]
    assert gul["evidence_card"]["caveat"].startswith(f"The {role} role has no reading")
    if role == "reports":
        assert gul["pattern"] == "physical_loss" and gul["rank"] == 1 and "report" not in gul["evidence_card"]["evidence"]
    if role == "impact":
        assert [f["value"] for f in gul["factors"][1:3]] == [0.0, 0.0] and gul["evidence_card"]["impact"] == "Impact role unavailable"


# ---------- individual rules on constructed inputs ----------

def test_f9_short_baseline_penalises_confidence(base):
    ctx, roles, q = base
    short = copy.deepcopy(roles)
    t = short["temporal"]["dmas"][UTT]
    t["details"]["features"]["baseline_days_available"] = 9.0
    t["finding"], t["score"], t["confidence"] = "no_baseline", 0.0, 0.0
    item = by_dma(fusion.build_queue(ctx, short))[UTT]
    assert "F9" in rule_ids(item) and item["confidence"] < by_dma(q)[UTT]["confidence"] * 0.8
    assert any("9 clean baseline days" in c for c in item["caveats"]) and "9 clean baseline days" in item["evidence_card"]["caveat"]
    assert item["review_required"] and "F11" in rule_ids(item)


def test_f4_demand_surge_is_monitored_not_chased(base):
    ctx, roles, q = base
    surge = copy.deepcopy(roles)
    t = surge["temporal"]["dmas"][UTT]
    t.update(finding="demand_surge", score=0.0, confidence=0.9)
    t["details"]["probs"] = {"normal": 0.08, "demand_surge": 0.9, "physical_loss_suspected": 0.0, "billing_artifact": 0.02, "demand_plus_loss": 0.0}
    t["details"]["features"].update(metered_ratio=1.1, inflow_ratio=1.1, night_flow_ratio=1.0)
    utt = by_dma(fusion.build_queue(ctx, surge))[UTT]
    assert utt["pattern"] == "demand_surge" and "F4" in rule_ids(utt) and utt["next_step"]["key"] == "monitor" and utt["next_step"]["crew_type"] is None
    assert "metered +10%" in next(r for r in utt["rules_fired"] if r["id"] == "F4")["detail"] and utt["human_decisions"]
    assert utt["factors"][0]["value"] < 0.2 and utt["confidence"] >= 0.5 and not utt["review_required"]  # the blind roles' silence is not counted against it


def test_f12_reports_that_fit_two_dmas_are_held_not_counted():
    row = {"report_id": "RPT-T-1", "ts": "2025-12-01T16:10:00Z", "channel": "call_center", "text": "Mirpur e pani nai", "language": "mixed",
           "landmark": "Mirpur", "dma_id_hint": None, "lat": None, "lon": None, "duplicate_of": None}
    ctx, roles, q = run(store(), ctx_edit=lambda c: dataclasses.replace(c, reports=sorted([*c.reports, row], key=lambda r: r["ts"])))
    items = by_dma(q)
    for d in (MDP, "DMA-MDP-019"):
        assert "F12" in rule_ids(items[d]) and "RPT-T-1" in next(r for r in items[d]["rules_fired"] if r["id"] == "F12")["detail"]
        assert any("held for triage" in c for c in items[d]["caveats"]) and any("RPT-T-1" in h for h in items[d]["human_decisions"])
        assert roles["reports"]["dmas"][d]["details"]["raw"] == 0  # held reports are not counted
    assert "F12" not in rule_ids(items[GUL])
