"""HTTP routes for the case workflow (see cases.py). Mounted by main.py: app.include_router(routes_cases.router)."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, StringConstraints

from . import cases as cs
from .logs import log_event

router = APIRouter()
Role = Literal["coordinator", "crew_lead", "nrw_analyst"]
Actor = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]  # "   " is not a name


class OpenCase(BaseModel):
    dma_id: str = Field(pattern=r"^DMA-[A-Z]{3}-[0-9]{3}$")
    actor_role: Role
    actor: Actor
    note: str | None = Field(None, max_length=1000)
    review_acknowledged: bool = False


class CaseAction(BaseModel):
    action: Literal["assign", "acknowledge", "start", "resolve", "escalate", "close", "false_positive", "reopen", "note"]
    actor_role: Role
    actor: Actor
    note: str | None = Field(None, max_length=1000)
    owner: str | None = Field(None, max_length=80)
    owner_role: Role | None = None
    sent_to: str | None = Field(None, max_length=160)
    next_step: str | None = Field(None, max_length=300)
    work_order_id: str | None = Field(None, max_length=40)
    review_acknowledged: bool = False
    resolution_code: str | None = Field(None, max_length=80)
    false_positive_reason: str | None = Field(None, max_length=500)


def _book() -> cs.CaseBook:
    from . import main as m  # lazy: main imports this module

    return cs.book(m.store)


def _snapshot(dma_id: str) -> dict:
    """The queue item as the human sees it now: main's queue function, else fusion directly (same
    inputs as GET /api/queue), and the role summaries only if the fused queue cannot be built."""
    from . import main as m

    def fused() -> dict:
        from . import fusion, roles as roles_mod

        return fusion.build_queue(roles_mod.build_ctx(m.store), m.intelligence()["roles"])

    getters = [getattr(m, n) for n in ("queue", "get_queue", "queue_response") if callable(getattr(m, n, None))] + [fused]
    for get in getters:
        try:
            q = get()
            item = next((i for i in q["items"] if i["dma_id"] == dma_id), None) if isinstance(q, dict) else None
            if item:
                return cs.snapshot_from_queue_item(item, q.get("policy_version"))
        except Exception as e:  # noqa: BLE001 — a broken queue must not stop a human opening a case
            log_event("cases.queue_unavailable", level="warning", error=f"{type(e).__name__}: {str(e)[:200]}")
    return cs.snapshot_from_roles(dma_id, m.intelligence()["roles"])


def _run(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except cs.CaseError as e:
        raise HTTPException(e.status, e.message) from None


@router.get("/api/cases")
def list_cases(status: str | None = Query(None), dma_id: str | None = Query(None)) -> dict:
    if status and status not in cs.STATUSES:
        raise HTTPException(422, f"status must be one of: {', '.join(cs.STATUSES)}")
    b = _book()
    rows = b.list(status, dma_id)
    return {"clock": b.store.clock(), "total": len(rows), "counts": {s: sum(1 for c in rows if c["status"] == s) for s in cs.STATUSES}, "cases": rows}


# registered before /{case_id} so "export" is not read as an id
@router.get("/api/cases/export")
def export_cases(format: Literal["csv", "json"] = "json") -> Response:
    data = _book().export()
    if format == "csv":
        return Response(cs.export_csv(data), media_type="text/csv", headers={"Content-Disposition": 'attachment; filename="probaho_case_audit.csv"'})
    return JSONResponse(data, headers={"Content-Disposition": 'attachment; filename="probaho_case_audit.json"'})


@router.get("/api/cases/{case_id}")
def get_case(case_id: str) -> dict:
    b = _book()
    return b.view(_run(b.get, case_id), True)


@router.post("/api/cases", status_code=201)
def open_case(req: OpenCase) -> dict:
    b = _book()
    if req.dma_id not in b.store.dma_ids():
        raise HTTPException(404, f"{req.dma_id} is not in dma_master")
    return _run(b.open, req.dma_id, _snapshot(req.dma_id), req.actor_role, req.actor.strip(), req.note, req.review_acknowledged)


@router.post("/api/cases/{case_id}/actions")
def case_action(case_id: str, req: CaseAction) -> dict:
    return _run(
        _book().act, case_id, req.action, req.actor_role, req.actor.strip(), note=req.note, owner=req.owner, owner_role=req.owner_role,
        sent_to=req.sent_to, next_step=req.next_step, work_order_id=req.work_order_id, review_ack=req.review_acknowledged,
        resolution_code=req.resolution_code, false_positive_reason=req.false_positive_reason,
    )
