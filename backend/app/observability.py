"""Observability and the resilience (chaos) controls.

install(app) adds request metrics + GET /metrics (Prometheus), GET /api/events (redacted recent
log events), GET /api/metrics/summary (JSON for the Health page), GET /api/loadtest/latest and the
chaos endpoints. Metrics are fed by the middleware and by a subscriber on logs.log_event, so
ingest.py / roles / fusion need no edits. The database outage is simulated by a thin wrapper
around Supabase._request installed here: nothing in db.py or store.py changes.
"""

from __future__ import annotations

import json
import threading
import time
from collections import deque
from pathlib import Path

from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Counter, Gauge, Histogram, generate_latest
from pydantic import BaseModel

from . import logs
from .db import DbError
from .logs import log_event

STARTED = time.monotonic()
WINDOW_S = 300
SELF_PATHS = {"/metrics", "/api/events", "/api/metrics/summary"}  # the page's own polling would drown real traffic
LOADTEST_FILE = Path(__file__).parent / "data" / "loadtest_summary.json"
HTTP_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5)
ROLE_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)
DB_STATUSES = ("connected", "schema_missing", "unreachable", "disabled", "unknown")

REG = CollectorRegistry()
HTTP_REQS = Counter("probaho_http_requests_total", "HTTP requests", ["method", "route", "status"], registry=REG)
HTTP_LAT = Histogram("probaho_http_request_duration_seconds", "HTTP request latency", ["method", "route"], buckets=HTTP_BUCKETS, registry=REG)
INGEST_BATCHES = Counter("probaho_ingest_batches_total", "Ingest batches", ["entity", "source"], registry=REG)
INGEST_ACCEPTED = Counter("probaho_ingest_rows_accepted_total", "Rows accepted", ["entity"], registry=REG)
INGEST_REJECTED = Counter("probaho_ingest_rows_rejected_total", "Rows rejected", ["entity"], registry=REG)
ROLE_LAT = Histogram("probaho_role_run_seconds", "Intelligence role run latency", ["role"], buckets=ROLE_BUCKETS, registry=REG)
ROLE_RUNS = Counter("probaho_role_runs_total", "Role runs by outcome", ["role", "status"], registry=REG)
ROLE_FAILED = Counter("probaho_role_failures_total", "Role failures caught by the guard", ["role"], registry=REG)
FUSION_RUNS = Counter("probaho_fusion_queue_recomputes_total", "Queue recomputations", ["ranker"], registry=REG)
FUSION_LAT = Histogram("probaho_fusion_queue_seconds", "Queue recompute latency", buckets=ROLE_BUCKETS, registry=REG)
FUSION_RANKER = Gauge("probaho_fusion_ranker_info", "1 for the ranker kind used by the last recompute", ["ranker"], registry=REG)
EVENTS = Counter("probaho_log_events_total", "Structured log events", ["event", "level"], registry=REG)
DB_STATUS = Gauge("probaho_db_status", "1 for the current database status", ["status"], registry=REG)
DB_PENDING = Gauge("probaho_db_pending_sync", "1 when rows exist only in memory", registry=REG)
CHAOS = Gauge("probaho_chaos_flag", "1 while a chaos switch is on", ["flag"], registry=REG)
UPTIME = Gauge("probaho_uptime_seconds", "API uptime", registry=REG)

# in-process reservoir for the JSON summary: (monotonic t, route, status, ms)
_REQS: deque[tuple[float, str, int, float]] = deque(maxlen=20000)
_lock = threading.Lock()
_roles: dict[str, dict] = {}
_ingest = {"batches": 0, "accepted": 0, "rejected": 0}
_fusion: dict = {"recomputes": 0, "last_ms": None, "ranker": None, "policy_version": None}
CHAOS_FLAGS = {"db_down": False}
METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}  # anything else is "OTHER", so a client cannot mint label series


# ---------- request metrics ----------


