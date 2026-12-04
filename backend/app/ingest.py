"""Schema-driven ingest.

Every row goes through the same four steps:
  1. coerce   — undo the documented CSV quirks, guided by the field types in the organizers'
                JSON schema (pipe lists → arrays, numeric strings → numbers, "" and the literal
                "null" → null where the schema allows null);
  2. validate — the organizers' own schema file in Data_Pack/schemas, JSON Schema 2020-12,
                with timestamps required to be real RFC 3339 times carrying a timezone;
  3. refer    — the DMA must exist in dma_master;
  4. split    — accepted rows lose ground_truth_tag (kept for offline validation only),
                gain lineage fields (source, batch_id), and plausibility warnings are recorded.

A rejected row is never half-applied: it is either accepted whole or rejected with every reason.
"""

from __future__ import annotations

import csv
import io
import json
import re
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker

from .logs import redact

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_ROWS = 20_000


@dataclass(frozen=True)
class Entity:
    name: str
    key: tuple[str, ...]
    label: str
    dma_field: str | None = "dma_id"  # field that must exist in dma_master (None: no check)


ENTITIES: dict[str, Entity] = {
    e.name: e
    for e in (
        Entity("dma_master", ("dma_id",), "DMA master", dma_field=None),
        Entity("dma_metrics", ("dma_id", "ts", "obs_kind"), "DMA metrics"),
        Entity("citizen_reports", ("report_id",), "Citizen reports", dma_field=None),  # hint is checked softly
        Entity("work_orders", ("wo_id",), "Work orders"),
        Entity("pressure_events", ("event_id",), "Pressure events"),
        Entity("critical_sites", ("site_id",), "Critical sites"),
        Entity("crews", ("crew_id",), "Crews", dma_field=None),
        Entity("landmark_gazetteer", ("landmark_id",), "Landmark gazetteer"),
    )
}
BOUNDARIES = Entity("dma_boundaries", ("dma_id",), "DMA boundaries")

# Fields the platform adds to every accepted row. Uploaded files cannot set them.
LINEAGE = ("source", "batch_id")
METRIC_EXTRAS = ("obs_kind", "is_generated", "values_observed_at", "flags_applied_at")
TRUTH_FIELDS = ("ground_truth_tag", "notes_for_team_validation")

_TS = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$")
_FORMATS = FormatChecker(formats=())


@_FORMATS.checks("date-time", raises=ValueError)
def _is_datetime(value: object) -> bool:
    if not isinstance(value, str):
        return True  # the type check reports non-strings
    if not _TS.match(value):
        return False
    datetime.fromisoformat(value.replace("Z", "+00:00"))  # rejects 2025-13-45 and the like
    return True


