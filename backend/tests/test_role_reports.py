"""Role 3 (citizen-report NLP) on the real Data_Pack: baseline, Scenario B burst, and geo review.

Run inside the API container (the Data_Pack is mounted at /data/pack):
    docker compose run --rm api pytest -q tests/test_role_reports.py
"""

import dataclasses
import logging
import time
from pathlib import Path

import pytest

from app.db import Supabase
from app.roles import build_ctx, reports
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)

PACK = Path("/data/pack")
BURST = PACK / "scenarios/scenario_b_report_flood/citizen_reports_burst.csv"
BANNED = ("theft", "illegal", "fraud", "proof", "confirmed leak")


def _store() -> Store:
    s = Store(PACK, Supabase(None, None))
    s.boot()
    return s


@pytest.fixture(scope="module")
def base():
    ctx = build_ctx(_store())
    return ctx, reports.run(ctx)


@pytest.fixture(scope="module")
def burst():
    s = _store()
    s.ingest_bytes("citizen_reports", BURST.read_bytes(), filename=BURST.name, source="scenario_b")
    ctx = build_ctx(s)
    return ctx, reports.run(ctx)


def by_id(res: dict) -> dict:
    return {r["report_id"]: r for r in res["extra"]["reports"]}


def report(ctx, rid: str, text: str, **kw) -> dict:
    return {"report_id": rid, "ts": ctx.clock, "channel": "app", "text": text, "language": "en", "landmark": None,
            "dma_id_hint": None, "lat": None, "lon": None, "duplicate_of": None, **kw}


def test_every_dma_bounded_and_cautious(base, burst):
    for ctx, res in (base, burst):
        assert set(res["dmas"]) == {d["dma_id"] for d in ctx.dmas}
        for e in res["dmas"].values():
            assert 0 <= e["score"] <= 1 and 0 <= e["confidence"] <= reports.CONFIDENCE_CAP
            assert not any(w in " ".join([e["summary"], *e["caveats"]]).lower() for w in BANNED)


def test_lexicon_covers_every_pack_word(burst):
    assert {r["report_id"]: r["unknown_tokens"] for r in burst[1]["extra"]["reports"] if r["unknown_tokens"]} == {}


def test_language_detection_flags_wrong_labels(base):
    reps = by_id(base[1])
    assert {k: (r["language_detected"], r["language_mismatch"]) for k, r in reps.items()} == {
        "RPT-1001": ("bn", False), "RPT-1002": ("en", False), "RPT-1003": ("bn", True),
        "RPT-1010": ("banglish", True), "RPT-1020": ("banglish", True)}


def test_baseline_gul_one_cluster_and_old_reports_outside_window(base):
    res = base[1]
    e = res["dmas"]["DMA-GUL-014"]
    d = e["details"]
    assert e["finding"] == "report_cluster" and d["raw"] == 3 and d["effective"] < 3
    assert [c["report_ids"] for c in d["clusters"]] == [["RPT-1001", "RPT-1002", "RPT-1003"]]
    assert d["duplicates"]["explicit"] == {"RPT-1003": "RPT-1001"} and by_id(res)["RPT-1003"]["weight"] == 0
    for dma, rid in (("DMA-MDP-007", "RPT-1010"), ("DMA-DHN-003", "RPT-1020")):
        x = res["dmas"][dma]
        assert x["finding"] == "no_reports" and x["score"] == 0
        assert x["details"]["last_report"]["report_id"] == rid and x["details"]["last_24h"]["raw"] == 0


def test_scenario_b_burst_counts_little(burst):
    res = burst[1]
    e = res["dmas"]["DMA-DHN-003"]
    d, reps = e["details"], by_id(res)
    assert d["raw"] == 10 and 1.5 <= d["effective"] <= 3.5 and e["confidence"] < 0.4
    assert "8 of 10 reports are social posts; 4 repeat one text" in e["caveats"]
    for rid in ("RPT-B-0005", "RPT-B-0007", "RPT-B-0009"):
        assert (reps[rid]["geo"]["dma_id"], reps[rid]["geo"]["method"]) == ("DMA-DHN-003", "landmark")
    assert reps["RPT-B-0006"]["category"] == "ambiguous"
    assert reps["RPT-B-0003"]["duplicate_of_inferred"] == "RPT-B-0001"  # Bangla and English copy matched
    no_water = next(c for c in d["clusters"] if c["cluster_id"] == "CL-RPT-B-0001")
    assert {"RPT-B-0001", "RPT-B-0002", "RPT-B-0003", "RPT-B-0008", "RPT-B-0010"} <= set(no_water["report_ids"])
    assert no_water["effective"] < 1  # six reports, one social voice plus one reworded social post
    assert res["extra"]["dedup_check"]["recall"] >= 0.8


def test_mirpur_alone_goes_to_review_not_to_a_dma(base):
    ctx = base[0]
    res = reports.run(dataclasses.replace(ctx, reports=[*ctx.reports, report(ctx, "RPT-T-1", "Mirpur e pani nai")]))
    rep = by_id(res)["RPT-T-1"]
    assert rep["geo"]["status"] == "needs_review" and rep["geo"]["candidates"] == ["DMA-MDP-007", "DMA-MDP-019"]
    assert (rep["language_detected"], rep["category"]) == ("banglish", "no_water")
    assert rep["weight"] == 0 and rep["cluster_id"] is None  # held for review, so it weighs nothing anywhere
    assert [r["report_id"] for r in res["extra"]["needs_review"]] == ["RPT-T-1"]
    for dma in rep["geo"]["candidates"]:
        e = res["dmas"][dma]
        assert e["details"]["raw"] == 0 and e["details"]["review"] == ["RPT-T-1"]
        assert any("needs review" in c for c in e["caveats"])


def test_english_endings_and_hint_conflict(base):
    """Banglish case endings must not turn English words into concepts ("like" -> leak, "note" -> no)."""
    ctx = base[0]
    texts = {"T-L": "Water looks like mud near Motijheel", "T-N": "Please note water coming at night Motijheel",
             "T-P": "Pipe leaks near Motijheel"}
    res = by_id(reports.run(dataclasses.replace(ctx, reports=[report(ctx, k, v) for k, v in texts.items()])))
    assert {k: (r["language_detected"], r["category"]) for k, r in res.items()} == {
        "T-L": ("en", "other"), "T-N": ("en", "other"), "T-P": ("en", "leak")}
    # a valid hint wins, and another DMA's landmark is not shown as its place
    geo = by_id(reports.run(dataclasses.replace(ctx, reports=[report(ctx, "T-H", "Dhanmondi 27 e pani nai", dma_id_hint="DMA-GUL-014")])))["T-H"]["geo"]
    assert (geo["dma_id"], geo["method"], geo["place"], geo["landmark_id"]) == ("DMA-GUL-014", "hint", "DMA-GUL-014", None)


def test_empty_inputs_and_speed(base):
    ctx = base[0]
    bare = dataclasses.replace(ctx, reports=[report(ctx, "RPT-T-2", "", channel="social")], gazetteer=[])
    res = reports.run(bare)
    assert all(e["finding"] == "no_reports" for e in res["dmas"].values())
    assert res["extra"]["needs_review"][0]["status"] == "unresolved"
    t0 = time.perf_counter()
    reports.run(ctx)
    assert time.perf_counter() - t0 < 0.5
