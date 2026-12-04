"""Temporal / NRW role on the organizers' real Data_Pack: baseline, scenarios A, C, D, E and the holdout.

Run inside the API container (the Data_Pack is mounted at /data/pack):
    docker compose run --rm api pytest -q tests/test_role_temporal.py
"""

import dataclasses
import json
import logging
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import pandas as pd
import pytest

from app.db import Supabase
from app.features import compute_features
from app.roles import build_ctx, temporal
from app.roles.base import KINDS, STATUSES
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
PACK = Path("/data/pack")
SCEN = PACK / "scenarios"
SINGLE_DAY = ["DMA-JTR-002", "DMA-UTT-011", "DMA-BRD-005", "DMA-MOT-012", "DMA-MDP-019"]


def store(*overlays: tuple[str, str]) -> Store:
    s = Store(PACK, Supabase(None, None))
    s.boot()
    for entity, rel in overlays:
        s.ingest_bytes(entity, (SCEN / rel).read_bytes(), filename=rel, source=rel[:10])  # "scenario_a" ... "scenario_e"
    return s


@pytest.fixture(scope="module")
def base():
    ctx = build_ctx(store())
    return ctx, temporal.run(ctx)


def row(res, dma, day):
    return next(r for r in res["extra"]["row_predictions"] if r["dma_id"] == dma and r["ts"].startswith(day))


def test_contract_every_dma_and_cautious_wording(base):
    ctx, res = base
    assert set(res["dmas"]) == {d["dma_id"] for d in ctx.dmas}
    json.dumps(res, allow_nan=False)  # NaN would break the API's JSON
    for e in res["dmas"].values():
        assert 0 <= e["score"] <= 1 and 0 <= e["confidence"] <= 1 and e["status"] in STATUSES
        assert all(ev["kind"] in KINDS for ev in e["evidence"])
        text = " ".join([e["summary"], *e["caveats"], *(ev["label"] for ev in e["evidence"])]).lower()
        assert not re.search(r"theft|illegal|fraud|proof|confirmed leak", text)
        d = e["details"]
        assert set(d) >= {"probs", "features", "rules", "loss", "anomaly_percentile", "conformal_set", "member_spread", "members", "history", "latest_ts"}
        assert len(d["features"]) == 13 and len(d["history"]) == 21
        assert abs(sum(d["probs"].values()) - 1) < 1e-3
    model = res["extra"]["model"]
    assert model["features"] == list(res["dmas"]["DMA-GUL-014"]["details"]["features"])
    assert "confusion" not in json.dumps(model)  # bulky parts stay in pattern_v1.json


def test_baseline_gul_physical_loss_matches_the_brief(base):
    _, res = base
    e = res["dmas"]["DMA-GUL-014"]
    assert e["finding"] == "physical_loss_suspected" and e["score"] > 0.8 and e["confidence"] > 0.8
    nf = next(ev for ev in e["evidence"] if ev["label"].startswith("Night flow vs"))
    assert nf["value"] == 21.5 and abs(nf["baseline"] - 18.2) < 0.2 and nf["kind"] == "support"
    assert "physical_loss_suspected" in e["details"]["rules"]
    assert e["details"]["loss"]["recent_range"] == [42.0, 72.0]  # 29 Nov - 1 Dec apparent loss


def test_baseline_mdp_loss_dhn_billing_row_and_quiet_single_day_dmas(base):
    _, res = base
    mdp = res["dmas"]["DMA-MDP-007"]
    assert mdp["finding"] in temporal.LOSS_CLASSES and mdp["score"] > 0.8
    assert res["dmas"]["DMA-DHN-003"]["finding"] == "normal"
    assert row(res, "DMA-DHN-003", "2025-11-30")["finding"] == "billing_artifact"
    for d in SINGLE_DAY:
        assert res["dmas"][d]["finding"] == "normal" and res["dmas"][d]["score"] < 0.1


def test_row_predictions_cover_every_non_generated_row(base):
    ctx, res = base
    expected = {(m["dma_id"], m["ts"]) for m in ctx.metrics if not m["is_generated"]}
    assert {(r["dma_id"], r["ts"]) for r in res["extra"]["row_predictions"]} == expected and len(expected) == 17


