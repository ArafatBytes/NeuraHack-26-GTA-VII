"""Ingest tests against the organizers' real Data_Pack files.

Run inside the API container (the Data_Pack is mounted at /data/pack):
    docker compose run --rm api pytest -q
"""

import os

os.environ.pop("SUPABASE_URL", None)  # tests never touch the real database
os.environ.setdefault("DATA_PACK_DIR", "/data/pack")

import pytest
from fastapi.testclient import TestClient

from app.logs import redact
from app.main import app


@pytest.fixture(scope="module")
def api():
    with TestClient(app) as c:
        c.post("/api/admin/reset")
        yield c


def entity(summary, name):
    return next(e for e in summary["entities"] if e["entity"] == name)


def test_baseline_loads_every_source_type(api):
    s = api.get("/api/ingest/summary").json()
    rows = {e["entity"]: e["rows"] for e in s["entities"]}
    assert rows == {
        "dma_master": 8, "dma_metrics": 480 + 17, "citizen_reports": 5, "work_orders": 4, "pressure_events": 3,
        "critical_sites": 5, "crews": 5, "landmark_gazetteer": 8, "dma_boundaries": 8,
    }
    assert entity(s, "dma_metrics")["by_source"] == {"generated_v1": 480, "starter": 17}
    assert entity(s, "dma_boundaries")["by_source"] == {"starter": 2, "generated_v1": 6}
    assert s["totals"]["rejected_rows"] == 0


def test_platform_clock_is_latest_ingested_event(api):
    clock = api.get("/api/ingest/summary").json()["clock"]
    assert clock["now"] == "2025-12-01T16:14:00Z"  # RPT-1003, the latest citizen report
    assert clock["local"].startswith("2025-12-01 22:14")
    assert "RPT-1003" in clock["basis"]


def test_ground_truth_never_reaches_live_rows(api):
    gul = api.get("/api/dmas/DMA-GUL-014/metrics").json()
    assert all("ground_truth_tag" not in m for m in gul)
    assert api.get("/api/ingest/summary").json()["totals"]["ground_truth_quarantined"] == 5


def test_documented_quirks_are_coerced(api):
    wos = {w["wo_id"]: w for w in api.get("/api/data/work_orders").json()}
    assert wos["WO-9100"]["assignee_role"] is None  # literal "null" in the CSV
    assert wos["WO-8831"]["assignee_role"] == "crew_lead_night"
    dhn = [m for m in api.get("/api/dmas/DMA-DHN-003/metrics").json() if m["ts"] == "2025-11-30T00:00:00Z"][0]
    assert dhn["data_quality_flags"] == ["billing_batch"]  # string in CSV, array in the schema
    pe = {p["event_id"]: p for p in api.get("/api/data/pressure_events").json()}
    assert pe["PE-4401"]["ts_end"] is None  # empty: still ongoing
    assert isinstance(api.get("/api/data/crews").json()[0]["max_jobs_per_shift"], int)


def test_invalid_ingest_rejects_all_six_rows_with_reasons(api):
    r = api.post("/api/ingest/samples/invalid").json()
    assert (r["accepted"], r["rejected"]) == (0, 6)
    codes = {x["row_number"]: [c["code"] for c in x["reasons"]] for x in r["rejections"]}
    assert codes == {
        2: ["out_of_range"],       # metered_consumption_kl -50.0
        3: ["bad_timestamp"],      # not-a-timestamp
        4: ["unknown_dma"],        # DMA-XXX-999
        5: ["unknown_value"],      # unknown_flag
        6: ["wrong_type"],         # abc
        7: ["missing_field"],      # empty dma_id
    }
    logged = api.get("/api/ingest/rejections").json()
    assert sum(1 for x in logged if x["filename"] == "invalid_ingest.csv") >= 6


def test_holdout_is_completed_and_marked_estimated(api):
    r = api.post("/api/ingest/samples/holdout").json()
    assert r["batch"]["accepted"] == 2 and r["batch"]["rejected"] == 0
    brd = [m for m in api.get("/api/dmas/DMA-BRD-005/metrics").json() if m["ts"] == "2025-12-02T00:00:00Z"][0]
    assert brd["night_flow_kl_h"] == 14.2
    assert brd["metered_consumption_kl"] == 378.0 and brd["inflow_kl"] == 400.0  # from the 1 Dec row
    assert brd["data_quality_flags"] == ["estimated"] and brd["source"] == "holdout"
    imputed = {f["field"] for row in r["rows"] for f in row["imputed"]}
    assert imputed == {"metered_consumption_kl", "inflow_kl", "data_quality_flags"}


def test_upload_auto_detects_entity_and_rejects_unknown_report_fields(api):
    csv = (
        "report_id,ts,channel,text,language,landmark,dma_id_hint,lat,lon,duplicate_of\n"
        "RPT-T-1,2025-12-01T17:30:00Z,app,Mirpur e pani nai call 01712345678,en,Mirpur,DMA-NOPE-1,,,\n"
        "RPT-T-2,2025-12-01T17:31:00Z,fax,pani nai,en,,,,,\n"
    )
    r = api.post("/api/ingest/upload", files={"file": ("reports.csv", csv.encode())}, data={"entity": "auto"}).json()
    assert r["entity"] == "citizen_reports"
    assert (r["accepted"], r["rejected"]) == (1, 1)
    assert r["rejections"][0]["reasons"][0]["code"] == "unknown_value"  # channel 'fax'
    assert any(w["code"] == "unknown_dma_hint" for w in r["warnings"])
    rejected_preview = r["rejections"][0]["row_preview"]
    assert rejected_preview["channel"] == "fax"
    api.post("/api/admin/reset")


