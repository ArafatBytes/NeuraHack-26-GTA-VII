"""Case workflow: a human opens a case from a queue item, assigns it, a crew acts, it is resolved,
escalated or marked a false positive. Every step is checked server-side and appended to an audit trail.

WHY this exists: the platform only recommends. A case is the record of the human decision that
follows a recommendation (who owns it, what happens next, how it ended). Nothing here is created
or advanced automatically, with one recorded exception: closing a work order closes the matching
case, logged as "system: work order closed".

State lives in memory (guarded by one lock) and is written through to Supabase tables `cases` and
`case_audit`. A database failure never fails a request: the case is flagged pending and is retried
with the next write.
"""

from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Any

from .db import DbError
from .ingest import to_utc
from .logs import log_event

ROLES = ("coordinator", "crew_lead", "nrw_analyst")
STATUSES = ("open", "assigned", "acknowledged", "in_progress", "resolved", "escalated", "false_positive")
ACTIVE = {"open", "assigned", "acknowledged", "in_progress", "escalated"}  # a DMA has at most one of these
WORKING = {"open", "assigned", "acknowledged", "in_progress"}
SYSTEM_ACTOR = "system: work order closed"
MIN_CONFIDENCE = 0.5  # below this (or review_required) a human must say they reviewed the evidence

# action -> (roles allowed, statuses it may start from, status it leads to; None = unchanged)
RULES: dict[str, tuple[tuple[str, ...], set[str], str | None]] = {
    "assign": (("coordinator",), {"open", "assigned"}, "assigned"),
    "acknowledge": (("crew_lead",), {"assigned"}, "acknowledged"),
    "start": (("crew_lead",), {"acknowledged"}, "in_progress"),
    "resolve": (("crew_lead",), {"in_progress"}, "resolved"),
    "escalate": (("coordinator",), WORKING, "escalated"),
    "close": (("coordinator",), ACTIVE, "resolved"),
    "false_positive": (("nrw_analyst",), WORKING, "false_positive"),
    "reopen": (("coordinator",), {"resolved", "false_positive"}, "open"),
    "note": (ROLES, set(STATUSES), None),
}
ACTIONS = ("open", *RULES)