def test_scenario_a_billing_artifact_scores_low():
    res = temporal.run(build_ctx(store(("dma_metrics", "scenario_a_billing_spike/dma_metrics_overlay.csv"))))
    e = res["dmas"]["DMA-JTR-002"]
    assert e["finding"] == "billing_artifact" and e["score"] < 0.1 and "billing_artifact" in e["details"]["rules"]
    loss = e["details"]["loss"]
    assert loss["apparent_loss_kl_day"] < 0 and all(v > 0 for v in loss["recent_range"])  # range frozen on clean days
    assert row(res, "DMA-JTR-002", "2025-12-02")["finding"] == "billing_artifact"


def test_scenario_b_intraday_check_is_the_latest_row():
    e = temporal.run(build_ctx(store(("dma_metrics", "scenario_b_report_flood/dma_metrics_overlay.csv"))))["dmas"]["DMA-DHN-003"]
    assert e["details"]["latest_ts"] == "2025-12-01T18:00:00Z" and e["finding"] == "normal" and e["score"] < 0.1


def test_scenario_d_loss_with_demand_evidence():
    res = temporal.run(build_ctx(store(("dma_metrics", "scenario_d_combined_stress/dma_metrics_overlay.csv"))))
    e = res["dmas"]["DMA-MDP-007"]
    assert e["finding"] in temporal.LOSS_CLASSES and e["score"] > 0.8
    metered = next(ev for ev in e["evidence"] if ev["label"].startswith("Metered"))
    assert metered["value"] > 5
    for day in ("2025-12-02", "2025-12-03"):
        assert row(res, "DMA-MDP-007", day)["finding"] in temporal.LOSS_CLASSES


def test_scenario_e_repair_drops_loss_evidence(base):
    s = store(("dma_metrics", "scenario_e_case_closure/dma_metrics_normalize.csv"))
    with s.lock:  # the work-order merge arrives with scenario replay; apply the documented fields here
        s.tables["work_orders"][("WO-8831",)].update(json.loads((SCEN / "scenario_e_case_closure/work_order_update.json").read_text()))
    e = temporal.run(build_ctx(s))["dmas"]["DMA-GUL-014"]
    assert e["finding"] == "normal" and e["score"] < 0.1 < base[1]["dmas"]["DMA-GUL-014"]["score"]


def test_holdout_flags_brd_with_reduced_confidence_and_clears_utt():
    s = store()
    s.run_holdout()
    res = temporal.run(build_ctx(s))
    brd, utt = res["dmas"]["DMA-BRD-005"], res["dmas"]["DMA-UTT-011"]
    assert brd["finding"] == "physical_loss_suspected" and brd["score"] > 0.8
    assert brd["confidence"] <= 0.6 and brd["status"] == "degraded" and any("estimated" in c for c in brd["caveats"])
    assert utt["finding"] == "normal" and utt["score"] < 0.1


def test_flag_only_stale_rows_cap_confidence(base):
    ctx, _ = base
    overlay = [{"dma_id": d, "ts": "2025-12-01T18:00:00Z", "metered_consumption_kl": None, "night_flow_kl_h": None, "inflow_kl": None,
                "data_quality_flags": flags, "source": "scenario_c", "obs_kind": "flag_overlay", "is_generated": False}
               for d, flags in (("DMA-GUL-014", ["stale", "estimated"]), ("DMA-MDP-007", ["stale"]))]
    metrics = sorted(ctx.metrics + overlay, key=lambda m: (m["dma_id"], m["ts"], m["obs_kind"]))
    df = pd.DataFrame(metrics)
    res = temporal.run(dataclasses.replace(ctx, metrics=metrics, features=pd.concat([df, compute_features(df)], axis=1)))
    for d in ("DMA-GUL-014", "DMA-MDP-007"):
        e = res["dmas"][d]
        assert e["confidence"] <= 0.6 and e["status"] == "degraded" and e["details"]["latest_ts"] == "2025-12-01T00:00:00Z"
    assert res["dmas"]["DMA-DHN-003"]["status"] == "ok"


