"""Structured JSON logs on stdout, with PII redaction for anything that came from outside."""

from __future__ import annotations

import json
import logging
import re
import sys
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
    (re.compile(r"(?:\+?88)?0?1[3-9]\d{8}\b"), "[phone]"),
    (re.compile(r"(?:\+?৮৮)?০?১[৩-৯][০-৯]{8}"), "[phone]"),
    (re.compile(r"\b\d{7,}\b"), "[number]"),
]


def redact(value: object) -> object:
    """Redact PII in a string, or in every string of a dict or list."""
    if isinstance(value, str):
        for pattern, mask in _PII:
            value = pattern.sub(mask, value)
        return value
    if isinstance(value, dict):
        return {k: redact(v) for k, v in value.items()}
    if isinstance(value, list):
        return [redact(v) for v in value]
    return value


def log_event(event: str, level: str = "info", **fields: object) -> None:
    record = {"ts": datetime.now(timezone.utc).isoformat(timespec="milliseconds"), "level": level, "event": event, **fields}
    _logger.log(getattr(logging, level.upper(), logging.INFO), json.dumps(redact(record), ensure_ascii=False, default=str))
