"""Observability + chaos (app/observability.py): metrics, events, summary, simulated database outage.

Run (prometheus-client is only in a rebuilt image, so install it for a throwaway container):
    docker run --rm -e SUPABASE_URL= -e SUPABASE_SERVICE_ROLE_KEY= -v <repo>/backend/app:/srv/app -v <repo>/backend/tests:/srv/tests \
      -v <repo>/Data_Pack/Data_Pack:/data/pack:ro neurahack-26-gta-vii-api sh -c "pip install -q prometheus-client==0.26.0 && pytest -q tests/test_observability.py"
"""

import os

os.environ.setdefault("DATA_PACK_DIR", "/data/pack")

from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.main as m
from app import logs, observability as obs
from app.db import Supabase
from app.logs import log_event
from app.store import Store

PACK = Path("/data/pack")


def mock_db() -> Supabase:
    """An 'enabled' Supabase whose network is a mock that accepts everything."""
    db = Supabase("http://supabase.test", "key")
    db.client = httpx.Client(base_url="http://supabase.test/rest/v1", transport=httpx.MockTransport(lambda r: httpx.Response(200, json=[], headers={"content-range": "*/0"})))
    return db


@pytest.fixture()
def api(monkeypatch):
    store = Store(PACK, mock_db())
    store.boot()
    monkeypatch.setattr(m, "store", store)
    app = FastAPI()

    @app.get("/boom")
    def boom():
        raise RuntimeError("x")

    @app.get("/dmas/{dma_id}")
    def one(dma_id: str):
        return {"id": dma_id}

    obs.install(app)
    obs.CHAOS_FLAGS["db_down"] = False
    yield TestClient(app, raise_server_exceptions=False), store
    obs.CHAOS_FLAGS["db_down"] = False


def test_percentile_nearest_rank():
    v = list(range(1, 101))
    assert obs.percentile(v, 0.5) == 50 and obs.percentile(v, 0.95) == 95 and obs.percentile(v, 0.99) == 99
    assert obs.percentile([], 0.5) is None and obs.percentile([7], 0.95) == 7


def test_requests_counted_by_route_template_and_errors_reported(api):
    c, _ = api
    before = obs.summary()["requests"]
    for i in range(3):
        assert c.get(f"/dmas/DMA-{i}").status_code == 200
    assert c.get("/boom").status_code == 500
    s = obs.summary()
    assert s["requests"]["total"] - before["total"] == 4
    assert s["requests"]["errors_5xx"] - before["errors_5xx"] == 1
    assert 0 < s["requests"]["error_rate"] <= 1
    routes = {r["route"]: r for r in s["routes"]}
    assert routes["/dmas/{dma_id}"]["count"] >= 3  # one series, not one per id
    assert not any("DMA-1" in r for r in routes)
    text = c.get("/metrics").text
    assert 'probaho_http_requests_total{method="GET",route="/dmas/{dma_id}",status="200"}' in text
    assert "probaho_http_request_duration_seconds_bucket" in text


def test_own_polling_endpoints_are_not_counted(api):
    c, _ = api
    n = obs.summary()["requests"]["total"]
    c.get("/api/events"), c.get("/api/metrics/summary"), c.get("/metrics")
    assert obs.summary()["requests"]["total"] == n


def test_events_are_redacted_filterable_newest_first(api):
    c, _ = api
    log_event("case.opened", who="a@b.com", phone="01712345678")
    log_event("ingest.batch", entity="x", accepted=1, rejected=0, source="t", ms=1)
    ev = c.get("/api/events?limit=5").json()["events"]
    assert ev[0]["event"] == "ingest.batch" and ev[1]["event"] == "case.opened"
    assert "a@b.com" not in str(ev) and "01712345678" not in str(ev)
    assert all(e["event"].startswith("case") for e in c.get("/api/events?type=case").json()["events"])
    assert c.get("/api/events?type=ingest.batch").json()["events"][0]["event"] == "ingest.batch"


