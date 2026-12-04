"""GET /api/explain/*: grounded AI briefs. The integrator adds `app.include_router(routes_explain.router)` in main.py."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from . import explain

router = APIRouter()


@router.get("/api/explain/status")
def explain_status() -> dict:
    return explain.status()


@router.get("/api/explain/{dma_id}")
def explain_dma(dma_id: str, refresh: int = 0) -> dict:
    res = explain.explain(dma_id, refresh=bool(refresh))
    if res is None:
        raise HTTPException(404, f"{dma_id} is not in dma_master")
    return res
