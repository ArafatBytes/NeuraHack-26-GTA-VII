"""Probaho API. Phase 0: health endpoint only; ingest, roles and fusion arrive in later phases."""
import csv
import os
import time
from datetime import datetime, timezone
from pathlib import Path

from fastapi import FastAPI

VERSION = "0.1.0"
PHASE = 0
DATA_PACK_DIR = Path(os.environ.get("DATA_PACK_DIR", "/data/pack"))
STARTED = time.monotonic()

app = FastAPI(title="Probaho API", version=VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json")


def data_pack_summary() -> dict:
    """Counts what is actually on disk, so the landing page status is real, not a hard-coded badge."""
    master = DATA_PACK_DIR / "samples" / "dma_master.csv"
    if not master.is_file():
        return {"found": False, "dmas": 0, "scenarios": 0, "schemas": 0}
    with master.open(encoding="utf-8", newline="") as f:
        dmas = sum(1 for row in csv.DictReader(f) if row.get("dma_id"))
    return {
        "found": True,
        "dmas": dmas,
        "scenarios": sum(1 for p in (DATA_PACK_DIR / "scenarios").glob("scenario_*") if p.is_dir()),
        "schemas": len(list((DATA_PACK_DIR / "schemas").glob("*.schema.json"))),
    }


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "service": "probaho-api",
        "version": VERSION,
        "phase": PHASE,
        "uptime_s": round(time.monotonic() - STARTED),
        "time_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "data_pack": data_pack_summary(),
    }
