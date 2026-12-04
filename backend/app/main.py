"""Probaho API."""

from __future__ import annotations

import os
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

from .db import DbError, Supabase
from .ingest import BOUNDARIES, ENTITIES, MAX_FILE_BYTES
from . import overview as overview_mod
from . import roles as roles_mod
from . import validation as validation_mod
from .logs import log_event
from .store import Store, public

VERSION = "0.3.0"
PHASE = 2
DATA_PACK_DIR = Path(os.environ.get("DATA_PACK_DIR", "/data/pack"))
DB_CHECK_SECONDS = 30
STARTED = time.monotonic()

store: Store | None = None


def _watch_db(stop: threading.Event) -> None:
    """Keep the database status honest without putting a network call in /api/health."""
    while not stop.wait(DB_CHECK_SECONDS):
        try:
            store.db.check()
            # retry on every tick while anything is unsynced: a failed write keeps the status "connected"
            if store.db.usable and (store.pending_sync or store.pending_reset or store.seeded_offline):
                store.sync_all()
        except Exception as e:  # noqa: BLE001 — the watcher must outlive any single failure
            log_event("db.watch_failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")


@asynccontextmanager
async def lifespan(_: FastAPI):
    global store
    t0 = time.perf_counter()
    store = Store(DATA_PACK_DIR, Supabase(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY")))
    store.boot()
    log_event("api.started", version=VERSION, phase=PHASE, loaded_from=store.loaded_from, db=store.db.status, ms=round((time.perf_counter() - t0) * 1000))
    stop = threading.Event()
    if store.db.enabled:
        threading.Thread(target=_watch_db, args=(stop,), daemon=True, name="db-watch").start()
    yield
    stop.set()


app = FastAPI(title="Probaho API", version=VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)


def _pack_summary() -> dict:
    if not (DATA_PACK_DIR / "samples" / "dma_master.csv").is_file():
        return {"found": False, "dmas": 0, "scenarios": 0, "schemas": 0}
    return {
        "found": True,
        "dmas": len(store.dma_ids()),
        "scenarios": sum(1 for p in (DATA_PACK_DIR / "scenarios").glob("scenario_*") if p.is_dir()),
        "schemas": len(list((DATA_PACK_DIR / "schemas").glob("*.schema.json"))),
    }


# ---------- intelligence ----------

_roles_cache: tuple[int, frozenset, dict] | None = None
disabled_roles: set[str] = set()  # chaos control: roles switched off by the operator
_roles_lock = threading.Lock()


def intelligence() -> dict:
    """All role outputs for the current data, computed once per state version."""
    global _roles_cache
    with _roles_lock:
        key = (store.version, frozenset(disabled_roles))
        if _roles_cache is None or _roles_cache[:2] != key:
            t0 = time.perf_counter()
            ctx = roles_mod.build_ctx(store)
            result = roles_mod.run_all(ctx, key[1])
            _roles_cache = (*key, {"clock": store.clock(), "state_version": key[0], "computed_ms": round((time.perf_counter() - t0) * 1000, 1), "roles": result})
        return _roles_cache[2]


def roles_health() -> list[dict]:
    r = intelligence()["roles"]
    return [{k: v.get(k) for k in ("role", "title", "version", "status", "error", "latency_ms")} | {"dmas": len(v.get("dmas", {}))} for v in r.values()]


@app.get("/api/intelligence")
def get_intelligence() -> dict:
    return intelligence()


@app.get("/api/intelligence/roles")
def get_roles() -> list[dict]:
    return roles_health()


@app.get("/api/intelligence/dma/{dma_id}")
def get_intelligence_dma(dma_id: str) -> dict:
    if dma_id not in store.dma_ids():
        raise HTTPException(404, f"{dma_id} is not in dma_master")
    r = intelligence()
    return {"clock": r["clock"], "dma_id": dma_id, "roles": {n: {**{k: v.get(k) for k in ("role", "title", "version", "status", "error")}, "output": v["dmas"].get(dma_id)} for n, v in r["roles"].items()}}


@app.get("/api/validation")
def get_validation() -> dict:
    return validation_mod.build(store, intelligence()["roles"])


@app.get("/api/health")
def health() -> dict:
    s = store.summary()
    return {
        "status": "ok" if store.db.status in ("connected", "disabled") else "degraded",
        "service": "probaho-api",
        "version": VERSION,
        "phase": PHASE,
        "uptime_s": round(time.monotonic() - STARTED),
        "time_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "data_pack": _pack_summary(),
        "db": s["db"],
        "clock": s["clock"],
        "ingest": {**s["totals"], "state_version": s["state_version"], "loaded_from": s["loaded_from"]},
        "roles": roles_health(),
    }


# ---------- ingest ----------


@app.get("/api/ingest/summary")
def ingest_summary() -> dict:
    return store.summary()


@app.get("/api/ingest/batches")
def ingest_batches(limit: int = 100) -> list[dict]:
    return list(store.batches)[: max(1, min(limit, 300))]


@app.get("/api/ingest/rejections")
def ingest_rejections(limit: int = 200) -> list[dict]:
    return [public(r) for r in list(store.rejections)[: max(1, min(limit, 2000))]]


@app.post("/api/ingest/upload")
async def ingest_upload(file: UploadFile = File(...), entity: str = Form("auto")) -> dict:
    if entity not in ("auto", BOUNDARIES.name, *ENTITIES):
        raise HTTPException(422, f"entity must be 'auto' or one of: {', '.join([*ENTITIES, BOUNDARIES.name])}")
    data = await file.read(MAX_FILE_BYTES + 1)
    name = Path(file.filename or "upload").name[:120]
    # ingest (and its database write) runs off the event loop, so a slow database never freezes the API
    b = await run_in_threadpool(store.ingest_bytes, entity, data, filename=name, source="upload")
    return {**b.summary(), "error": b.error, "rejections": [public(r) for r in b.rejections][:200]}


SAMPLES = {
    # the organizers' file of rows that must be rejected and logged
    "invalid": ("dma_metrics", "samples/invalid_ingest.csv"),
}


@app.post("/api/ingest/samples/{name}")
def ingest_sample(name: str) -> dict:
    if name == "holdout":
        return store.run_holdout()
    if name not in SAMPLES:
        raise HTTPException(404, f"unknown sample {name!r}; try one of: invalid, holdout")
    entity, rel = SAMPLES[name]
    path = DATA_PACK_DIR / rel
    b = store.ingest_bytes(entity, path.read_bytes(), filename=path.name, source="sample_test")
    return {**b.summary(), "error": b.error, "rejections": [public(r) for r in b.rejections]}


# ---------- state ----------


@app.post("/api/admin/reset")
def admin_reset() -> dict:
    t0 = time.perf_counter()
    store.reset()
    return {"reset": True, "ms": round((time.perf_counter() - t0) * 1000), "summary": store.summary()}


@app.post("/api/admin/db/reconnect")
def admin_db_reconnect() -> dict:
    """Re-check Supabase; if it is usable now, push everything held in memory."""
    store.db.check()
    result = {"db": store.db_state(), "synced": False}
    if store.db.usable:
        try:
            r = store.sync_all()
            result["synced"] = r["synced"]
            if r.get("reloaded"):
                result["reloaded"] = True
            if r.get("errors"):
                result["error"] = "; ".join(r["errors"])[:300]
        except Exception as e:  # noqa: BLE001
            result["error"] = f"{type(e).__name__}: {str(e)[:300]}"
    result["db"] = store.db_state()
    return result


# ---------- reads ----------


_overview_cache: tuple[int, dict] | None = None


@app.get("/api/overview")
def overview() -> dict:
    """Per-DMA facts computed from ingested rows (cached per state version)."""
    global _overview_cache
    if _overview_cache is None or _overview_cache[0] != store.version:
        _overview_cache = (store.version, overview_mod.build(store))
    return _overview_cache[1]


@app.get("/api/dmas")
def dmas() -> list[dict]:
    return store.dmas()


@app.get("/api/dmas/{dma_id}/metrics")
def dma_metrics(dma_id: str) -> list[dict]:
    if dma_id not in store.dma_ids():
        raise HTTPException(404, f"{dma_id} is not in dma_master")
    return [public(m) for m in store.metrics(dma_id)]


@app.get("/api/data/{entity}")
def data(entity: str) -> list[dict]:
    if entity not in (*ENTITIES, BOUNDARIES.name):
        raise HTTPException(404, f"unknown entity {entity!r}")
    return [public(r) for r in store.rows(entity)]
