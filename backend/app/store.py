"""Platform state: an in-memory working copy, written through to Supabase.

Supabase is the system of record when its schema is installed: on boot the state is loaded
from it, and every accepted batch is written to it. When it is unreachable or not set up, the
platform seeds itself from the Data_Pack and keeps serving from memory, and `db_status` says so.
"""

from __future__ import annotations

import csv
import io
import threading
import time
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .db import DbError, Supabase
from .ingest import BOUNDARIES, ENTITIES, Batch, ParseError, Schemas, parse_file, run_batch, run_boundaries, square_polygon, to_utc
from .logs import log_event, redact

BST = timezone(timedelta(hours=6))
MAX_REJECTIONS_KEPT = 200  # per batch, in memory and in the database; the count is always exact
MAX_REJECTIONS_LOGGED = 20
LIVE_HISTORY = Path(__file__).parent / "data" / "live_history.csv"

# Baseline load, in reference order: the master list first, then everything that points at it.
BASELINE: list[tuple[str, str, str]] = [
    ("dma_master", "samples/dma_master.csv", "starter"),
    ("dma_metrics", "@live_history", "generated_v1"),
    ("dma_metrics", "samples/dma_metrics.csv", "starter"),
    ("citizen_reports", "samples/citizen_reports.csv", "starter"),
    ("work_orders", "samples/work_orders.csv", "starter"),
    ("pressure_events", "samples/pressure_events.csv", "starter"),
    ("critical_sites", "samples/critical_sites.csv", "starter"),
    ("crews", "samples/crews.csv", "starter"),
    ("landmark_gazetteer", "samples/landmark_gazetteer.csv", "starter"),
]
TABLES = [*ENTITIES, BOUNDARIES.name]
KEYS = {**{name: e.key for name, e in ENTITIES.items()}, BOUNDARIES.name: BOUNDARIES.key}
# Writes go parents-first so foreign keys hold.
WRITE_ORDER = ["dma_master", BOUNDARIES.name, "critical_sites", "crews", "landmark_gazetteer", "dma_metrics", "citizen_reports", "work_orders", "pressure_events"]
TS_FIELDS = {"ts", "ts_start", "ts_end", "opened_at", "closed_at", "shift_start", "shift_end", "values_observed_at", "flags_applied_at", "received_at"}

# Event timestamps that move the platform clock forward. Crew shift times are schedules, not events.
CLOCK_FIELDS = {
    "dma_metrics": ("ts",),
    "citizen_reports": ("ts",),
    "pressure_events": ("ts_start", "ts_end"),
    "work_orders": ("opened_at", "closed_at"),
}


def public(row: dict) -> dict:
    """A row without internal bookkeeping keys (those start with '_')."""
    return {k: v for k, v in row.items() if not k.startswith("_")}


def _norm(row: dict) -> dict:
    """Rows read back from Postgres: timestamps to our UTC 'Z' form."""
    return {k: (to_utc(v) if k in TS_FIELDS and isinstance(v, str) else v) for k, v in row.items()}