def test_unreadable_upload_is_rejected_whole(api):
    r = api.post("/api/ingest/upload", files={"file": ("x.csv", b"\xff\xfe\x00garbage")}, data={"entity": "auto"}).json()
    assert r["accepted"] == 0 and r["error"]


def test_dmas_have_geometry_with_generated_flag(api):
    dmas = {d["dma_id"]: d for d in api.get("/api/dmas").json()}
    assert dmas["DMA-GUL-014"]["boundary"]["generated"] is False
    assert dmas["DMA-UTT-011"]["boundary"]["generated"] is True
    ring = dmas["DMA-UTT-011"]["boundary"]["geometry"]["coordinates"][0]
    assert ring[0] == ring[-1] and len(ring) == 5


def test_pii_redaction():
    out = redact({"text": "call 01712345678 or +8801812345678, mail a.b@x.com, ০১৭১২৩৪৫৬৭৮"})
    assert "0171" not in out["text"] and "@" not in out["text"] and "০১৭" not in out["text"]


# ---------- regressions from the Phase 1 adversarial review ----------

METRIC_HEADER = "dma_id,ts,metered_consumption_kl,night_flow_kl_h,inflow_kl,data_quality_flags\n"


def upload(api, name, body, entity="auto"):
    r = api.post("/api/ingest/upload", files={"file": (name, body if isinstance(body, bytes) else body.encode())}, data={"entity": entity})
    assert r.status_code == 200, r.text
    return r.json()


def codes(r):
    return {c["code"] for x in r["rejections"] for c in x["reasons"]}


def test_non_finite_numbers_are_rejected(api):
    r = upload(api, "nan.csv", METRIC_HEADER + "DMA-UTT-011,2025-11-15T00:00:00Z,NaN,inf,405,ok\nDMA-UTT-011,2025-11-16T00:00:00Z,1e400,11,405,ok\n")
    assert (r["accepted"], r["rejected"]) == (0, 2) and codes(r) == {"wrong_type"}
    j = upload(api, "nan.json", '[{"dma_id":"DMA-UTT-011","ts":"2025-11-15T00:00:00Z","metered_consumption_kl":NaN,"night_flow_kl_h":Infinity,"data_quality_flags":["ok"]},'
                                '{"dma_id":"DMA-UTT-011","ts":"2025-11-16T00:00:00Z","metered_consumption_kl":1e400,"night_flow_kl_h":11,"data_quality_flags":["ok"]}]')
    assert (j["accepted"], j["rejected"]) == (0, 2)
    assert j["rejections"][0]["row_number"] == 1  # JSON records count from 1


def test_bad_and_future_years_are_rejected_and_health_survives(api):
    r = upload(api, "years.csv", "report_id,ts,channel,text,language\nR-Y1,0999-01-01T00:00:00Z,app,t,en\nR-Y2,0001-01-01T00:00:00+01:00,app,t,en\nR-Y3,2099-01-01T00:00:00Z,app,t,en\n")
    assert r["accepted"] == 0 and r["rejected"] == 3
    assert codes(r) == {"bad_timestamp", "future_timestamp"}
    assert api.get("/api/health").status_code == 200
    assert api.get("/api/ingest/summary").json()["clock"]["now"] == "2025-12-01T16:14:00Z"


def test_ragged_row_is_rejected_not_shifted(api):
    r = upload(api, "ragged.csv", METRIC_HEADER + "DMA-UTT-011,2025-11-15T00:00:00Z,398,11,405,ok,physical_leak_onset,extra\n", entity="dma_metrics")
    assert r["rejected"] == 1 and "column_count_mismatch" in codes(r)


def test_unreadable_inputs_become_logged_rejections(api):
    for name, body in [("deep.json", b"[" * 200000), ("wide.csv", ("," * 500 + "\n").encode()), ("bad.geojson", b'{"type":"FeatureCollection","features":[1,"x",{"properties":[]}]}')]:
        r = upload(api, name, body)
        assert r["accepted"] == 0 and r["rejected"] >= 1, name


def test_geojson_is_auto_detected(api):
    r = upload(api, "dma_boundaries.geojson", open("/data/pack/samples/dma_boundaries.geojson", "rb").read())
    assert r["entity"] == "dma_boundaries" and r["accepted"] == 2 and r["rejected"] == 0
    api.post("/api/admin/reset")


def test_phone_formats_are_redacted():
    for phone in ["01712345678", "+8801712345678", "+880 1712-345678", "01712 345678", "০১৭১২৩৪৫৬৭৮", "+৮৮০১৭১২৩৪৫৬৭৮"]:
        assert redact(f"call {phone} now") == "call [phone] now", phone
    assert redact({"01712345678": "x"}) == {"[phone]": "x"}
    assert redact("2025-12-01T16:14:00Z DMA-GUL-014 23.7563") == "2025-12-01T16:14:00Z DMA-GUL-014 23.7563"