class CaseError(Exception):
    """An error with the HTTP status the router should answer with."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def evidence_hash(card: Any) -> str:
    """Fingerprint of the evidence card the human saw, so the audit records what the decision rested on."""
    return hashlib.sha256(json.dumps(card, sort_keys=True, default=str).encode()).hexdigest()[:16]


def band(conf: float | None) -> str:
    return "unknown" if conf is None else "high" if conf >= 0.75 else "medium" if conf >= 0.5 else "low"


def needs_review_ack(case: dict) -> bool:
    of = case["opened_from"]
    conf = of.get("confidence")
    return bool(of.get("review_required")) or conf is None or conf < MIN_CONFIDENCE


def available_actions(case: dict) -> dict[str, list[str]]:
    """role -> the actions that role may take on this case right now (the UI offers exactly these)."""
    out: dict[str, list[str]] = {r: [] for r in ROLES}
    for action, (roles, froms, _to) in RULES.items():
        if case["status"] in froms:
            for r in roles:
                out[r].append(action)
    return out


def snapshot_from_queue_item(it: dict, policy: str | None) -> dict:
    ns = it.get("next_step") or {}
    return {
        "rank": it.get("rank"), "priority": it.get("priority"), "confidence": it.get("confidence"),
        "confidence_band": it.get("confidence_band"), "pattern": it.get("pattern"), "pattern_label": it.get("pattern_label"),
        "next_step": ns, "review_required": bool(it.get("review_required")), "review_reasons": it.get("review_reasons") or [],
        "policy_version": policy, "evidence_card": it.get("evidence_card"), "crew_suggestion": it.get("crew_suggestion"),
        "source": "queue",
    }


def snapshot_from_roles(dma_id: str, roles: dict) -> dict:
    """Used only when the fused queue cannot be built: a plain summary of the four role readings,
    always marked for human review, with no rank, priority or confidence invented."""
    lines = {n: (r.get("dmas", {}).get(dma_id) or {}) for n, r in roles.items()}
    temporal = lines.get("temporal", {})
    summ = lambda n: lines.get(n, {}).get("summary") or "no reading"  # noqa: E731
    step = "Verify remotely first: call reporters, check meter and SCADA history"
    card = {
        "header": f"CASE CANDIDATE: {dma_id} | queue ranking unavailable",
        "pattern": temporal.get("finding") or "no pattern",
        "evidence": f"{summ('temporal')}; {summ('reports')}",
        "impact": summ("impact"),
        "next_step": step,
        "caveat": "Opened from the four role summaries because the fused queue was not available; rank, priority and confidence are not set.",
    }
    return {
        "rank": None, "priority": None, "confidence": None, "confidence_band": "unknown", "pattern": temporal.get("finding"),
        "pattern_label": temporal.get("finding"), "next_step": {"key": "remote_verify", "label": step, "crew_type": None, "why": ""},
        "review_required": True, "review_reasons": ["fused queue unavailable: opened from role summaries"],
        "policy_version": None, "evidence_card": card, "crew_suggestion": None, "source": "role_summaries",
    }


class CaseBook:
    def __init__(self, store: Any):
        self.store = store
        self.lock = threading.RLock()
        self.write_lock = threading.Lock()  # database writes in order, outside self.lock
        self.cases: dict[str, dict] = {}
        self.audit: dict[str, list[dict]] = {}
        self.pending: set[str] = set()  # case ids whose latest state is not in the database yet
        # Case ids are numbered from memory, so memory must hold the stored cases first; until a load succeeds,
        # a new CASE-0001 could overwrite a stored one and mix the two audit trails.
        self.loaded = not store.db.enabled

    # ---------- persistence ----------

    def load(self) -> None:
        db = self.store.db
        if not db.usable:
            return
        try:
            cases = db.select_all("cases", order="case_id")
            audit = db.select_all("case_audit", order="case_id,seq")
        except DbError as e:
            log_event("cases.load_failed", level="error", error=str(e)[:300])
            return
        with self.lock:
            stamps = ("created_at", "updated_at", "at", "created_at_platform", "updated_at_platform", "at_platform")
            fix = lambda r: {k: (to_utc(v) if k in stamps and isinstance(v, str) else v) for k, v in r.items()}  # noqa: E731
            self.cases = {c["case_id"]: fix(c) for c in cases}
            self.audit = {}
            for a in audit:
                self.audit.setdefault(a["case_id"], []).append(fix(a))
            self.loaded = True
        log_event("cases.loaded", cases=len(cases), audit=len(audit))

    def _persist(self, case_ids: set[str]) -> str:
        """Write these cases (and any earlier unsynced ones). Returns 'synced' | 'pending' | 'memory_only'."""
        db = self.store.db
        if not db.enabled:
            return "memory_only"
        with self.lock:
            self.pending |= case_ids
        with self.write_lock:
            if not db.usable or self.store.pending_reset:  # an owed probaho_reset would wipe this write; flush runs after it
                return "pending"
            with self.lock:
                ids = set(self.pending)
                cases = [dict(self.cases[i]) for i in ids if i in self.cases]
                audit = [dict(a) for i in ids for a in self.audit.get(i, [])]
            try:
                db.upsert("cases", cases, ("case_id",))
                db.upsert("case_audit", audit, ("case_id", "seq"))
            except (DbError, ValueError, TypeError) as e:
                log_event("cases.write_failed", level="error", error=str(e)[:300])
                return "pending"
            with self.lock:
                self.pending -= ids
            return "synced"

    # ---------- helpers ----------

    def _stamp(self) -> tuple[str, str | None]:
        return _now(), self.store.clock().get("now")

    def _append(self, case: dict, action: str, frm: str | None, actor_role: str, actor: str, note: str | None, detail: str | None = None) -> dict:
        at, plat = self._stamp()
        rows = self.audit.setdefault(case["case_id"], [])
        entry = {"case_id": case["case_id"], "seq": len(rows) + 1, "action": action, "from_status": frm, "to_status": case["status"],
                 "actor_role": actor_role, "actor": actor, "at": at, "at_platform": plat, "note": note or None, "detail": detail,
                 "evidence_hash": evidence_hash(case["opened_from"].get("evidence_card"))}
        rows.append(entry)
        case["updated_at"], case["updated_at_platform"] = at, plat
        return entry

    def _crew(self, ident: str) -> dict | None:
        return next((c for c in self.store.rows("crews") if c["crew_id"] == ident), None)

    def view(self, case: dict, with_audit: bool = False) -> dict:
        with self.lock:
            out = {**case, "audit_count": len(self.audit.get(case["case_id"], [])), "available_actions": available_actions(case),
                   "needs_review_ack": needs_review_ack(case), "db_sync": "pending" if case["case_id"] in self.pending else "synced" if self.store.db.enabled else "memory_only"}
            if with_audit:
                out["audit"] = [dict(a) for a in self.audit.get(case["case_id"], [])]
            return out

    def get(self, case_id: str) -> dict:
        with self.lock:
            if case_id not in self.cases:
                raise CaseError(404, f"{case_id} is not a known case")
            return self.cases[case_id]

    def active_for(self, dma_id: str) -> dict | None:
        with self.lock:
            return next((c for c in self.cases.values() if c["dma_id"] == dma_id and c["status"] in ACTIVE), None)

    def list(self, status: str | None = None, dma_id: str | None = None) -> list[dict]:
        with self.lock:
            rows = [c for c in self.cases.values() if (not status or c["status"] == status) and (not dma_id or c["dma_id"] == dma_id)]
            return [self.view(c) for c in sorted(rows, key=lambda c: c["case_id"], reverse=True)]

    # ---------- actions ----------

    def open(self, dma_id: str, snapshot: dict, actor_role: str, actor: str, note: str | None, review_ack: bool) -> dict:
        if actor_role != "coordinator":
            raise CaseError(403, "Only a coordinator can open a case.")
        if dma_id not in self.store.dma_ids():
            raise CaseError(404, f"{dma_id} is not in dma_master")
        if not self.loaded:
            self.load()
        if not self.loaded:
            raise CaseError(503, "Stored cases could not be read from the database yet, so a new case number could overwrite an existing case. Try again when the database is back.")
        with self.lock:
            if (c := self.active_for(dma_id)):
                raise CaseError(409, f"{dma_id} already has an active case, {c['case_id']} ({c['status'].replace('_', ' ')}). Work that one or close it first.")
            probe = {"opened_from": snapshot}
            if needs_review_ack(probe) and not review_ack:
                raise CaseError(422, "This item needs human review (review required or confidence below 50%). Confirm you reviewed the evidence with review_acknowledged: true.")
            n = 1 + max((int(i.split("-")[1]) for i in self.cases), default=0)
            at, plat = self._stamp()
            case = {"case_id": f"CASE-{n:04d}", "dma_id": dma_id, "status": "open", "opened_from": snapshot, "owner_role": "coordinator", "owner": actor,
                    "sent_to": None, "next_step": (snapshot.get("next_step") or {}).get("label"), "resolution_code": None, "notes": [],
                    "false_positive_reason": None, "review_acknowledged": bool(review_ack), "work_order_id": None,
                    "created_at": at, "updated_at": at, "created_at_platform": plat, "updated_at_platform": plat}
            self.cases[case["case_id"]] = case
            entry = self._append(case, "open", None, actor_role, actor, note, "opened by a human from the queue item" + ("; review acknowledged" if review_ack else ""))
            if note:
                case["notes"].append({"at": entry["at"], "actor": actor, "text": note})
        log_event("case.opened", case_id=case["case_id"], dma_id=dma_id, actor_role=actor_role)
        self._persist({case["case_id"]})
        return self.view(case, True)

    def act(self, case_id: str, action: str, actor_role: str, actor: str, *, note: str | None = None, owner: str | None = None, owner_role: str | None = None,
            sent_to: str | None = None, next_step: str | None = None, work_order_id: str | None = None, review_ack: bool = False,
            resolution_code: str | None = None, false_positive_reason: str | None = None) -> dict:
        if action not in RULES:
            raise CaseError(422, f"unknown action {action!r}; use one of: {', '.join(RULES)}")
        roles, froms, to = RULES[action]
        if actor_role not in roles:
            raise CaseError(403, f"A {actor_role.replace('_', ' ')} cannot {action.replace('_', ' ')} a case. Allowed: {', '.join(r.replace('_', ' ') for r in roles)}.")
        with self.lock:
            case = self.get(case_id)
            if case["status"] not in froms:
                raise CaseError(409, f"{case_id} is {case['status'].replace('_', ' ')}; '{action}' is only possible from: {', '.join(s.replace('_', ' ') for s in sorted(froms))}.")
            frm, detail = case["status"], None
            if action in ("note", "escalate") and not (note or "").strip():
                raise CaseError(422, f"A note is required to {action}.")
            if action in ("resolve", "close") and not (resolution_code or "").strip():
                raise CaseError(422, "A resolution_code is required.")
            if action == "false_positive" and not (false_positive_reason or "").strip():
                raise CaseError(422, "A false_positive_reason is required.")
            if action == "assign":
                owner = (owner or "").strip()
                if not owner:
                    raise CaseError(422, "owner is required: a crew id such as CREW-N1, or a person.")
                if needs_review_ack(case) and not (review_ack or case["review_acknowledged"]):
                    raise CaseError(422, "This case needs human review (review required or confidence below 50%). Confirm with review_acknowledged: true before assigning it.")
                crew = self._crew(owner) if owner.startswith("CREW-") else None
                if owner.startswith("CREW-") and not crew:
                    raise CaseError(422, f"{owner} is not a crew in crews.csv")
                case["owner"], case["owner_role"] = owner, owner_role or "crew_lead"
                case["sent_to"] = (sent_to or "").strip() or (f"{owner} ({crew['crew_name']})" if crew else owner)
                case["next_step"] = (next_step or "").strip() or case["next_step"]
                if work_order_id:
                    case["work_order_id"] = work_order_id.strip()
                case["review_acknowledged"] = case["review_acknowledged"] or review_ack
                detail = f"owner {case['owner']} ({case['owner_role'].replace('_', ' ')}); sent to {case['sent_to']}; next step: {case['next_step']}"
            elif action in ("resolve", "close"):
                case["resolution_code"] = resolution_code.strip()
                detail = f"resolution: {case['resolution_code']}"
            elif action == "false_positive":
                case["false_positive_reason"], case["resolution_code"] = false_positive_reason.strip(), "false_positive"
                detail = f"reason: {case['false_positive_reason']}"
            elif action == "reopen":
                if (other := self.active_for(case["dma_id"])):
                    raise CaseError(409, f"{case['dma_id']} already has an active case, {other['case_id']}.")
                case["resolution_code"] = case["false_positive_reason"] = None
                detail = "reopened by a coordinator"
            if to:
                case["status"] = to
            entry = self._append(case, action, frm, actor_role, actor, note, detail)
            if note:
                case["notes"].append({"at": entry["at"], "actor": actor, "text": note})
        log_event("case.action", case_id=case_id, action=action, actor_role=actor_role, from_status=frm, to_status=case["status"])
        self._persist({case_id})
        return self.view(case, True)

    def on_work_order_closed(self, wo: dict, audit_entry: dict | None = None) -> list[str]:
        """The one non-human transition. A closed work order resolves its case: the case linked to it,
        or, for a suspected_leak order, the active unlinked case on the same DMA. Recorded as a system action.
        Callers may pass any work-order update; only status "closed" closes anything."""
        if wo.get("status") != "closed":
            return []
        code = wo.get("resolution_code") or "work_order_closed"
        closed: list[str] = []
        with self.lock:
            for case in self.cases.values():
                linked = case.get("work_order_id") == wo.get("wo_id")
                if case["status"] not in ACTIVE or case["dma_id"] != wo.get("dma_id"):
                    continue
                if not (linked or (wo.get("type") == "suspected_leak" and not case.get("work_order_id"))):
                    continue
                frm = case["status"]
                case["status"], case["resolution_code"], case["work_order_id"] = "resolved", code, wo.get("wo_id")
                said = (audit_entry or {}).get("note") or (audit_entry or {}).get("notes")  # scenario E's audit carries "notes"
                self._append(case, "work_order_closed", frm, "system", SYSTEM_ACTOR, said, f"{wo.get('wo_id')} closed ({code}); case resolved automatically")
                closed.append(case["case_id"])
        if closed:
            log_event("case.system_close", work_order=wo.get("wo_id"), cases=closed)
            self._persist(set(closed))
        return closed

    # ---------- export ----------

    def export(self) -> dict:
        with self.lock:
            cases = [self.view(c, True) for c in sorted(self.cases.values(), key=lambda c: c["case_id"])]
        return {"exported_at": _now(), "clock": self.store.clock(), "cases": cases}


def book(store: Any) -> CaseBook:
    """The one CaseBook for this store (created on first use)."""
    if not hasattr(store, "case_book"):
        store.case_book = CaseBook(store)
    return store.case_book


def on_startup(store: Any) -> None:
    book(store).load()


def reset(store: Any) -> None:
    """Call from /api/admin/reset: probaho_reset() truncates the case tables, so memory must follow."""
    b = book(store)
    with b.lock:
        b.cases.clear()
        b.audit.clear()
        b.pending.clear()
        b.loaded = True  # the reset empties the database tables too (now, or as soon as it is reachable)


def flush(store: Any) -> str:
    """Push cases left pending by a database outage (call after the database comes back)."""
    b = book(store)
    if not b.loaded:
        b.load()
    return b._persist(set()) if b.pending else "synced"


def on_work_order_closed(store: Any, wo: dict, audit_entry: dict | None = None) -> list[str]:
    return book(store).on_work_order_closed(wo, audit_entry)


CSV_FIELDS = ["case_id", "dma_id", "case_status", "owner", "sent_to", "seq", "action", "from_status", "to_status", "actor_role", "actor",
              "at_utc", "at_platform", "note", "detail", "evidence_hash"]


def _cell(v: Any) -> Any:
    """Free text that starts like a formula would run in Excel; prefix it so it stays text."""
    return f"'{v}" if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


def export_csv(data: dict) -> str:
    import csv
    import io

    buf = io.StringIO()
    w = csv.DictWriter(buf, CSV_FIELDS)
    w.writeheader()
    for c in data["cases"]:
        for a in c["audit"]:
            row = {"case_id": c["case_id"], "dma_id": c["dma_id"], "case_status": c["status"], "owner": c["owner"], "sent_to": c["sent_to"],
                   **{k: a.get(k) for k in ("seq", "action", "from_status", "to_status", "actor_role", "actor", "note", "detail", "evidence_hash")},
                   "at_utc": a["at"], "at_platform": a["at_platform"]}
            w.writerow({k: _cell(v) for k, v in row.items()})
    return buf.getvalue()