def test_ingest_and_role_events_feed_metrics(api):
    c, store = api
    base = dict(obs._ingest)
    store.ingest_bytes("dma_metrics", (PACK / "samples/invalid_ingest.csv").read_bytes(), filename="invalid_ingest.csv", source="sample_test")
    assert obs._ingest["rejected"] > base["rejected"] and obs._ingest["batches"] == base["batches"] + 1
    log_event("role.run", role="temporal", status="ok", ms=42.0)
    log_event("fusion.queue", ms=9.5, ranker="fusion", policy_version="fusion-1.0")
    s = c.get("/api/metrics/summary").json()
    assert s["roles"]["temporal"]["last_ms"] == 42.0 and s["fusion"]["ranker"] == "fusion"
    text = c.get("/metrics").text
    assert 'probaho_role_runs_total{role="temporal",status="ok"}' in text
    assert "probaho_ingest_rows_rejected_total" in text
    assert 'probaho_db_status{status="connected"} 1.0' in text


def test_odd_events_still_counted(api):
    """An unreadable file (entity None) and a role that never ran (ms None) must still update the summary."""
    c, store = api
    base = dict(obs._ingest)
    store.ingest_bytes(None, b"\x00\x01 not a csv", filename="junk.bin", source="upload")
    assert obs._ingest["batches"] == base["batches"] + 1
    runs = obs._roles.get("ghost", {}).get("runs", 0)
    log_event("role.run", role="ghost", status="down", ms=None)
    assert obs._roles["ghost"]["runs"] == runs + 1 and obs._roles["ghost"]["last_status"] == "down"


def test_subscriber_failure_never_breaks_logging():
    logs.subscribe(lambda r: 1 / 0)
    try:
        log_event("x.y")  # must not raise
    finally:
        logs._subscribers.pop()


def test_db_outage_goes_memory_only_then_resyncs(api):
    c, store = api
    assert store.db.status == "connected"
    r = c.post("/api/admin/chaos/db", json={"down": True}).json()
    assert r["db_down"] and r["db"]["status"] == "unreachable" and "simulated" in r["db"]["detail"]
    assert c.get("/api/admin/chaos").json()["db_down"] is True
    b = store.ingest_bytes("dma_metrics", (PACK / "samples/invalid_ingest.csv").read_bytes(), filename="invalid_ingest.csv", source="sample_test")
    assert b.db_sync == "memory_only" and store.db_state()["pending_sync"]  # accepted rows are kept, writes are queued
    assert 'probaho_chaos_flag{flag="db_down"} 1.0' in c.get("/metrics").text
    r = c.post("/api/admin/chaos/db", json={"down": False}).json()
    assert r["db"]["status"] == "connected" and r["synced"] is True and not r["db"]["pending_sync"]
    types = [e["event"] for e in logs.recent(20)]
    assert "chaos.db" in types


def test_chaos_db_without_supabase_says_so(monkeypatch):
    store = Store(PACK, Supabase(None, None))
    store.boot()
    monkeypatch.setattr(m, "store", store)
    app = FastAPI()
    obs.install(app)
    r = TestClient(app).post("/api/admin/chaos/db", json={"down": True}).json()
    obs.CHAOS_FLAGS["db_down"] = False
    assert r["db_configured"] is False and "memory-only" in r["note"]


def test_loadtest_latest_honest_when_absent(api, tmp_path, monkeypatch):
    c, _ = api
    monkeypatch.setattr(obs, "LOADTEST_FILE", tmp_path / "none.json")
    assert c.get("/api/loadtest/latest").json() == {"available": False}
    f = tmp_path / "s.json"
    f.write_text('{"requests": 5}')
    monkeypatch.setattr(obs, "LOADTEST_FILE", f)
    assert c.get("/api/loadtest/latest").json() == {"available": True, "requests": 5}