def test_missing_data_old_rows_and_latency(base):
    ctx, _ = base
    keep = [i for i, m in enumerate(ctx.metrics) if m["dma_id"] != "DMA-MOT-012"]
    res = temporal.run(dataclasses.replace(ctx, metrics=[ctx.metrics[i] for i in keep], features=ctx.features.iloc[keep].reset_index(drop=True)))
    assert res["dmas"]["DMA-MOT-012"]["finding"] == "no_data" and res["dmas"]["DMA-MOT-012"]["confidence"] == 0
    empty = temporal.run(dataclasses.replace(ctx, metrics=[], features=pd.DataFrame()))
    assert len(empty["dmas"]) == 8 and empty["extra"]["row_predictions"] == []
    later = dataclasses.replace(ctx, clock="2025-12-04T16:14:00Z", now=datetime(2025, 12, 4, 16, 14, tzinfo=timezone.utc))
    old = temporal.run(later)["dmas"]["DMA-GUL-014"]
    assert old["confidence"] < 0.5 and any("older than the platform clock" in c for c in old["caveats"])
    t0 = time.perf_counter()
    temporal.run(ctx)
    assert time.perf_counter() - t0 < 0.5


def test_short_history_is_not_called_normal(base):
    ctx, _ = base  # GUL-014's last 20 days leave 12 clean baseline days, under the 14 features.py needs: the leak cannot be judged
    gul = [i for i, m in enumerate(ctx.metrics) if m["dma_id"] == "DMA-GUL-014"]
    drop = set(gul[:-20])
    metrics = [m for i, m in enumerate(ctx.metrics) if i not in drop]
    df = pd.DataFrame(metrics)
    e = temporal.run(dataclasses.replace(ctx, metrics=metrics, features=pd.concat([df, compute_features(df)], axis=1)))["dmas"]["DMA-GUL-014"]
    assert e["finding"] == "no_baseline" and e["score"] == 0 and e["confidence"] == 0 and e["status"] == "degraded"
    assert "No unusual pattern" not in e["summary"]


def test_rule_model_disagreement_keeps_model_class_and_lowers_confidence(base):
    ctx, _ = base
    f = ctx.features.copy()  # a one-day jump: the rule fires, the model (flat CUSUM / z / trend) does not follow
    f.loc[max(j for j, m in enumerate(ctx.metrics) if m["dma_id"] == "DMA-DHN-003"), ["night_flow_ratio", "loss_change_frac"]] = [1.11, 0.03]
    e = temporal.run(dataclasses.replace(ctx, features=f))["dmas"]["DMA-DHN-003"]
    assert e["finding"] == "normal" and e["details"]["rules"] == ["physical_loss_suspected"]
    assert e["details"]["confidence_factors"]["agreement"] == temporal.DISAGREE_FACTOR and any("disagree" in c for c in e["caveats"])
    assert any(ev["label"] == "Signature rule: physical_loss_suspected" for ev in e["evidence"])


def test_signature_rules():
    flat = {"metered_ratio": 1.0, "inflow_ratio": 1.0, "night_flow_ratio": 1.0, "loss_change_frac": 0.0, "loss_is_negative": 0.0}
    assert temporal._rules(flat) == []
    assert temporal._rules({**flat, "metered_ratio": 1.2, "loss_change_frac": -0.2, "loss_is_negative": 1.0}) == ["billing_artifact"]
    assert temporal._rules({**flat, "metered_ratio": 1.1, "inflow_ratio": 1.1}) == ["demand_surge"]
    assert temporal._rules({**flat, "night_flow_ratio": 1.2, "loss_change_frac": 0.05}) == ["physical_loss_suspected"]
    assert temporal._rules({**flat, "metered_ratio": 1.1, "inflow_ratio": 1.3, "night_flow_ratio": 1.5, "loss_change_frac": 0.2}) == \
        ["physical_loss_suspected", "demand_plus_loss"]
    assert temporal._rules({k: float("nan") for k in flat}) == []


def test_validation_reports_conformal_set_coverage():
    from app import validation
    s = store()
    ctx = build_ctx(s)
    t = validation.build(s, {"temporal": temporal.run(ctx)})["organizer_tags"]
    assert t["scored"] == 5 and t["correct"] >= 4 and t["in_set"] == t["scored"]  # every tag inside the 90% set
    surge = next(r for r in t["rows"] if r["tag"] == "heat_demand_surge")  # +7% metered and inflow: borderline
    assert "demand_surge" in surge["conformal_set"] and surge["in_set"]