class Store:
    def __init__(self, pack_dir: Path, db: Supabase):
        self.pack = pack_dir
        self.db = db
        self.schemas = Schemas(pack_dir / "schemas")
        self.lock = threading.RLock()
        self.tables: dict[str, dict[tuple, dict]] = {t: {} for t in TABLES}
        self.truth: dict[tuple, dict] = {}
        self.batches: deque[dict] = deque(maxlen=300)
        self.rejections: deque[dict] = deque(maxlen=2000)
        self.version = 0
        self.loaded_from = "none"
        self.pending_sync = False  # memory holds data that never reached the database
        self._defer_writes = False  # while seeding: one bulk sync at the end instead of a write per batch
        self.write_lock = threading.Lock()  # database writes, one at a time and in arrival order, outside self.lock
        self.seeded_offline = False  # seeded from the Data_Pack while the database was away
        self.pending_reset = False  # a reset happened while the database was away
        self.offline_inputs: list[tuple] = []  # raw ingests made while seeded_offline, replayed after reload
        # scenario state (scenarios.py): memory only, cleared by reset(); replay again after a restart
        self.sensors: dict[str, dict] = {}  # {sensor_id: {sensor_id, dma_id, feed_status, last_live_at, source}}
        self.global_ingest_status = "ok"
        self.work_order_audit: list[dict] = []
        self.scenarios_applied: dict[str, dict] = {}

    # ---------- lifecycle ----------

    def boot(self) -> None:
        self.db.check()
        if self.db.usable:
            try:
                # ingest_batches is written last by sync_all: rows without it mean an interrupted seed
                if self.db.count("dma_master") > 0 and self.db.count("ingest_batches") > 0:
                    self._load_from_db()
                    return
            except DbError as e:
                log_event("db.load_failed", level="error", error=str(e)[:300])
                self.db.status, self.db.detail = "unreachable", f"load failed: {str(e)[:150]}"
                self._clear()
        # The database may hold newer state than the Data_Pack; remember to reload it, not overwrite it.
        self.seeded_offline = self.db.enabled and not self.db.usable
        self.seed_baseline()

    def _clear(self) -> None:
        for t in self.tables.values():
            t.clear()
        self.truth.clear()
        self.batches.clear()
        self.rejections.clear()

    def reset(self) -> None:
        with self.lock:
            if self.db.usable:
                try:
                    self.db.rpc("probaho_reset")
                except DbError as e:
                    log_event("db.reset_failed", level="error", error=str(e)[:300])
                    self.pending_reset = True
            elif self.db.enabled:
                self.pending_reset = True  # carried out as soon as the database is back
            self.seeded_offline = False
            self.offline_inputs.clear()
            self.sensors.clear()
            self.global_ingest_status = "ok"
            self.work_order_audit.clear()
            self.scenarios_applied.clear()
            self._clear()
            self.seed_baseline()
            log_event("state.reset", version=self.version, db_reset_pending=self.pending_reset)

    def seed_baseline(self) -> None:
        with self.lock:
            self._defer_writes = True
            try:
                for entity, rel, source in BASELINE:
                    path = LIVE_HISTORY if rel == "@live_history" else self.pack / rel
                    self.ingest_bytes(entity, path.read_bytes(), filename=path.name, source=source)
                self._seed_boundaries()
            finally:
                self._defer_writes = False
            self.loaded_from = "data_pack"
            if not self.db.usable:
                for batch in self.batches:
                    if batch["db_sync"] == "deferred":
                        batch["db_sync"] = "memory_only"
                self.pending_sync = self.db.enabled
            else:
                self.sync_all()

    def _seed_boundaries(self) -> None:
        path = self.pack / "samples" / "dma_boundaries.geojson"
        b = run_boundaries(path.read_bytes(), filename=path.name, source="starter", known_dmas=self.dma_ids())
        self._apply(b)
        # DMAs without a supplied polygon get a square of the same size, marked generated
        gen = Batch(entity=BOUNDARIES.name, filename="generated: 0.005° squares around centroids", source="generated_v1")
        have = {k[0] for k in self.tables[BOUNDARIES.name]}
        for d in self.tables["dma_master"].values():
            if d["dma_id"] not in have:
                gen.accepted.append({"dma_id": d["dma_id"], "name": d["name"], "geometry": square_polygon(d["centroid_lat"], d["centroid_lon"]),
                                     "generated": True, "source": "generated_v1", "batch_id": gen.batch_id})
        gen.quirks["polygon generated for a DMA the organizers did not map"] = len(gen.accepted)
        self._apply(gen)

    def _load_from_db(self) -> None:
        t0 = time.perf_counter()
        with self.lock:
            self._clear()
            for t in TABLES:
                for row in self.db.select_all(t):
                    row = _norm(row)
                    self.tables[t][tuple(row[k] for k in KEYS[t])] = row
            for row in self.db.select_all("validation_truth"):
                row = _norm(row)
                self.truth[(row["dma_id"], row["ts"], row["obs_kind"])] = row
            for row in self.db.select_all("ingest_batches", order="seq.asc"):
                row.pop("seq", None)
                self.batches.appendleft(_norm(row))
            # newest batch first, rows of one batch in file order (ids were assigned in that order); keep the newest
            newest = {b["batch_id"]: i for i, b in enumerate(self.batches)}
            rows = [_norm(r) for r in self.db.select_all("ingest_rejections", order="id.asc")]
            for row in sorted(rows, key=lambda r: (newest.get(r["batch_id"], len(newest)), r["id"]))[: self.rejections.maxlen]:
                row.pop("id", None)
                row["_synced"] = True
                self.rejections.append(row)
            self.version += 1
            self.loaded_from = "supabase"
            self.pending_sync = False
        log_event("state.loaded", source="supabase", rows=sum(len(t) for t in self.tables.values()), ms=round((time.perf_counter() - t0) * 1000))

    def sync_all(self) -> dict:
        """Bring Supabase and memory together after the schema appears or after an outage."""
        with self.lock:
            if not self.db.usable:
                return {"synced": False, "db_status": self.db.status}
            try:
                if self.seeded_offline and not self.pending_reset and self.db.count("dma_master") > 0:
                    # Booted from the Data_Pack while the database was away: the database holds the real
                    # state. Reload it, then replay whatever was ingested in the meantime.
                    inputs = list(self.offline_inputs)
                    self.seeded_offline = False
                    self.offline_inputs.clear()
                    self._load_from_db()
                    for entity, data, filename, source in inputs:
                        self.ingest_bytes(entity, data, filename=filename, source=source)
                    log_event("db.reloaded", replayed=len(inputs))
                    return {"synced": True, "reloaded": True, "replayed": len(inputs), "db_status": self.db.status}
                if self.pending_reset:
                    self.db.rpc("probaho_reset")
                    self.pending_reset = False
            except DbError as e:
                self.db.check()
                return {"synced": False, "db_status": self.db.status, "errors": [str(e)[:200]]}
            # Copy under the lock, push outside it: a slow or hanging database must not stall /api/health and the other readers.
            batches = list(self.batches)
            jobs = [(self.db.upsert, t, list(self.tables[t].values()), KEYS[t]) for t in WRITE_ORDER]
            jobs.append((self.db.upsert, "validation_truth", list(self.truth.values()), ("dma_id", "ts", "obs_kind")))
            # oldest first, so the database's arrival sequence matches the order they were read
            jobs.append((self.db.upsert, "ingest_batches", [{**b, "db_sync": "synced"} for b in reversed(batches)], ("batch_id",)))
            known = {b["batch_id"] for b in batches}  # rejections of evicted batches would break the foreign key
            todo = [r for r in reversed(self.rejections) if r["batch_id"] in known and not r.get("_synced")]
        errors = []

        def push(fn, *args):
            try:
                fn(*args)
            except (DbError, ValueError, TypeError) as e:  # one bad table must not block the others
                errors.append(f"{args[0]}: {str(e)[:200]}")

        # In order with the per-batch write-through. Never take self.lock in here: seed_baseline holds it while waiting for write_lock.
        with self.write_lock:
            for fn, *args in jobs:
                push(fn, *args)
            todo = [r for r in todo if not r.get("_synced")]  # a concurrent sync_all may have sent them already
            n_err = len(errors)
            push(self.db.insert_ignore, "ingest_rejections", [public(r) for r in todo], ("batch_id", "row_number"))
            if len(errors) == n_err:
                for r in todo:
                    r["_synced"] = True
            if errors:
                self.pending_sync = True
            else:
                for b in batches:
                    b["db_sync"] = "synced"
                self.pending_sync = False
                self.seeded_offline = False
        if errors:
            log_event("db.sync_all", level="error", errors=errors)
            self.db.check()
            return {"synced": False, "db_status": self.db.status, "errors": errors}
        log_event("db.sync_all", rows=sum(len(j[2]) for j in jobs[: len(WRITE_ORDER)]))
        return {"synced": True, "db_status": self.db.status}

    # ---------- ingest ----------

    def dma_ids(self) -> set[str]:
        return {k[0] for k in self.tables["dma_master"]}

    def ingest_bytes(self, entity: str | None, data: bytes, *, filename: str, source: str) -> Batch:
        if self.seeded_offline and not self._defer_writes and len(self.offline_inputs) < 50:
            self.offline_inputs.append((entity, data, filename, source))  # replayed after the database is reloaded
        try:
            if entity == BOUNDARIES.name or (entity in (None, "", "auto") and b'"FeatureCollection"' in data[:4096]):
                return self._apply(run_boundaries(data, filename=filename, source=source, known_dmas=self.dma_ids()))
            try:
                rows, header, first = parse_file(data, filename)
            except ParseError as e:
                return self._apply(Batch(entity=entity or "unknown", filename=filename, source=source, error=str(e)))
            if entity in (None, "", "auto"):
                entity = self.schemas.detect(header)
                if entity is None:
                    return self._apply(Batch(entity="unknown", filename=filename, source=source,
                                             error=f"could not match the columns ({', '.join(header[:12])}) to any schema"))
            if entity not in ENTITIES:
                return self._apply(Batch(entity=entity, filename=filename, source=source, error=f"unknown entity {entity!r}"))
            with self.lock:
                b = run_batch(entity, rows, filename=filename, source=source, schemas=self.schemas, known_dmas=self.dma_ids(), first_row=first)
            return self._apply(b)
        except Exception as e:  # noqa: BLE001 — any unreadable input is a logged rejection, never a 500
            log_event("ingest.failed", level="error", file=filename, error=f"{type(e).__name__}: {str(e)[:200]}")
            return self._apply(Batch(entity=entity or "unknown", filename=filename, source=source, error=f"could not read the file ({type(e).__name__})"))

    def _apply(self, b: Batch) -> Batch:
        """Memory first (under the lock), then the database (outside it, in arrival order), then the logs."""
        b.rejections, b.warnings, b.error = redact(b.rejections), redact(b.warnings), redact(b.error)
        with self.lock:
            table = self.tables.get(b.entity)
            if table is not None:
                for rec in b.accepted:
                    table[tuple(rec.get(k) for k in KEYS[b.entity])] = rec
            for t in b.truth:
                self.truth[(t["dma_id"], t["ts"], t["obs_kind"])] = t
            if b.error:
                b.rejections = [{"row_number": 0, "reasons": [{"code": "unreadable_file", "field": None, "message": b.error}], "row_preview": {}}]
            if b.accepted:
                self.version += 1
        total_rejected = len(b.rejections)
        kept = b.rejections[:MAX_REJECTIONS_KEPT]
        if total_rejected > len(kept):
            b.warnings.append({"row_number": None, "code": "rejections_truncated", "message": f"{total_rejected - len(kept)} more rejected rows are counted but not listed"})
        rejections = [{**r, "batch_id": b.batch_id, "entity": b.entity, "filename": b.filename, "received_at": b.received_at} for r in kept]
        with self.write_lock:
            b.db_sync = self._write_through(b, rejections, total_rejected)
        with self.lock:
            for r in rejections:
                r["_synced"] = b.db_sync == "synced"
            summary = {**b.summary(), "rejected": total_rejected}
            self.batches.appendleft(summary)
            for r in reversed(rejections):  # newest batch first, its rows in file order
                self.rejections.appendleft(r)
        log_event("ingest.batch", batch_id=b.batch_id, entity=b.entity, file=b.filename, source=b.source, accepted=len(b.accepted),
                  rejected=total_rejected, warnings=len(b.warnings), ms=summary["duration_ms"], db_sync=b.db_sync)
        for r in rejections[:MAX_REJECTIONS_LOGGED]:
            log_event("ingest.reject", level="warning", batch_id=b.batch_id, entity=b.entity, file=b.filename, row=r["row_number"],
                      codes=[x["code"] for x in r["reasons"]], preview=r["row_preview"])
        return b

    def _write_through(self, b: Batch, rejections: list[dict], total_rejected: int) -> str:
        if self._defer_writes:
            return "deferred"
        if not self.db.usable or self.pending_reset:  # an owed probaho_reset would wipe this write; sync_all pushes it after
            self.pending_sync = self.pending_sync or bool(b.accepted or rejections)
            return "memory_only"
        try:
            if b.accepted and b.entity in KEYS:
                self.db.upsert(b.entity, b.accepted, KEYS[b.entity])
            self.db.upsert("validation_truth", b.truth, ("dma_id", "ts", "obs_kind"))
            self.db.upsert("ingest_batches", [{**b.summary(), "rejected": total_rejected, "db_sync": "synced"}], ("batch_id",))
            # idempotent: a retried POST whose first response was lost must not hit the (batch_id, row_number) unique index
            self.db.insert_ignore("ingest_rejections", [public(r) for r in rejections], ("batch_id", "row_number"))
            return "synced"
        except (DbError, ValueError, TypeError) as e:
            log_event("db.write_failed", level="error", batch_id=b.batch_id, error=str(e)[:300])
            self.db.check()
            self.pending_sync = True
            return "failed"

    def run_holdout(self) -> dict:
        """The organizers' optional self-test file: partial metric rows completed from the last known row."""
        path = self.pack / "samples" / "holdout_injection.csv"
        rows = list(csv.DictReader(path.read_text(encoding="utf-8-sig").splitlines()))
        completed, imputed = [], []
        with self.lock:
            metrics = self.tables["dma_metrics"]
            for r in rows:
                ts = to_utc(r["ts"])
                prior = sorted((m for m in metrics.values() if m["dma_id"] == r["dma_id"] and m["ts"] < ts and m.get("metered_consumption_kl") is not None),
                               key=lambda m: m["ts"])
                filled = dict(r)
                fields = []
                if prior:
                    last = prior[-1]
                    for f in ("metered_consumption_kl", "inflow_kl"):
                        if not filled.get(f) and last.get(f) is not None:
                            filled[f] = str(last[f])
                            fields.append({"field": f, "value": last[f], "from": f"{last['dma_id']} {last['ts']}"})
                if not filled.get("data_quality_flags"):
                    filled["data_quality_flags"] = "estimated"
                    fields.append({"field": "data_quality_flags", "value": ["estimated"], "from": "rule: imputed rows are marked estimated"})
                completed.append(filled)
                imputed.append({"dma_id": r["dma_id"], "ts": ts, "night_flow_kl_h": float(r["night_flow_kl_h"]), "imputed": fields})
            buf = io.StringIO()
            cols = ["dma_id", "ts", "metered_consumption_kl", "night_flow_kl_h", "inflow_kl", "data_quality_flags", "ground_truth_tag", "notes_for_team_validation"]
            w = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            w.writerows(completed)
            b = self.ingest_bytes("dma_metrics", buf.getvalue().encode(), filename="holdout_injection.csv (completed)", source="holdout")
        return {"batch": b.summary(), "rows": imputed}

    # ---------- reads ----------

    def clock(self) -> dict:
        """Platform time = the latest event the platform has ingested (the data is replayed, not live)."""
        best, basis = None, None
        with self.lock:
            for entity, fields in CLOCK_FIELDS.items():
                for rec in self.tables[entity].values():
                    for f in fields:
                        v = rec.get(f)
                        if v and (best is None or v > best):
                            best, basis = v, (entity, rec, f)
        if best is None:
            return {"now": None, "local": None, "basis": None}
        entity, rec, f = basis
        ident = rec.get("report_id") or rec.get("event_id") or rec.get("wo_id") or f"{rec.get('dma_id')} metric row"
        local = datetime.fromisoformat(best.replace("Z", "+00:00")).astimezone(BST)
        return {"now": best, "local": local.strftime("%Y-%m-%d %H:%M BST (UTC+6)"), "basis": f"{ident} · {entity}.{f}"}

    def summary(self) -> dict:
        with self.lock:
            entities = []
            for t in TABLES:
                rows = self.tables[t].values()
                rejected = sum(1 for r in self.rejections if r["entity"] == t)
                entities.append({
                    "entity": t,
                    "label": ENTITIES[t].label if t in ENTITIES else BOUNDARIES.label,
                    "schema": f"{t}.schema.json" if t in ENTITIES else "GeoJSON (checked in code)",
                    "rows": len(rows),
                    "by_source": dict(Counter(r.get("source", "?") for r in rows)),
                    "rejected": rejected,
                    "last_batch": next((b["received_at"] for b in self.batches if b["entity"] == t), None),
                })
            quirks: Counter = Counter()
            for b in self.batches:
                quirks.update(b.get("quirks") or {})
            metrics = self.tables["dma_metrics"].values()
            return {
                "entities": entities,
                "totals": {
                    "accepted": sum(len(t) for t in self.tables.values()),
                    "rejected_rows": len(self.rejections),
                    "batches": len(self.batches),
                    "source_types": sum(1 for e in entities if e["rows"] > 0),
                    "generated_metric_rows": sum(1 for m in metrics if m.get("is_generated")),
                    "starter_metric_rows": sum(1 for m in metrics if m.get("source") == "starter"),
                    "ground_truth_quarantined": len(self.truth),
                },
                "quirks": dict(quirks.most_common()),
                "clock": self.clock(),
                "db": self.db_state(),
                "state_version": self.version,
                "loaded_from": self.loaded_from,
            }

    def db_state(self) -> dict:
        return {"status": self.db.status, "detail": self.db.detail, "checked_at": self.db.checked_at,
                "pending_sync": self.pending_sync or self.pending_reset or self.seeded_offline
                                or bool(getattr(getattr(self, "case_book", None), "pending", None))}

    def dmas(self) -> list[dict]:
        with self.lock:
            bounds = {k[0]: v for k, v in self.tables[BOUNDARIES.name].items()}
            sites = list(self.tables["critical_sites"].values())
            metrics = list(self.tables["dma_metrics"].values())
            out = []
            for d in sorted(self.tables["dma_master"].values(), key=lambda d: d["dma_id"]):
                mine = [m for m in metrics if m["dma_id"] == d["dma_id"]]
                b = bounds.get(d["dma_id"])
                out.append({
                    **{k: d.get(k) for k in ("dma_id", "name", "zone_code", "centroid_lat", "centroid_lon", "population_est", "pipe_km_est")},
                    "boundary": b and {"geometry": b["geometry"], "generated": b["generated"]},
                    "critical_sites": [s for s in sites if s["dma_id"] == d["dma_id"]],
                    "metric_rows": {"starter": sum(1 for m in mine if m["source"] == "starter"), "generated": sum(1 for m in mine if m.get("is_generated")),
                                    "other": sum(1 for m in mine if m["source"] not in ("starter",) and not m.get("is_generated"))},
                })
            return out

    def metrics(self, dma_id: str) -> list[dict]:
        with self.lock:
            rows = [m for m in self.tables["dma_metrics"].values() if m["dma_id"] == dma_id]
        return sorted(rows, key=lambda m: (m["ts"], m["obs_kind"]))

    def rows(self, entity: str) -> list[dict]:
        with self.lock:
            return list(self.tables[entity].values())
