"""Run Probaho's real pipeline (ingest -> 4 roles -> fusion -> crew plan) on the organizers' Data_Pack
and write every state the Signal Atlas draws to data/snapshot.js.

It imports backend/app, keeps the store in memory (no Supabase, no network) and writes one file:
frontend/public/atlas/data/snapshot.js, which the atlas at /atlas/ reads.

Run it in the API image, whose pinned library versions the pickled models need:

    docker compose run --rm --no-deps -v "$PWD:/repo" api python /repo/scripts/export_atlas_snapshot.py "$(git rev-parse --abbrev-ref HEAD)@$(git rev-parse --short HEAD)"

The optional argument is the branch@commit the atlas shows in its footer; without it the script
reads .git, which works in a normal clone when the whole repo is mounted.
"""

from __future__ import annotations

import json
import logging
import math
import os
import sys
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "frontend" / "public" / "atlas" / "data" / "snapshot.js"
PACK = REPO / "Data_Pack" / "Data_Pack"
sys.path.insert(0, str(REPO / "backend"))
warnings.filterwarnings("ignore")

# the backend logs one JSON line per event to stdout; keep the export output readable
_devnull = open(os.devnull, "w", encoding="utf-8")
_stdout = sys.stdout
sys.stdout = _devnull
from app import crews as crews_mod  # noqa: E402
from app import fusion as fusion_mod  # noqa: E402
from app import roles as roles_mod  # noqa: E402
from app import scenarios as scen_mod  # noqa: E402
from app import validation as validation_mod  # noqa: E402
from app.db import Supabase  # noqa: E402
from app.store import Store  # noqa: E402
sys.stdout = _stdout
logging.disable(logging.CRITICAL)

STATES = [  # (id, scenario ids replayed on a clean baseline)
    ("baseline", []),
    ("A", ["A"]),
    ("B", ["B"]),
    ("C", ["C"]),
    ("D", ["D"]),
    ("E", ["E"]),
    ("BC", ["B", "C"]),
]
RAW = ("citizen_reports", "work_orders", "pressure_events", "critical_sites", "crews", "landmark_gazetteer", "dma_master")
METRIC_COLS = ("ts", "obs_kind", "source", "night_flow_kl_h", "inflow_kl", "metered_consumption_kl", "data_quality_flags", "is_generated")


def clean(o):
    """JSON-safe: NaN/inf -> None, sets -> lists, private keys dropped."""
    if isinstance(o, dict):
        return {str(k): clean(v) for k, v in o.items() if not str(k).startswith("_")}
    if isinstance(o, (list, tuple, set)):
        return [clean(v) for v in o]
    if isinstance(o, float):
        return None if math.isnan(o) or math.isinf(o) else round(o, 4)
    if hasattr(o, "item"):  # numpy scalar
        return clean(o.item())
    if isinstance(o, datetime):
        return o.isoformat()
    return o


def quiet(fn, *a, **kw):
    sys.stdout = _devnull
    try:
        return fn(*a, **kw)
    finally:
        sys.stdout = _stdout


def metric_series(store: Store) -> dict:
    out = {}
    for d in store.dma_ids():
        rows = store.metrics(d)
        out[d] = {"cols": list(METRIC_COLS), "rows": [[r.get(c) for c in METRIC_COLS] for r in rows]}
    return out


def capture(store: Store, sid: str, ids: list[str], replay: dict | None) -> dict:
    t0 = time.perf_counter()
    ctx = quiet(roles_mod.build_ctx, store)
    roles = quiet(roles_mod.run_all, ctx)
    q = quiet(fusion_mod.build_queue, ctx, roles)
    q["crew_plan"] = quiet(crews_mod.plan, q["items"], ctx.crews, ctx.clock)
    st = scen_mod.state(store)
    state = {
        "id": sid,
        "scenarios": ids,
        "clock": store.clock(),
        "state_version": store.version,
        "replay": replay,
        "global_ingest_status": st["global_ingest_status"],
        "sensors": st["sensors"] or [clean(s) for s in ctx.sensors],
        "work_order_audit": st["work_order_audit"],
        "summary": store.summary(),
        "roles": roles,
        "queue": q,
        "raw": {e: sorted(store.rows(e), key=lambda r: json.dumps(r, sort_keys=True, default=str)) for e in RAW},
        "metrics": metric_series(store),
        "compute_ms": round((time.perf_counter() - t0) * 1000),
    }
    if sid == "baseline":
        state["validation"] = quiet(validation_mod.build, store, roles)
    return clean(state)


