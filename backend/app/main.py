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
from . import cases as cases_mod
from . import crews as crews_mod
from . import fusion as fusion_mod
from . import overview as overview_mod
from . import roles as roles_mod
from . import observability, routes_cases, routes_explain, routes_scenarios
from . import validation as validation_mod
from .logs import log_event
from .store import Store, public

VERSION = "0.5.0"
PHASE = 8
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
            if store.db.usable:
                cases_mod.flush(store)  # cases written while the database was away
        except Exception as e:  # noqa: BLE001 — the watcher must outlive any single failure
            log_event("db.watch_failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")


@asynccontextmanager
async def lifespan(_: FastAPI):
    global store
    t0 = time.perf_counter()
    store = Store(DATA_PACK_DIR, Supabase(os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY")))
    store.boot()
    cases_mod.on_startup(store)
    observability.on_startup(store)
    try:  # the first request must not pay for the roles, fusion and the crew plan
        await run_in_threadpool(queue)
    except Exception as e:  # noqa: BLE001 — a failed warm-up only means the first request computes it
        log_event("queue.warmup_failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")
    log_event("api.started", version=VERSION, phase=PHASE, loaded_from=store.loaded_from, db=store.db.status, ms=round((time.perf_counter() - t0) * 1000))
    stop = threading.Event()
    if store.db.enabled:
        threading.Thread(target=_watch_db, args=(stop,), daemon=True, name="db-watch").start()
    yield
    stop.set()


app = FastAPI(title="Probaho API", version=VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)
observability.install(app)  # request metrics, /metrics, /api/events, /api/metrics/summary, /api/loadtest/latest, /api/admin/chaos*
app.include_router(routes_cases.router)
app.include_router(routes_scenarios.router)
app.include_router(routes_explain.router)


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

# (store, state version, disabled roles, payload, ctx). The store object is part of the key because a new Store
# (a restart, or a test swapping main.store) counts its version from 0 again and would hit the old store's entry.
_roles_cache: tuple[Store, int, frozenset, dict, roles_mod.Ctx] | None = None
# Chaos control: roles switched off by the operator. Replaced, never mutated in place, so readers outside the
# lock (the metrics in observability.py) never iterate a set that is changing under them.
disabled_roles: set[str] = set()
_roles_lock = threading.Lock()


def _intelligence() -> tuple[dict, roles_mod.Ctx]:
    """(role outputs, the context they were computed from), recomputed only when the data or the disabled set changes."""
    global _roles_cache
    with _roles_lock:
        key = (store, store.version, frozenset(disabled_roles))
        if _roles_cache is None or _roles_cache[:3] != key:
            t0 = time.perf_counter()
            ctx = roles_mod.build_ctx(store)
            result = roles_mod.run_all(ctx, key[2])
            payload = {"clock": store.clock(), "state_version": key[1], "computed_ms": round((time.perf_counter() - t0) * 1000, 1), "roles": result}
            _roles_cache = (*key, payload, ctx)
        return _roles_cache[3], _roles_cache[4]


def intelligence() -> dict:
    """All role outputs for the current data, computed once per state version."""
    return _intelligence()[0]


# ---------- the queue ----------

# (the intelligence payload it was built from, the queue). Keyed on that payload's identity, not on a second read of
# the version and disabled set: a chaos toggle between two reads could otherwise file one state's queue under another's key.
_queue_cache: tuple[dict, dict] | None = None
_queue_lock = threading.Lock()


def _log_queue(q: dict, ms: float) -> None:
    """One summary event per recompute and one decision event per DMA: the audit trail of why the order is what it is."""
    items = q["items"]
    log_event("fusion.queue", policy_version=q["policy_version"], ranker=q["ranker"], ms=ms, dmas=len(items),
              top3=[{"dma_id": i["dma_id"], "priority": i["priority"]} for i in items[:3]],
              review_count=sum(i["review_required"] for i in items), roles_down=q["degraded"]["roles_down"])
    for i in items:
        log_event("fusion.decision", dma_id=i["dma_id"], rank=i["rank"], priority=i["priority"], confidence=i["confidence"], pattern=i["pattern"],
                  review_required=i["review_required"], rules=[r["id"] for r in i["rules_fired"]], policy_version=q["policy_version"], ranker=q["ranker"])


def queue() -> dict:
    """The ranked queue with the crew plan, rebuilt only when the role outputs are (per store, state version and disabled roles)."""
    global _queue_cache
    with _queue_lock:
        t0 = time.perf_counter()
        intel, ctx = _intelligence()  # a dict lookup unless the data or the disabled set changed
        if _queue_cache is None or _queue_cache[0] is not intel:
            q = fusion_mod.build_queue(ctx, intel["roles"])
            q["clock"]["basis"] = intel["clock"]["basis"] or q["clock"]["basis"]  # the real event that set the replay clock
            if (gis := store.global_ingest_status) != "ok":  # Scenario C's feed-status file says the whole ingest is degraded
                q["degraded"]["active"] = True
                q["degraded"]["notes"].insert(0, f"Ingest status reported by the pressure feed-status file: {gis}. Readings may lag; check the stale feeds below.")
            try:
                q["crew_plan"] = crews_mod.plan(q["items"], ctx.crews, ctx.clock)
            except Exception as e:  # noqa: BLE001 — a crew-planner bug must not take the ranked queue down with it
                log_event("crews.failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")
                q["crew_plan"] = {"method": crews_mod.METHOD, "assignments": [], "unassigned": [], "crews": [], "excluded": [],
                                  "note": f"Crew suggestions are unavailable ({type(e).__name__}). A coordinator assigns crews by hand."}
            by_dma = {a["dma_id"]: a for a in q["crew_plan"]["assignments"]}
            for i in q["items"]:
                a = by_dma.get(i["dma_id"])
                i["crew_suggestion"] = {k: a[k] for k in ("crew_id", "crew_name", "job_no", "reason")} if a else None
            q["computed_ms"] = round((time.perf_counter() - t0) * 1000, 1)
            _queue_cache = (intel, q)
            _log_queue(q, q["computed_ms"])
        return _queue_cache[1]


@app.get("/api/queue")
def get_queue() -> dict:
    return queue()


@app.get("/api/queue/{dma_id}")
def get_queue_item(dma_id: str) -> dict:
    q = queue()
    item = next((i for i in q["items"] if i["dma_id"] == dma_id), None)
    if item is None:
        raise HTTPException(404, f"{dma_id} is not in dma_master")
    return {k: q[k] for k in ("clock", "policy_version", "ranker", "degraded")} | {"item": item}


# ---------- chaos controls (resilience demo) ----------


def _role_states() -> list[dict]:
    return [{**r, "disabled": r["role"] in disabled_roles} for r in roles_health()]


@app.get("/api/admin/roles")
def admin_roles() -> list[dict]:
    return _role_states()


def _set_role(name: str, disable: bool) -> list[dict]:
    global disabled_roles
    if name not in roles_mod.ROLE_MODULES:
        raise HTTPException(404, f"unknown role {name!r}; try one of: {', '.join(roles_mod.ROLE_MODULES)}")
    with _roles_lock:
        disabled_roles = disabled_roles | {name} if disable else disabled_roles - {name}
        now_disabled = sorted(disabled_roles)
    log_event("chaos.role", role=name, action="disable" if disable else "enable", disabled=now_disabled)
    return _role_states()


@app.post("/api/admin/roles/{name}/disable")
def admin_role_disable(name: str) -> list[dict]:
    return _set_role(name, True)


@app.post("/api/admin/roles/{name}/enable")
def admin_role_enable(name: str) -> list[dict]:
    return _set_role(name, False)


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
    try:  # the container health check must not fail because the ranking does
        ranker = queue()["ranker"]
    except Exception as e:  # noqa: BLE001
        log_event("health.queue_failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")
        ranker = "unavailable"
    return {
        "status": "ok" if store.db.status in ("connected", "disabled") and ranker != "unavailable" else "degraded",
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
        "global_ingest_status": store.global_ingest_status,
        "policy_version": fusion_mod.POLICY_VERSION,
        "ranker": ranker,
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
    global disabled_roles
    t0 = time.perf_counter()
    disabled_roles = set()  # baseline means every role on and no simulated outage
    observability.CHAOS_FLAGS["db_down"] = False
    store.reset()
    cases_mod.reset(store)
    return {"reset": True, "ms": round((time.perf_counter() - t0) * 1000), "summary": store.summary()}


@app.post("/api/admin/db/reconnect")
def admin_db_reconnect() -> dict:
    """Re-check Supabase; if it is usable now, push everything held in memory."""
    store.db.check()
    result = {"db": store.db_state(), "synced": False}
    if store.db.usable:
        try:
            r = store.sync_all()
            cases_mod.flush(store)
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


_overview_cache: tuple[Store, int, dict] | None = None


@app.get("/api/overview")
def overview() -> dict:
    """Per-DMA facts computed from ingested rows (cached per store and state version, like the roles)."""
    global _overview_cache
    if _overview_cache is None or _overview_cache[:2] != (store, store.version):
        _overview_cache = (store, store.version, overview_mod.build(store))
    return _overview_cache[2]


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