def to_utc(value: str) -> str:
    """Any RFC 3339 time → 'YYYY-MM-DDTHH:MM:SSZ' in UTC. Also accepts Postgres' '+00:00' form."""
    dt = datetime.fromisoformat(value.replace("Z", "+00:00").replace(" ", "T"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Schemas:
    """The organizers' schema files, loaded once."""

    def __init__(self, schema_dir: Path):
        self.dir = schema_dir
        self.validators: dict[str, Draft202012Validator] = {}
        self.props: dict[str, dict] = {}
        self.required: dict[str, set[str]] = {}
        for name in ENTITIES:
            schema = json.loads((schema_dir / f"{name}.schema.json").read_text(encoding="utf-8"))
            Draft202012Validator.check_schema(schema)
            self.validators[name] = Draft202012Validator(schema, format_checker=_FORMATS)
            self.props[name] = schema.get("properties", {})
            self.required[name] = set(schema.get("required", []))

    def datetime_fields(self, entity: str) -> list[str]:
        return [k for k, p in self.props[entity].items() if p.get("format") == "date-time"]

    def detect(self, header: list[str]) -> str | None:
        """Entity whose required fields are all present, preferring the closest match."""
        cols = set(header)
        fits = [(len(cols & set(self.props[e])) - len(cols - set(self.props[e])), e) for e in ENTITIES if self.required[e] <= cols]
        return max(fits)[1] if fits else None


# ---------- parsing ----------


class ParseError(ValueError):
    pass


def parse_file(data: bytes, filename: str) -> tuple[list[dict], list[str]]:
    """Rows and header of a CSV or JSON upload. Raises ParseError on anything unreadable."""
    if len(data) > MAX_FILE_BYTES:
        raise ParseError(f"file is {len(data) // 1024} KB; the limit is {MAX_FILE_BYTES // 1024} KB")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise ParseError("file is not UTF-8 text") from None
    if filename.lower().endswith(".json") or text.lstrip()[:1] in ("[", "{"):
        try:
            doc = json.loads(text)
        except json.JSONDecodeError as e:
            raise ParseError(f"invalid JSON: {e.msg} (line {e.lineno})") from None
        rows = doc if isinstance(doc, list) else [doc]
        if not all(isinstance(r, dict) for r in rows):
            raise ParseError("JSON must be an object or a list of objects")
        header = sorted({k for r in rows for k in r})
    else:
        reader = csv.DictReader(io.StringIO(text))
        header = [h.strip() for h in (reader.fieldnames or [])]
        if not header:
            raise ParseError("CSV has no header row")
        reader.fieldnames = header
        rows = list(reader)
    if len(rows) > MAX_ROWS:
        raise ParseError(f"{len(rows)} rows; the limit is {MAX_ROWS}")
    return rows, header


# ---------- one batch ----------


@dataclass
class Batch:
    entity: str
    filename: str
    source: str
    batch_id: str = field(default_factory=lambda: "B-" + uuid.uuid4().hex[:10])
    received_at: str = field(default_factory=lambda: datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"))
    accepted: list[dict] = field(default_factory=list)
    rejections: list[dict] = field(default_factory=list)
    warnings: list[dict] = field(default_factory=list)
    quirks: Counter = field(default_factory=Counter)
    truth: list[dict] = field(default_factory=list)
    duration_ms: float = 0.0
    db_sync: str = "pending"
    error: str | None = None  # whole-file problem (unreadable, unknown entity)

    def summary(self) -> dict:
        return {
            "batch_id": self.batch_id,
            "entity": self.entity,
            "filename": self.filename,
            "source": self.source,
            "received_at": self.received_at,
            "accepted": len(self.accepted),
            "rejected": len(self.rejections),
            "warnings": self.warnings[:50],
            "quirks": dict(self.quirks),
            "duration_ms": round(self.duration_ms, 1),
            "db_sync": self.db_sync,
        }


def _reason(err) -> dict:
    """jsonschema error → {code, field, message} an operator can read."""
    path = [str(p) for p in err.absolute_path]
    fld = path[0] if path else None
    inst = err.instance
    v = err.validator
    if v == "required":
        fld = err.message.split("'")[1]
        return {"code": "missing_field", "field": fld, "message": f"{fld} is required but empty or absent"}
    if v == "type":
        want = err.validator_value if isinstance(err.validator_value, str) else " or ".join(err.validator_value)
        return {"code": "wrong_type", "field": fld, "message": f"{fld} must be a {want}, got {inst!r}"}
    if v in ("minimum", "exclusiveMinimum", "maximum", "exclusiveMaximum"):
        return {"code": "out_of_range", "field": fld, "message": f"{fld} = {inst!r} is outside the allowed range ({v} {err.validator_value})"}
    if v == "enum":
        return {"code": "unknown_value", "field": fld, "message": f"{fld}: {inst!r} is not one of {', '.join(map(str, err.validator_value))}"}
    if v == "format":
        return {"code": "bad_timestamp", "field": fld, "message": f"{fld}: {inst!r} is not a valid timestamp with a timezone"}
    if v == "pattern":
        return {"code": "bad_format", "field": fld, "message": f"{fld}: {inst!r} does not match {err.validator_value}"}
    if v == "maxLength":
        return {"code": "too_long", "field": fld, "message": f"{fld} is longer than {err.validator_value} characters"}
    return {"code": v, "field": fld, "message": err.message[:200]}


def _coerce(raw: dict, props: dict, quirks: Counter) -> tuple[dict, list[str]]:
    """Undo documented CSV quirks using the schema's field types. Returns (row, ignored columns)."""
    row: dict = {}
    ignored: list[str] = []
    for k, v in raw.items():
        if k is None:  # csv: more values than header columns
            ignored.append("(extra values)")
            continue
        spec = props.get(k)
        if spec is None:
            if k not in TRUTH_FIELDS and k not in LINEAGE + METRIC_EXTRAS:
                ignored.append(k)
            row[k] = v.strip() if isinstance(v, str) else v
            continue
        types = spec.get("type", [])
        types = [types] if isinstance(types, str) else list(types)
        if isinstance(v, str):
            v = v.strip()
            if v == "":
                if "null" in types:
                    row[k] = None
                continue  # absent: a required field then fails validation
            if v.lower() == "null" and "null" in types:
                quirks["literal 'null' read as null"] += 1
                row[k] = None
                continue
            if "array" in types:
                row[k] = [t.strip() for t in v.split("|") if t.strip()]
                quirks["pipe-separated list split into an array"] += 1
                continue
            if "number" in types or "integer" in types:
                try:
                    n = float(v)
                except ValueError:
                    row[k] = v  # left as text so the type check names it
                    continue
                row[k] = int(n) if "number" not in types and n.is_integer() else n
                continue
        row[k] = v
    return row, ignored


def run_batch(
    entity: str,
    rows: list[dict],
    *,
    filename: str,
    source: str,
    schemas: Schemas,
    known_dmas: set[str],
) -> Batch:
    t0 = time.perf_counter()
    b = Batch(entity=entity, filename=filename, source=source)
    ent = ENTITIES[entity]
    props = schemas.props[entity]
    validator = schemas.validators[entity]
    dt_fields = schemas.datetime_fields(entity)
    seen: dict[tuple, int] = {}
    ignored_cols: set[str] = set()

    for n, raw in enumerate(rows, start=2):  # row 1 is the CSV header
        row, ignored = _coerce(raw, props, b.quirks)
        ignored_cols.update(ignored)
        candidate = {k: v for k, v in row.items() if k in props}
        reasons = [_reason(e) for e in sorted(validator.iter_errors(candidate), key=lambda e: list(e.absolute_path))]

        dma_field = ent.dma_field
        if dma_field and isinstance(candidate.get(dma_field), str) and candidate[dma_field] not in known_dmas:
            if entity != "dma_master":
                reasons.append({"code": "unknown_dma", "field": dma_field, "message": f"{candidate[dma_field]} is not in dma_master"})
        if reasons:
            b.rejections.append({"row_number": n, "reasons": reasons, "row_preview": _preview(raw)})
            continue

        for f in dt_fields:
            if candidate.get(f):
                candidate[f] = to_utc(candidate[f])
        for f in props:  # every schema field present, so rows look the same after a database round trip
            if f not in TRUTH_FIELDS:
                candidate.setdefault(f, None)
        _finish(entity, candidate, row, b, n, known_dmas)

        key = tuple(candidate.get(k) for k in ent.key)
        if key in seen:
            b.warnings.append({"row_number": n, "code": "duplicate_key", "message": f"same key as row {seen[key]}; the later row wins"})
            b.accepted = [r for r in b.accepted if tuple(r.get(k) for k in ent.key) != key]
        seen[key] = n
        b.accepted.append(candidate)

    if ignored_cols:
        b.warnings.append({"row_number": None, "code": "ignored_columns", "message": f"columns not in the {entity} schema were ignored: {', '.join(sorted(ignored_cols))}"})
    b.duration_ms = (time.perf_counter() - t0) * 1000
    return b


def _finish(entity: str, rec: dict, row: dict, b: Batch, n: int, known_dmas: set[str]) -> None:
    """Entity-specific normalisation of an accepted row, in place."""
    rec["source"] = b.source
    rec["batch_id"] = b.batch_id

    if entity == "dma_metrics":
        rec["obs_kind"] = "daily" if rec["ts"].endswith("T00:00:00Z") else "intraday_check"
        if rec["obs_kind"] == "intraday_check":
            b.quirks["intraday point-in-time check kept apart from daily rows"] += 1
        rec["is_generated"] = b.source.startswith("generated")
        rec["values_observed_at"] = rec["ts"]
        rec["flags_applied_at"] = None
        tag = row.get("ground_truth_tag")
        if tag:
            b.truth.append({"dma_id": rec["dma_id"], "ts": rec["ts"], "obs_kind": rec["obs_kind"], "ground_truth_tag": tag,
                            "note": row.get("notes_for_team_validation"), "source": b.source, "batch_id": b.batch_id})
            b.quirks["ground_truth_tag moved to the validation-only store"] += 1
        rec.pop("ground_truth_tag", None)
        nf, inflow = rec.get("night_flow_kl_h"), rec.get("inflow_kl")
        if nf is not None and inflow is not None and nf * 24 >= inflow:
            b.warnings.append({"row_number": n, "code": "implausible_night_flow",
                               "message": f"{rec['dma_id']} {rec['ts']}: night flow {nf} kL/h × 24 is not below inflow {inflow} kL"})
        if inflow is None:
            b.quirks["inflow_kl absent (allowed by schema)"] += 1
        if "billing_batch" in rec["data_quality_flags"]:
            b.quirks["billing_batch flag carried for the fusion layer"] += 1

    elif entity == "citizen_reports":
        hint = rec.get("dma_id_hint")
        if hint and hint not in known_dmas:
            b.warnings.append({"row_number": n, "code": "unknown_dma_hint", "message": f"{rec['report_id']}: hint {hint} is not in dma_master; cleared for landmark matching"})
            rec["dma_id_hint"] = None
        if not rec.get("dma_id_hint"):
            b.quirks["report without dma_id_hint (to be matched by landmark)"] += 1
        if rec.get("lat") is None or rec.get("lon") is None:
            b.quirks["report without coordinates"] += 1
        if rec.get("duplicate_of"):
            b.quirks["explicit duplicate_of link"] += 1

    elif entity == "pressure_events":
        if rec.get("ts_end") is None:
            b.quirks["empty ts_end read as an ongoing event"] += 1

    elif entity == "work_orders":
        if rec.get("assignee_role") is None:
            b.quirks["work order with no assignee"] += 1


def _preview(raw: dict) -> dict:
    """What the operator sees of a rejected row: every column, truncated and PII-redacted."""
    out = {}
    for k, v in raw.items():
        key = "(extra values)" if k is None else str(k)
        text = json.dumps(v, ensure_ascii=False) if not isinstance(v, str) else v
        out[key] = text if len(text) <= 120 else text[:117] + "…"
    return redact(out)


# ---------- DMA boundaries (GeoJSON; the organizers ship no schema for it) ----------


def run_boundaries(data: bytes, *, filename: str, source: str, known_dmas: set[str]) -> Batch:
    t0 = time.perf_counter()
    b = Batch(entity=BOUNDARIES.name, filename=filename, source=source)
    try:
        doc = json.loads(data.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        b.error = f"invalid GeoJSON: {e}"
        return b
    features = doc.get("features") if isinstance(doc, dict) and doc.get("type") == "FeatureCollection" else None
    if not isinstance(features, list):
        b.error = "expected a GeoJSON FeatureCollection"
        return b
    for n, f in enumerate(features, start=1):
        reasons = []
        props = (f or {}).get("properties") or {}
        geom = (f or {}).get("geometry") or {}
        dma = props.get("dma_id")
        if dma not in known_dmas:
            reasons.append({"code": "unknown_dma", "field": "dma_id", "message": f"{dma!r} is not in dma_master"})
        ring = (geom.get("coordinates") or [None])[0] if geom.get("type") == "Polygon" else None
        if not (isinstance(ring, list) and len(ring) >= 4 and ring[0] == ring[-1]
                and all(isinstance(p, list) and len(p) >= 2 and all(isinstance(c, (int, float)) for c in p[:2]) for p in ring)):
            reasons.append({"code": "bad_geometry", "field": "geometry", "message": "expected a closed Polygon ring of [lon, lat] pairs"})
        if reasons:
            b.rejections.append({"row_number": n, "reasons": reasons, "row_preview": _preview({"dma_id": dma, "geometry": geom.get("type")})})
            continue
        b.accepted.append({"dma_id": dma, "name": props.get("name"), "geometry": {"type": "Polygon", "coordinates": geom["coordinates"]},
                           "generated": False, "source": source, "batch_id": b.batch_id})
    b.duration_ms = (time.perf_counter() - t0) * 1000
    return b


def square_polygon(lat: float, lon: float, half: float = 0.0025) -> dict:
    """Same size as the two polygons the organizers supplied (0.005° × 0.005°)."""
    ring = [[lon - half, lat - half], [lon + half, lat - half], [lon + half, lat + half], [lon - half, lat + half], [lon - half, lat - half]]
    return {"type": "Polygon", "coordinates": [[[round(x, 6), round(y, 6)] for x, y in ring]]}