class MetricsMiddleware:
    """Pure ASGI (no BaseHTTPMiddleware): counts by method + route template + status and times each request."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"] in SELF_PATHS:
            return await self.app(scope, receive, send)
        t0, status = time.perf_counter(), 500

        async def _send(msg):
            nonlocal status
            if msg["type"] == "http.response.start":
                status = msg["status"]
            await send(msg)

        try:
            await self.app(scope, receive, _send)
        finally:
            route = getattr(scope.get("route"), "path", None) or "unmatched"  # template, so /dmas/{id} is one series
            dt = time.perf_counter() - t0
            method = scope["method"] if scope["method"] in METHODS else "OTHER"
            HTTP_REQS.labels(method, route, str(status)).inc()
            HTTP_LAT.labels(method, route).observe(dt)
            with _lock:
                _REQS.append((time.monotonic(), route, status, dt * 1000))


def _on_event(r: dict) -> None:
    ev, f = r["event"], r
    EVENTS.labels(ev, r["level"]).inc()
    with _lock:
        if ev == "ingest.batch":
            ent, acc, rej = str(f.get("entity") or "?"), int(f.get("accepted") or 0), int(f.get("rejected") or 0)  # entity is None for an unreadable file
            INGEST_BATCHES.labels(ent, str(f.get("source") or "?")).inc()
            INGEST_ACCEPTED.labels(ent).inc(acc)
            INGEST_REJECTED.labels(ent).inc(rej)
            _ingest["batches"] += 1
            _ingest["accepted"] += acc
            _ingest["rejected"] += rej
        elif ev == "role.run":
            role = f.get("role", "?")
            ROLE_LAT.labels(role).observe((f.get("ms") or 0) / 1000)  # a role that never ran reports ms=None
            ROLE_RUNS.labels(role, f.get("status", "?")).inc()
            s = _roles.setdefault(role, {"runs": 0, "failed": 0})
            s.update(last_ms=f.get("ms"), last_status=f.get("status"), at=r["ts"])
            s["runs"] += 1
        elif ev == "role.failed":
            ROLE_FAILED.labels(f.get("role", "?")).inc()
            _roles.setdefault(f.get("role", "?"), {"runs": 0, "failed": 0})["failed"] += 1
        elif ev == "fusion.queue":
            ranker = str(f.get("ranker") or "fusion")
            FUSION_RUNS.labels(ranker).inc()
            if f.get("ms") is not None:
                FUSION_LAT.observe(f["ms"] / 1000)
            _fusion.update(recomputes=_fusion["recomputes"] + 1, last_ms=f.get("ms"), ranker=ranker, policy_version=f.get("policy_version"))
        elif ev == "fusion.failed":
            _fusion["ranker"] = "fallback"


logs.subscribe(_on_event)


def percentile(sorted_vals: list[float], q: float) -> float | None:
    """Nearest-rank percentile of an ascending list."""
    if not sorted_vals:
        return None
    return sorted_vals[min(len(sorted_vals) - 1, max(0, int(q * len(sorted_vals) + 0.999999) - 1))]


def _lat(vals: list[float]) -> dict:
    v = sorted(vals)
    r = lambda x: None if x is None else round(x, 1)  # noqa: E731
    return {"p50": r(percentile(v, 0.5)), "p95": r(percentile(v, 0.95)), "p99": r(percentile(v, 0.99)), "max": r(v[-1] if v else None)}


def summary(now: float | None = None) -> dict:
    now = time.monotonic() if now is None else now
    with _lock:
        win = [x for x in _REQS if now - x[0] <= WINDOW_S]
        roles, ingest, fusion = {k: dict(v) for k, v in _roles.items()}, dict(_ingest), dict(_fusion)
    errors = sum(1 for x in win if x[2] >= 500)
    by_route: dict[str, list[tuple]] = {}
    for x in win:
        by_route.setdefault(x[1], []).append(x)
    routes = sorted(
        ({"route": k, "count": len(v), "errors": sum(1 for x in v if x[2] >= 500), **_lat([x[3] for x in v])} for k, v in by_route.items()),
        key=lambda r: -r["count"],
    )[:8]
    minutes = [sum(1 for x in win if int((now - x[0]) // 60) == i) for i in range(WINDOW_S // 60)][::-1]  # oldest first
    return {
        "uptime_s": round(time.monotonic() - STARTED),
        "window_s": WINDOW_S,
        "requests": {"total": len(win), "errors_5xx": errors, "client_errors_4xx": sum(1 for x in win if 400 <= x[2] < 500),
                     "error_rate": round(errors / len(win), 4) if win else 0.0, "per_minute": minutes},
        "latency_ms": _lat([x[3] for x in win]),
        "routes": routes,
        "ingest": ingest,
        "roles": roles,
        "fusion": fusion,
        "chaos": dict(CHAOS_FLAGS),
    }


# ---------- chaos: simulated database outage ----------


def _wrap_db(db) -> None:
    """While db_down, every Supabase call fails at once (no retries). Idempotent; db.py is untouched."""
    if getattr(db, "_chaos_wrapped", False):
        return
    orig = db._request

    def _request(*a, **k):
        if CHAOS_FLAGS["db_down"]:
            raise DbError("simulated database outage (chaos panel)")
        return orig(*a, **k)

    db._request, db._chaos_wrapped = _request, True


def on_startup(store) -> None:
    _wrap_db(store.db)


class DbChaos(BaseModel):
    down: bool


router = APIRouter()


def _store():
    from . import main as m

    if m.store is None:
        raise HTTPException(503, "store not ready")
    return m.store


def _chaos_state(store) -> dict:
    from . import main as m

    return {"db_down": CHAOS_FLAGS["db_down"], "db_configured": store.db.enabled, "db": store.db_state(),
            "roles_disabled": sorted(getattr(m, "disabled_roles", set()))}


@router.get("/api/admin/chaos")
def get_chaos() -> dict:
    return _chaos_state(_store())


@router.post("/api/admin/chaos/db")
def chaos_db(body: DbChaos) -> dict:
    """down=true: Supabase calls fail, so the platform runs memory-only and queues writes. down=false: reconnect and resync."""
    store = _store()
    _wrap_db(store.db)
    CHAOS_FLAGS["db_down"] = body.down
    log_event("chaos.db", level="warning" if body.down else "info", down=body.down, db_configured=store.db.enabled)
    result: dict = {"synced": False}
    if store.db.enabled:
        store.db.check()  # goes through the wrapper: unreachable while down, a real probe when restored
        if store.db.usable and store.db_state()["pending_sync"]:  # includes case writes held during the outage
            from . import cases

            try:
                if store.pending_sync or store.pending_reset or store.seeded_offline:
                    store.sync_all()
                result["synced"] = cases.flush(store) == "synced" and not store.db_state()["pending_sync"]
            except Exception as e:  # noqa: BLE001 — report, do not 500: the watcher retries
                result["error"] = f"{type(e).__name__}: {str(e)[:200]}"
    else:
        result["note"] = "No Supabase is configured on this deployment, so the platform is already running memory-only; the switch changes nothing visible."
    return {**result, **_chaos_state(store)}


# ---------- observability endpoints ----------


@router.get("/metrics")
def metrics() -> Response:
    from . import main as m

    UPTIME.set(time.monotonic() - STARTED)
    store = m.store
    if store is not None:
        st = store.db_state()
        for s in DB_STATUSES:
            DB_STATUS.labels(s).set(1 if st["status"] == s else 0)
        DB_PENDING.set(1 if st["pending_sync"] else 0)
    CHAOS.labels("db_down").set(1 if CHAOS_FLAGS["db_down"] else 0)
    CHAOS.labels("roles_disabled").set(len(getattr(m, "disabled_roles", ())))
    return Response(generate_latest(REG), media_type=CONTENT_TYPE_LATEST)


@router.get("/api/events")
def events(limit: int = 100, type: str | None = None) -> dict:
    return {"events": logs.recent(max(1, min(limit, 500)), type), "buffer": logs.RECENT.maxlen}


@router.get("/api/metrics/summary")
def metrics_summary() -> dict:
    return summary()


@router.get("/api/loadtest/latest")
def loadtest_latest() -> dict:
    """The last k6 run, copied to backend/app/data/loadtest_summary.json by whoever ran it. Honest when absent."""
    if not LOADTEST_FILE.is_file():
        return {"available": False}
    try:
        return {"available": True, **json.loads(LOADTEST_FILE.read_text(encoding="utf-8"))}
    except (OSError, ValueError) as e:
        return {"available": False, "error": f"unreadable: {e}"}


def install(app: FastAPI) -> None:
    """Call once, right after `app = FastAPI(...)` in main.py."""
    app.add_middleware(MetricsMiddleware)
    app.include_router(router)
