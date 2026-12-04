"""Case workflow (app/cases.py + app/routes_cases.py), memory-only store, no Supabase.

    docker compose run --rm api pytest -q tests/test_cases.py
"""

import csv
import io
import logging
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.main as main
from app import cases as cs
from app.db import Supabase
from app.routes_cases import router
from app.store import Store

logging.getLogger("probaho").setLevel(logging.ERROR)
DMA, DMA2 = "DMA-GUL-014", "DMA-MDP-007"
COORD = {"actor_role": "coordinator", "actor": "Rahim"}
CREW = {"actor_role": "crew_lead", "actor": "Karim"}
NRW = {"actor_role": "nrw_analyst", "actor": "Sadia"}


def item(dma, review=False, conf=0.8):
    return {"rank": 1, "dma_id": dma, "priority": 0.8, "confidence": conf, "confidence_band": "high", "review_required": review,
            "review_reasons": ["reports without metric support"] if review else [], "pattern": "physical_loss", "pattern_label": "Night-flow uplift",
            "next_step": {"key": "acoustic_survey", "label": "Acoustic crew: verify before excavation", "crew_type": "acoustic_survey", "why": ""},
            "evidence_card": {"header": f"PRIORITY CASE: {dma} | Rank #1", "evidence": "+18% vs baseline"}, "crew_suggestion": None}


@pytest.fixture(scope="module")
def store():
    s = Store(Path("/data/pack"), Supabase(None, None))
    s.boot()
    return s


@pytest.fixture()
def api(store, monkeypatch):
    store.case_book = cs.CaseBook(store)  # a clean book per test
    queue_state = {"review": False, "conf": 0.8}
    monkeypatch.setattr(main, "store", store, raising=False)
    monkeypatch.setattr(main, "queue", lambda: {"policy_version": "fusion-1.0", "items": [item(DMA, queue_state["review"], queue_state["conf"]), item(DMA2)]}, raising=False)
    app = FastAPI()
    app.include_router(router)
    c = TestClient(app)
    c.queue_state = queue_state
    return c


