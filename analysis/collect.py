"""Run every intelligence layer on the Data_Pack baseline and on each scenario, and save the results.

Runs inside the API image (the shipped models need its pinned scikit-learn / scipy). No database:
each state is a fresh in-memory store seeded from the Data_Pack, so the running stack is untouched.

  docker run --rm -v "<repo>:/repo" -w /repo neurahack-26-gta-vii-api python analysis/collect.py
"""

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "backend"))

from app import fusion, roles, scenarios, validation  # noqa: E402
from app.db import Supabase  # noqa: E402
from app.store import Store  # noqa: E402

STATES = [("Baseline", []), ("A", ["A"]), ("B", ["B"]), ("C", ["C"]), ("D", ["D"]), ("E", ["E"])]
KEEP = ("finding", "score", "confidence", "status", "details")


def run(ids: list[str]) -> dict:
    store = Store(REPO / "Data_Pack" / "Data_Pack", Supabase(None, None))
    store.boot()
    if ids:
        scenarios.replay(store, ids)
    ctx = roles.build_ctx(store)
    res = roles.run_all(ctx)
    q = fusion.build_queue(ctx, res)
    rep = res["reports"]["extra"]
    return {
        "clock": store.clock()["now"],
        "roles": {n: {"title": r["title"], "status": r["status"], "latency_ms": r["latency_ms"],
                      "dmas": {d: {k: e.get(k) for k in KEEP} for d, e in r["dmas"].items()}} for n, r in res.items()},
        "queue": [{k: i[k] for k in ("rank", "dma_id", "name", "priority", "priority_raw", "confidence", "pattern", "review_required", "factors", "hypotheses")}
                  for i in q["items"]],
        "reports": {"items": [{k: r.get(k) for k in ("report_id", "dma_id", "category", "language_detected", "language_supplied", "language_mismatch", "geo")}
                              for r in rep.get("reports", [])],
                    "dedup": rep.get("dedup_check")},
        "validation": validation.build(store, res)["organizer_tags"],
    }


if __name__ == "__main__":
    out = {name: run(ids) for name, ids in STATES}
    path = Path(__file__).with_name("snapshot.json")
    path.write_text(json.dumps(out, indent=1, default=str, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {path} ({path.stat().st_size // 1024} KB)")
