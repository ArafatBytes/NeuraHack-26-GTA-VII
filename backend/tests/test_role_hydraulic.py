"""Role 2 (hydraulic stress) on the real Data_Pack: baseline, Scenario C feed states, closure, gaps.

Run inside the API container (the Data_Pack is mounted at /data/pack):
    docker compose run --rm api pytest -q tests/test_role_hydraulic.py
"""

import dataclasses
import json
import logging
import os
import time
from pathlib import Path

import pandas as pd
import pytest

from app.db import Supabase
from app.roles import build_ctx, hydraulic
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)  # after the app imports, which set it to INFO

PACK = Path(os.environ.get("DATA_PACK_DIR", "/data/pack"))
FINDINGS = {"pressure_stress", "work_order_backlog", "pressure_and_backlog", "no_signal", "no_sensor"}
BANNED = ("theft", "illegal", "fraud", "proof", "confirmed leak")


@pytest.fixture(scope="module")
def ctx():
    store = Store(PACK, Supabase(None, None))
    store.boot()
    return build_ctx(store)


@pytest.fixture(scope="module")
def base(ctx):
    return hydraulic.run(ctx)["dmas"]


def test_every_dma_gets_a_valid_envelope(ctx, base):
    assert set(base) == {d["dma_id"] for d in ctx.dmas}
    for e in base.values():
        assert 0 <= e["score"] <= 1 and 0 <= e["confidence"] <= 1
        assert e["finding"] in FINDINGS and e["status"] == "ok"
        assert set(e["details"]) == {"sensor", "pressure", "demand_check", "work_orders", "components"}
        assert all(x["kind"] in ("support", "against", "context") and x["source"] for x in e["evidence"])
    json.dumps(base, allow_nan=False)  # the API serves it as is, and its JSON encoder rejects NaN


def test_baseline_order_gul_then_mdp_then_dhn(ctx, base):
    score = {d: e["score"] for d, e in base.items()}
    gul, mdp, dhn = base["DMA-GUL-014"], base["DMA-MDP-007"], base["DMA-DHN-003"]
    assert gul["score"] == max(score.values()) and gul["score"] >= mdp["score"] + 0.15
    assert mdp["score"] >= 0.5 and dhn["score"] < 0.3

    pe = next(e for e in ctx.pressure_events if e["event_id"] == "PE-4401")
    assert gul["finding"] == "pressure_and_backlog"
    assert gul["details"]["pressure"]["ongoing"] and gul["details"]["pressure"]["kpa"] == pe["pressure_kpa"]
    assert gul["details"]["demand_check"]["effect"] == "strengthens"  # demand flat under the dip
    assert any(x["kind"] == "support" and "without extra demand" in x["label"] for x in gul["evidence"])
    wo = gul["details"]["work_orders"][0]
    assert wo["wo_id"] == "WO-8831" and 13 <= wo["age_days"] < 14

    assert not mdp["details"]["pressure"]["ongoing"] and mdp["details"]["pressure"]["hours_since_end"] > 0
    assert mdp["details"]["demand_check"]["effect"] == "mixed"  # demand up, night flow up far more
    assert dhn["details"]["demand_check"]["effect"] == "none"  # the dip fell on the billing-batch day
    assert not any(x["kind"] == "support" for x in dhn["evidence"] if x["source"].startswith("pressure_events"))  # faded


def test_dmas_without_a_sensor_rest_on_work_orders(base):
    jtr = base["DMA-JTR-002"]
    assert jtr["finding"] == "no_sensor" and jtr["confidence"] <= 0.4
    assert "no pressure sensor in this DMA" in jtr["caveats"]
    assert jtr["score"] == jtr["details"]["components"]["work_orders"] > 0.3
    for d in ("DMA-BRD-005", "DMA-MOT-012", "DMA-MDP-019", "DMA-UTT-011"):
        assert base[d]["finding"] == "no_sensor" and base[d]["score"] == 0


def test_scenario_c_stale_and_offline_feeds_cap_confidence(ctx, base):
    feeds = json.loads((PACK / "scenarios/scenario_c_stale_pressure/pressure_feed_status.json").read_text())["sensors"]
    out = hydraulic.run(dataclasses.replace(ctx, sensors=feeds))["dmas"]
    live = {f["dma_id"]: f for f in feeds}

    gul = out["DMA-GUL-014"]
    assert gul["status"] == "degraded" and gul["confidence"] <= 0.60
    assert any(live["DMA-GUL-014"]["last_live_at"] in c and "frozen" in c for c in gul["caveats"])
    assert gul["details"]["sensor"]["frozen_at"] == live["DMA-GUL-014"]["last_live_at"]

    mdp = out["DMA-MDP-007"]
    assert mdp["status"] == "degraded" and mdp["confidence"] <= 0.45
    assert any("offline" in c and live["DMA-MDP-007"]["last_live_at"] in c for c in mdp["caveats"])

    assert out["DMA-DHN-003"]["status"] == "ok" and out["DMA-DHN-003"]["confidence"] == base["DMA-DHN-003"]["confidence"]


def test_closed_leak_order_leaves_only_pressure(ctx, base):
    orders = [{**w, "status": "closed"} if w["wo_id"] == "WO-8831" else w for w in ctx.work_orders]
    gul = hydraulic.run(dataclasses.replace(ctx, work_orders=orders))["dmas"]["DMA-GUL-014"]
    assert gul["details"]["components"]["work_orders"] == 0 and gul["finding"] == "pressure_stress"
    assert gul["score"] < base["DMA-GUL-014"]["score"]


def test_missing_values_do_not_crash(ctx):
    events = [{**e, "sensor_id": None, "feed_status": None, "pressure_kpa": None} for e in ctx.pressure_events]
    orders = [{**w, "priority_hint": None, "sla_hours_remaining": None} for w in ctx.work_orders]
    nan_sla = [{**w, "sla_hours_remaining": float("nan")} for w in ctx.work_orders]
    no_gul = ctx.features[ctx.features["dma_id"] != "DMA-GUL-014"]
    for c in (dataclasses.replace(ctx, sensors=[], pressure_events=events, work_orders=orders, features=pd.DataFrame()),
              dataclasses.replace(ctx, work_orders=nan_sla, features=no_gul),
              dataclasses.replace(ctx, clock=None, now=None)):
        out = hydraulic.run(c)["dmas"]
        assert set(out) == {d["dma_id"] for d in ctx.dmas}
        assert out["DMA-GUL-014"]["details"]["pressure"]["event_id"] == "PE-4401"
        json.dumps(out, allow_nan=False)
    # an unknown SLA adds no urgency, whether it arrives as null or NaN
    weights = [hydraulic.run(dataclasses.replace(ctx, work_orders=o))["dmas"]["DMA-GUL-014"]["details"]["work_orders"][0]["weight"]
               for o in ([{**w, "sla_hours_remaining": None} for w in ctx.work_orders], nan_sla)]
    assert weights[0] == weights[1]


def test_wording_and_speed(ctx, base):
    for e in base.values():
        text = " ".join([e["summary"], *e["caveats"], *(x["label"] for x in e["evidence"])]).lower()
        assert not any(b in text for b in BANNED), text
    t0 = time.perf_counter()
    hydraulic.run(ctx)
    assert time.perf_counter() - t0 < 0.5