def open_case(api, dma=DMA, **kw):
    r = api.post("/api/cases", json={"dma_id": dma, **COORD, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def act(api, cid, action, who=COORD, **kw):
    return api.post(f"/api/cases/{cid}/actions", json={"action": action, **who, **kw})


def test_lifecycle_happy_path_and_audit(api):
    c = open_case(api)
    cid = c["case_id"]
    assert cid == "CASE-0001" and c["status"] == "open" and c["owner"] == "Rahim"
    assert c["opened_from"]["priority"] == 0.8 and c["opened_from"]["policy_version"] == "fusion-1.0"
    assert c["next_step"].startswith("Acoustic")
    r = act(api, cid, "assign", owner="CREW-N1")
    assert r.status_code == 200, r.text
    assert r.json()["owner"] == "CREW-N1" and "Night" in r.json()["sent_to"]
    assert act(api, cid, "acknowledge", CREW).json()["status"] == "acknowledged"
    assert act(api, cid, "start", CREW).json()["status"] == "in_progress"
    r = act(api, cid, "resolve", CREW, resolution_code="leak_repaired", note="main repaired")
    assert r.json()["status"] == "resolved" and r.json()["resolution_code"] == "leak_repaired"
    audit = r.json()["audit"]
    assert [a["seq"] for a in audit] == [1, 2, 3, 4, 5]
    assert [a["action"] for a in audit] == ["open", "assign", "acknowledge", "start", "resolve"]
    assert [(a["from_status"], a["to_status"]) for a in audit][1:] == [("open", "assigned"), ("assigned", "acknowledged"), ("acknowledged", "in_progress"), ("in_progress", "resolved")]
    assert all(a["evidence_hash"] == audit[0]["evidence_hash"] and a["at"] and a["actor"] for a in audit)
    assert api.get(f"/api/cases/{cid}").json()["audit"] == audit
    assert act(api, cid, "reopen").json()["status"] == "open"  # reopen from resolved


def test_illegal_transition_is_409(api):
    cid = open_case(api)["case_id"]
    r = act(api, cid, "start", CREW)  # open -> in_progress is not allowed
    assert r.status_code == 409 and "open" in r.json()["detail"]
    assert act(api, cid, "reopen").status_code == 409
    assert api.get(f"/api/cases/{cid}").json()["audit"][-1]["action"] == "open"  # nothing was recorded


def test_wrong_role_is_403(api):
    r = api.post("/api/cases", json={"dma_id": DMA, **CREW})
    assert r.status_code == 403
    cid = open_case(api)["case_id"]
    assert act(api, cid, "assign", CREW, owner="CREW-N1").status_code == 403
    assert act(api, cid, "false_positive", COORD, false_positive_reason="x").status_code == 403
    assert act(api, cid, "resolve", NRW, resolution_code="x").status_code == 403


def test_review_required_needs_acknowledgement(api):
    api.queue_state["review"] = True
    r = api.post("/api/cases", json={"dma_id": DMA, **COORD})
    assert r.status_code == 422 and "review_acknowledged" in r.json()["detail"]
    cid = open_case(api, review_acknowledged=True)["case_id"]
    assert act(api, cid, "assign", owner="CREW-N1").status_code == 200  # acknowledged at opening carries over
    api.queue_state.update(review=False, conf=0.4)  # low confidence needs it as well
    r = api.post("/api/cases", json={"dma_id": DMA2, **COORD})
    assert r.status_code == 201  # DMA2's item is fine; only DMA is low-confidence
    assert api.post("/api/cases", json={"dma_id": DMA, **COORD}).status_code == 409  # one active case per DMA


def test_assign_requires_ack_when_not_given_at_open(api):
    api.queue_state["conf"] = 0.3
    cid = open_case(api, review_acknowledged=True)["case_id"]
    store_case = cs.book(main.store).cases[cid]
    store_case["review_acknowledged"] = False
    assert act(api, cid, "assign", owner="CREW-N1").status_code == 422
    assert act(api, cid, "assign", owner="CREW-N1", review_acknowledged=True).status_code == 200


def test_validation_errors(api):
    cid = open_case(api)["case_id"]
    assert api.post("/api/cases", json={"dma_id": "nope", **COORD}).status_code == 422
    assert act(api, cid, "note", {"actor_role": "crew_lead", "actor": "   "}, note="x").status_code == 422  # blank name
    assert api.post("/api/cases", json={"dma_id": "DMA-ZZZ-999", **COORD}).status_code == 404
    assert api.get("/api/cases/CASE-9999").status_code == 404
    assert act(api, cid, "assign").status_code == 422  # no owner
    assert act(api, cid, "assign", owner="CREW-NOPE").status_code == 422
    assert act(api, cid, "escalate").status_code == 422  # note required
    assert act(api, cid, "false_positive", NRW).status_code == 422  # reason required
    assert act(api, cid, "dance").status_code == 422
    assert api.get("/api/cases?status=weird").status_code == 422


def test_false_positive_escalate_note_and_listing(api):
    a, b = open_case(api)["case_id"], open_case(api, DMA2)["case_id"]
    r = act(api, a, "false_positive", NRW, false_positive_reason="meter fault, no loss")
    assert r.json()["status"] == "false_positive" and r.json()["false_positive_reason"] == "meter fault, no loss"
    assert act(api, b, "note", CREW, note="called reporters").json()["status"] == "open"
    assert act(api, b, "escalate", note="needs zone engineer").json()["status"] == "escalated"
    listing = api.get("/api/cases").json()
    assert listing["total"] == 2 and listing["counts"]["escalated"] == 1 and listing["counts"]["false_positive"] == 1
    assert [c["case_id"] for c in api.get(f"/api/cases?dma_id={DMA}").json()["cases"]] == [a]
    assert api.get("/api/cases?status=escalated").json()["total"] == 1
    assert api.get(f"/api/cases/{b}").json()["available_actions"]["coordinator"] == ["close", "note"]


def test_export_csv_and_json(api):
    cid = open_case(api)["case_id"]
    act(api, cid, "assign", owner="CREW-N1", note="=HYPERLINK(\"http://x\")")
    j = api.get("/api/cases/export?format=json")
    assert j.status_code == 200 and "attachment" in j.headers["content-disposition"]
    assert j.json()["cases"][0]["case_id"] == cid and len(j.json()["cases"][0]["audit"]) == 2
    rows = list(csv.DictReader(io.StringIO(api.get("/api/cases/export?format=csv").text)))
    assert [r["action"] for r in rows] == ["open", "assign"] and rows[1]["case_status"] == "assigned" and rows[0]["evidence_hash"]
    assert rows[1]["note"].startswith("'=")  # a formula in free text stays text when opened in Excel
    assert api.get("/api/cases/export?format=xml").status_code == 422


def test_work_order_closed_closes_the_right_case(api, store):
    a, b = open_case(api)["case_id"], open_case(api, DMA2)["case_id"]
    act(api, a, "assign", owner="CREW-N1")
    wo = {"wo_id": "WO-8831", "dma_id": DMA, "type": "suspected_leak", "status": "closed", "resolution_code": "leak_repaired"}
    assert cs.on_work_order_closed(store, {**wo, "status": "in_progress"}) == []  # an update that does not close the order
    assert cs.on_work_order_closed(store, {**wo, "type": "meter_audit"}) == []  # unlinked, not a leak order
    assert cs.on_work_order_closed(store, {**wo, "dma_id": "DMA-ZZZ-999"}) == []
    assert cs.on_work_order_closed(store, wo, {"notes": "clamped joint"}) == [a]  # scenario E passes its audit with "notes"
    ca = api.get(f"/api/cases/{a}").json()
    assert ca["status"] == "resolved" and ca["resolution_code"] == "leak_repaired" and ca["work_order_id"] == "WO-8831"
    last = ca["audit"][-1]
    assert last["note"] == "clamped joint"
    assert last["actor"] == cs.SYSTEM_ACTOR and last["actor_role"] == "system" and last["from_status"] == "assigned" and last["to_status"] == "resolved"
    assert api.get(f"/api/cases/{b}").json()["status"] == "open"  # other DMA untouched
    assert cs.on_work_order_closed(store, wo) == []  # already resolved: nothing happens twice


def test_linked_work_order_closes_non_leak_order(api, store):
    cid = open_case(api)["case_id"]
    act(api, cid, "assign", owner="CREW-N1", work_order_id="WO-9999")
    act(api, cid, "escalate", note="zone engineer")  # escalated is still active: its order closing resolves it
    closed = {"dma_id": DMA, "type": "pressure_survey", "status": "closed"}
    assert cs.on_work_order_closed(store, {**closed, "wo_id": "WO-1"}) == []  # a different order
    assert cs.on_work_order_closed(store, {**closed, "wo_id": "WO-9999"}) == [cid]


def test_snapshot_uses_fusion_when_main_has_no_queue(api, monkeypatch):
    monkeypatch.delattr(main, "queue")
    c = open_case(api, review_acknowledged=True)  # the real fused queue item for DMA-GUL-014
    of = c["opened_from"]
    assert of["source"] == "queue" and isinstance(of["rank"], int) and of["policy_version"] and of["evidence_card"]["header"].endswith(f"#{of['rank']}")


def test_fallback_snapshot_when_queue_cannot_be_built(api, monkeypatch):
    from app import fusion

    monkeypatch.delattr(main, "queue")
    monkeypatch.setattr(fusion, "build_queue", lambda *a: 1 / 0)
    monkeypatch.setattr(main, "intelligence", lambda: {"roles": {}}, raising=False)
    r = api.post("/api/cases", json={"dma_id": DMA, **COORD})
    assert r.status_code == 422  # fallback snapshot is review-required, so it needs the acknowledgement
    c = open_case(api, review_acknowledged=True)
    assert c["opened_from"]["source"] == "role_summaries" and c["opened_from"]["priority"] is None


def test_database_failure_never_fails_a_request(store, monkeypatch):
    class Down(Supabase):
        usable = True

        def upsert(self, *a, **k):
            from app.db import DbError
            raise DbError("boom")

        def select_all(self, *a, **k):  # readable, but every write fails
            return []

    store2 = Store(Path("/data/pack"), Supabase(None, None))
    store2.boot()
    store2.db = Down("http://x", "k")
    b = cs.CaseBook(store2)
    c = b.open(DMA, cs.snapshot_from_queue_item(item(DMA), "p"), "coordinator", "Rahim", None, False)
    assert c["db_sync"] == "pending" and c["case_id"] in b.pending
    store2.case_book = b
    cs.reset(store2)
    assert not b.cases and not b.audit and not b.pending


def test_numbering_waits_for_the_stored_cases_and_owed_reset_holds_writes(monkeypatch):
    """A failed load must not restart numbering at CASE-0001 (it would overwrite a stored case), and while a reset is
    still owed to the database a case write must stay pending (the delayed probaho_reset would wipe it)."""
    from app.db import DbError

    stored = [{"case_id": "CASE-0007", "dma_id": "DMA-MDP-007", "status": "resolved", "opened_from": {}, "owner_role": "coordinator", "owner": "x"}]
    state = {"up": False, "writes": 0}

    class Flaky(Supabase):
        usable = True

        def select_all(self, table, **k):
            if not state["up"]:
                raise DbError("down")
            return stored if table == "cases" else []

        def upsert(self, *a, **k):
            state["writes"] += 1

    s2 = Store(Path("/data/pack"), Supabase(None, None))
    s2.boot()
    s2.db = Flaky("http://x", "k")
    b = cs.CaseBook(s2)
    b.load()
    with pytest.raises(cs.CaseError) as e:
        b.open(DMA, cs.snapshot_from_queue_item(item(DMA), "p"), "coordinator", "Rahim", None, False)
    assert e.value.status == 503 and not b.cases
    state["up"] = True
    c = b.open(DMA, cs.snapshot_from_queue_item(item(DMA), "p"), "coordinator", "Rahim", None, False)
    assert c["case_id"] == "CASE-0008" and "CASE-0007" in b.cases and c["db_sync"] == "synced"
    s2.pending_reset = True
    before = state["writes"]
    assert b._persist({c["case_id"]}) == "pending" and state["writes"] == before and c["case_id"] in b.pending
