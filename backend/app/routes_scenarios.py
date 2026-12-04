"""Scenario replay endpoints. Mounted by main.py with `app.include_router(routes_scenarios.router)`."""

from __future__ import annotations

from fastapi import APIRouter, Body, HTTPException

from . import scenarios

router = APIRouter()


def _store():
    from . import main as m  # lazy: main imports this module

    return m.store


@router.get("/api/scenarios")
def list_scenarios() -> dict:
    s = _store()
    return {"scenarios": scenarios.catalog(s), "applied": sorted(s.scenarios_applied), "demo_picks": ["B", "C"], "clock": s.clock()}


@router.post("/api/scenarios/replay")
def replay(body: dict = Body(...)) -> dict:
    """Body: {"ids": ["B", "C"]} or {"id": "B"}. Applied in the order given; the result is the same either way."""
    ids = body.get("ids", body.get("id"))
    ids = [ids] if isinstance(ids, str) else ids
    if not isinstance(ids, list) or not all(isinstance(i, str) for i in ids):
        raise HTTPException(422, 'send {"ids": ["B", "C"]} or {"id": "B"}')
    try:
        return scenarios.replay(_store(), ids)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None


@router.get("/api/scenarios/state")
def scenario_state() -> dict:
    return scenarios.state(_store())
