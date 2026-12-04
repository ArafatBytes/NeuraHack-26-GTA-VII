"""Structured JSON logs on stdout, with PII redaction for anything that came from outside."""

from __future__ import annotations

import json
import logging
import re
import sys
import threading
from collections import deque
from datetime import datetime, timezone

_logger = logging.getLogger("probaho")
if not _logger.handlers:
    _h = logging.StreamHandler(sys.stdout)
    _h.setFormatter(logging.Formatter("%(message)s"))
    _logger.addHandler(_h)
    _logger.setLevel(logging.INFO)
    _logger.propagate = False

# Phone numbers (Bangladesh formats, Latin and Bangla digits), e-mail addresses and long digit runs
# such as account or national-ID numbers.
_PII = [
    (re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"), "[email]"),
    # 01712345678, +8801712345678, +880 1712-345678, 01712 345678 … also in Bangla digits (\d matches them)
    (re.compile(r"(?:\+?(?:88|৮৮)[0০]?[\s-]?)?[0০]?[1১][3-9৩-৯](?:[\s-]?\d){8}(?!\d)"), "[phone]"),
    (re.compile(r"\b\d{7,}\b"), "[number]"),
]


def redact(value: object) -> object:
    """Redact PII in a string, or in every string of a dict or list."""
    if isinstance(value, str):
        for pattern, mask in _PII:
            value = pattern.sub(mask, value)
        return value
    if isinstance(value, dict):
        return {redact(k) if isinstance(k, str) else k: redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    return value


# Recent events for the Health page and the metrics: already redacted, newest last.
RECENT: deque[dict] = deque(maxlen=1000)
_subscribers: list = []
_recent_lock = threading.Lock()


def subscribe(fn) -> None:
    """Call fn(record) for every event (record is the redacted dict). A failing subscriber never breaks logging."""
    if fn not in _subscribers:
        _subscribers.append(fn)


def recent(limit: int = 100, event_type: str | None = None) -> list[dict]:
    """Newest first; event_type matches the event name or its prefix before the first dot ("ingest" or "ingest.batch")."""
    with _recent_lock:
        items = list(RECENT)
    if event_type:
        items = [r for r in items if r["event"] == event_type or r["event"].split(".")[0] == event_type]
    return items[::-1][:limit]


def log_event(event: str, level: str = "info", **fields: object) -> None:
    record = redact({"ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), "level": level, "event": event, **fields})
    line = json.dumps(record, ensure_ascii=False, default=str)
    _logger.log(getattr(logging, level.upper(), logging.INFO), line)
    record = json.loads(line)  # JSON-safe copy (default=str applied)
    with _recent_lock:
        RECENT.append(record)
    for fn in _subscribers:
        try:
            fn(record)
        except Exception:  # noqa: BLE001 — metrics must never break the request that logged
            pass
