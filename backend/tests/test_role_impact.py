"""Impact role (Role 4) on the real Data_Pack.

Run inside the API container:
    docker compose run --rm api pytest -q tests/test_role_impact.py
"""

import dataclasses
import json
import logging
import time
from pathlib import Path

import pandas as pd
import pytest

from app.db import Supabase
from app.roles import build_ctx, impact
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
PACK = Path("/data/pack")


def fresh_store() -> Store:
    s = Store(PACK, Supabase(None, None))
    s.boot()
    return s


@pytest.fixture(scope="module")
def baseline():
    ctx = build_ctx(fresh_store())
    return ctx, impact.run(ctx)


def test_every_dma_gets_a_valid_envelope(baseline):
    ctx, res = baseline
    assert set(res["dmas"]) == {d["dma_id"] for d in ctx.dmas}
    assert res["extra"]["weights"] is impact.WEIGHTS
    for e in res["dmas"].values():
        assert 0 <= e["score"] <= 1 and e["confidence"] == 0.9 and e["status"] == "ok"
        assert len(e["evidence"]) == 7 and not e["caveats"]
        assert abs(sum(e["details"]["contributions"].values()) - e["score"]) < 0.005


def test_baseline_ranking(baseline):
    dmas = baseline[1]["dmas"]
    for dma in ("DMA-GUL-014", "DMA-MDP-007", "DMA-JTR-002"):
        assert dmas[dma]["finding"] == "high_impact", dma
    assert min(dmas, key=lambda k: dmas[k]["score"]) == "DMA-MOT-012"
    assert dmas["DMA-MOT-012"]["details"]["critical_sites"] == [] and dmas["DMA-MOT-012"]["details"]["sla_hours_min"] is None


def test_baseline_numbers_match_the_csvs(baseline):
    dmas = baseline[1]["dmas"]
    gul = dmas["DMA-GUL-014"]["details"]
    assert {s["site_id"]: s["distance_m"] for s in gul["critical_sites"]} == {"SITE-001": pytest.approx(147, abs=3), "SITE-002": pytest.approx(240, abs=3)}
    assert gul["volume"] == {"excess_kl_day": pytest.approx(37, abs=2), "from_ts": "2025-12-01T00:00:00Z"}
    assert gul["sla_hours_min"] == 36 and gul["oldest_open_leak_days"] == pytest.approx(13.3, abs=0.1)
    assert gul["ongoing_pressure_event"]["event_id"] == "PE-4401"
    mdp = dmas["DMA-MDP-007"]["details"]
    assert mdp["volume"]["excess_kl_day"] == pytest.approx(150, abs=5) and mdp["components"]["volume"] == 1.0
    assert mdp["critical_sites"][0]["distance_m"] == pytest.approx(129, abs=3) and mdp["sla_hours_min"] == 72
    assert mdp["ongoing_pressure_event"] is None  # PE-4402 ended
    jtr = dmas["DMA-JTR-002"]["details"]
    assert jtr["critical_sites"][0]["site_type"] == "hospital" and jtr["critical_sites"][0]["weight"] == 1.0
    assert jtr["sla_hours_min"] == 48 and jtr["volume"]["excess_kl_day"] == 0


def test_missing_data_does_not_crash_and_lowers_confidence(baseline):
    ctx, _ = baseline
    dmas = [{**d, "population_est": None} if d["dma_id"] == "DMA-GUL-014" else d for d in ctx.dmas]
    res = impact.run(dataclasses.replace(ctx, dmas=dmas, features=pd.DataFrame(), work_orders=[], pressure_events=[], sensors=[]))
    assert set(res["dmas"]) == {d["dma_id"] for d in ctx.dmas}
    gul = res["dmas"]["DMA-GUL-014"]
    assert gul["confidence"] == 0.5 and gul["status"] == "degraded" and len(gul["caveats"]) == 2
    assert res["dmas"]["DMA-MOT-012"]["confidence"] == 0.7 and "no clean daily metric row" in res["dmas"]["DMA-MOT-012"]["caveats"][0]


def test_scenario_a_freezes_volume_and_keeps_urgency():
    s = fresh_store()
    s.ingest_bytes("dma_metrics", (PACK / "scenarios/scenario_a_billing_spike/dma_metrics_overlay.csv").read_bytes(), filename="a.csv", source="scenario_a")
    jtr = impact.run(build_ctx(s))["dmas"]["DMA-JTR-002"]
    assert jtr["details"]["volume"]["from_ts"] == "2025-12-01T00:00:00Z"  # the billing row is not used
    assert jtr["details"]["sla_hours_min"] == 48 and jtr["confidence"] == 0.9
    assert "billing_batch" in jtr["caveats"][0]


def test_stale_latest_row_and_sensor_are_caveated():
    s = fresh_store()
    row = b"dma_id,ts,metered_consumption_kl,night_flow_kl_h,inflow_kl,data_quality_flags\nDMA-GUL-014,2025-12-01T18:00:00Z,706,21.5,778,stale|estimated\n"
    s.ingest_bytes("dma_metrics", row, filename="c.csv", source="scenario_c")
    ctx = build_ctx(s)
    ctx = dataclasses.replace(ctx, sensors=[{"sensor_id": "SNS-GUL-14A", "dma_id": "DMA-GUL-014", "feed_status": "stale", "last_live_at": "2025-12-01T14:32:00Z"}])
    gul = impact.run(ctx)["dmas"]["DMA-GUL-014"]
    assert gul["confidence"] == 0.75 and gul["status"] == "degraded"
    assert "estimated, stale" in gul["caveats"][0] and "14:32" in gul["caveats"][1]


def test_closed_leak_order_lowers_urgency(baseline):
    ctx, res = baseline
    wos = [{**o, "status": "closed", "closed_at": "2025-12-01T20:15:00Z"} if o["wo_id"] == "WO-8831" else o for o in ctx.work_orders]
    after = impact.run(dataclasses.replace(ctx, work_orders=wos))["dmas"]["DMA-GUL-014"]
    assert after["details"]["sla_hours_min"] is None and after["details"]["oldest_open_leak_days"] is None
    assert after["score"] < res["dmas"]["DMA-GUL-014"]["score"]


def test_fast_and_cautious_wording(baseline):
    ctx, res = baseline
    t0 = time.perf_counter()
    impact.run(ctx)
    assert time.perf_counter() - t0 < 0.5
    text = json.dumps(res).lower()  # summaries, caveats and evidence labels alike
    assert not any(w in text for w in ("theft", "illegal", "fraud", "proof", "confirmed leak"))
    mdp19 = res["dmas"]["DMA-MDP-019"]["evidence"][2]  # 0.2 kL/day adds 0.000: context, not support
    assert "adds 0.000" in mdp19["label"] and mdp19["kind"] == "context"