def model_cards() -> dict:
    """Cards for the models the running temporal role loads (pattern_v2 + anomaly_v2), trimmed to what the atlas shows."""
    def load(name: str) -> dict:
        return json.loads((REPO / "backend" / "app" / "models" / f"{name}.json").read_text(encoding="utf-8"))

    p = load("pattern_v2")
    pattern = {k: p[k] for k in ("version", "classes", "members", "views", "combiner", "combiner_method", "final_config", "temperature",
                                 "coverage_target", "metrics", "metrics_note", "calibration", "disagreement", "latency", "size_mb") if k in p}
    pattern["name"] = p.get("version", "pattern_v2")
    pattern["members_detail"] = {m: {k: v for k, v in d.items() if k != "features"} | {"n_features": len(d.get("features", []))}
                                 for m, d in p.get("members_detail", {}).items()}
    pattern["conformal"] = {k: p["conformal"][k] for k in ("method", "coverage_target", "runtime_uses", "test", "shifted_A", "shifted_B") if k in p.get("conformal", {})}
    pattern["replaced"] = {"name": "pattern_v1", **{k: v for k, v in p.get("pattern_v1_baseline", {}).items() if k != "metrics"}}

    a = load("anomaly_v2")
    keep_members = set(a.get("chosen_members", [])) | {"ensemble_chosen", "baseline_iforest_v1"}
    anomaly = {k: a[k] for k in ("name", "family", "question", "output", "columns", "noise_range", "weights", "chosen_members", "members",
                                 "inference_ms_per_1000_rows", "metrics_note") if k in a}
    anomaly["metrics"] = {split: {m: v for m, v in ms.items() if m in keep_members} for split, ms in a.get("metrics", {}).items()}
    return clean({"pattern_v2": pattern, "anomaly_v2": anomaly})


def repo_head() -> dict:
    """Branch and commit the snapshot was computed from (read from .git directly: git may not exist in the container)."""
    if len(sys.argv) > 1 and "@" in sys.argv[1]:
        branch, commit = sys.argv[1].split("@", 1)
        return {"branch": branch or None, "commit": commit[:7] or None}
    git = REPO / ".git"
    try:
        head = (git / "HEAD").read_text().strip()
        if not head.startswith("ref: "):
            return {"branch": None, "commit": head[:7]}
        ref = head[5:]
        f = git / ref
        sha = f.read_text().strip() if f.is_file() else next(
            (l.split()[0] for l in (git / "packed-refs").read_text().splitlines() if l.endswith(" " + ref)), "")
        return {"branch": ref.removeprefix("refs/heads/"), "commit": sha[:7] or None}
    except OSError:
        return {"branch": None, "commit": None}


def main() -> None:
    if not (PACK / "samples" / "dma_master.csv").is_file():
        sys.exit(f"Data_Pack not found under {PACK}")
    print(f"repo: {REPO}")
    store = Store(PACK, Supabase(None, None))
    quiet(store.boot)
    base_dmas = clean(store.dmas())
    catalog = clean(scen_mod.catalog(store))
    # warm-up: the first run loads the joblib models; without it the baseline's temporal latency
    # reports that one-off load (~10 s) instead of a normal recompute, like the running API after boot
    quiet(roles_mod.run_all, quiet(roles_mod.build_ctx, store))

    states = []
    for sid, ids in STATES:
        t0 = time.perf_counter()
        quiet(store.reset)
        replay = clean(quiet(scen_mod.replay, store, ids)) if ids else None
        states.append(capture(store, sid, ids, replay))
        print(f"  state {sid:<8} v{store.version:<3} {time.perf_counter() - t0:5.1f}s  top: "
              + ", ".join(f"{i['dma_id']}={i['priority']}" for i in states[-1]["queue"]["items"][:3]))

    # the ingest gate at work: the organizers' deliberately broken file, replayed on a clean baseline
    quiet(store.reset)
    v0 = store.version
    bad = quiet(store.ingest_bytes, None, (PACK / "samples" / "invalid_ingest.csv").read_bytes(),
                filename="invalid_ingest.csv", source="sample")
    intercept = clean({**bad.summary(), "error": bad.error, "rejections": bad.rejections, "warnings": bad.warnings,
                       "version_changed": store.version != v0})
    print(f"  invalid_ingest: {len(bad.accepted)} accepted, {len(bad.rejections)} rejected")

    snapshot = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator": "scripts/export_atlas_snapshot.py: Probaho backend/app pipeline on the organizers' Data_Pack, memory-only",
        "source": repo_head(),
        "dmas": base_dmas,
        "scenario_catalog": catalog,
        "models": model_cards(),
        "intercept_invalid": intercept,
        "states": states,
    }
    out = OUT
    out.parent.mkdir(exist_ok=True)
    body = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), default=str)
    out.write_text(f"window.SNAPSHOT={body};\n", encoding="utf-8")
    print(f"wrote {out} ({len(body) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
