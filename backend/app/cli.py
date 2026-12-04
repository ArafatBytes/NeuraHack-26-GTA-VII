"""Command-line ingest. Talks to the running API, so the platform's state stays in one place.

  docker compose exec api python -m app.cli ingest <file> [--entity auto|dma_metrics|...]
  docker compose exec api python -m app.cli sample invalid|holdout
  docker compose exec api python -m app.cli summary
  docker compose exec api python -m app.cli rejections [--limit 20]
  docker compose exec api python -m app.cli reset
  docker compose exec api python -m app.cli scenario [A-E ...]     # replay; no ids lists them

Inside the container the Data_Pack is at /data/pack, e.g. /data/pack/samples/invalid_ingest.csv.
Set PROBAHO_API to reach another instance (default http://localhost:8000).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import httpx

API = os.environ.get("PROBAHO_API", "http://localhost:8000").rstrip("/")


def _show_batch(b: dict) -> None:
    print(f"{b['batch_id']}  {b['entity']}  {b['filename']}")
    print(f"  accepted {b['accepted']}  rejected {b['rejected']}  warnings {len(b.get('warnings') or [])}  db {b['db_sync']}  {b['duration_ms']} ms")
    if b.get("error"):
        print(f"  error: {b['error']}")
    for r in b.get("rejections") or []:
        print(f"  row {r['row_number']}: " + "; ".join(f"[{x['code']}] {x['message']}" for x in r["reasons"]))
    for w in b.get("warnings") or []:
        print(f"  warning row {w['row_number']}: [{w['code']}] {w['message']}")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m app.cli", description="Probaho ingest CLI")
    sub = p.add_subparsers(dest="cmd", required=True)
    pi = sub.add_parser("ingest", help="send a CSV / JSON / GeoJSON file through validation")
    pi.add_argument("file", type=Path)
    pi.add_argument("--entity", default="auto")
    ps = sub.add_parser("sample", help="run one of the organizers' test files")
    ps.add_argument("name", choices=["invalid", "holdout"])
    sub.add_parser("summary", help="row counts per source type")
    pr = sub.add_parser("rejections", help="latest rejected rows")
    pr.add_argument("--limit", type=int, default=20)
    sub.add_parser("reset", help="clear everything and reload the Data_Pack baseline")
    pc = sub.add_parser("scenario", help="replay scenarios A-E in the order given (B C = both on one baseline)")
    pc.add_argument("ids", nargs="*")
    a = p.parse_args(argv)

    with httpx.Client(base_url=API, timeout=120) as c:
        try:
            if a.cmd == "ingest":
                r = c.post("/api/ingest/upload", files={"file": (a.file.name, a.file.read_bytes())}, data={"entity": a.entity})
                r.raise_for_status()
                _show_batch(r.json())
                return 1 if r.json()["rejected"] else 0
            if a.cmd == "sample":
                r = c.post(f"/api/ingest/samples/{a.name}")
                r.raise_for_status()
                body = r.json()
                _show_batch(body.get("batch", body))
                for row in body.get("rows", []):
                    print(f"  {row['dma_id']} {row['ts']}: imputed " + ", ".join(f"{f['field']}={f['value']}" for f in row["imputed"]))
                return 0
            if a.cmd == "summary":
                s = c.get("/api/ingest/summary").json()
                print(f"platform clock {s['clock']['now']} ({s['clock']['local']}) — basis {s['clock']['basis']}")
                print(f"database {s['db']['status']}: {s['db']['detail']}")
                for e in s["entities"]:
                    print(f"  {e['entity']:<20} {e['rows']:>5} rows  {json.dumps(e['by_source'])}  rejected {e['rejected']}")
                return 0
            if a.cmd == "rejections":
                for r in c.get("/api/ingest/rejections", params={"limit": a.limit}).json():
                    print(f"{r['received_at']}  {r['filename']} row {r['row_number']}: " + "; ".join(x["message"] for x in r["reasons"]))
                return 0
            if a.cmd == "scenario":
                if not a.ids:
                    for sc in c.get("/api/scenarios").json()["scenarios"]:
                        print(f"{sc['id']}  {sc['title']:<22} {'applied' if sc['applied'] else '-':<8} {', '.join(sc['files'])}")
                    return 0
                r = c.post("/api/scenarios/replay", json={"ids": a.ids})
                if r.status_code == 422:
                    print(r.json()["detail"], file=sys.stderr)
                    return 2
                r.raise_for_status()
                for res in r.json()["results"]:
                    print(f"scenario {res['id']} {res['title']}: {'applied' if res['ok'] else 'NOT applied'}  accepted {res['accepted']}  rejected {res['rejected']}")
                    for b in res["batches"]:
                        _show_batch(b)
                    for n in res["notes"]:
                        print(f"  {n}")
                return 0 if all(x["ok"] for x in r.json()["results"]) else 1
            if a.cmd == "reset":
                r = c.post("/api/admin/reset")
                r.raise_for_status()
                print(f"reset in {r.json()['ms']} ms; {r.json()['summary']['totals']['accepted']} rows loaded")
                return 0
        except httpx.HTTPError as e:
            print(f"error talking to {API}: {e}", file=sys.stderr)
            return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
