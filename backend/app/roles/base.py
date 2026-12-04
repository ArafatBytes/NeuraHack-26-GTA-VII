"""The contract every intelligence role follows.

A role is a module with:
    NAME: str          short id, e.g. "temporal"
    TITLE: str         shown in the UI, e.g. "Temporal / NRW anomaly"
    VERSION: str       bumped when its logic or model changes
    TECHNIQUES: list   e.g. ["robust baseline", "CUSUM", "gradient boosting"]
    run(ctx: Ctx) -> dict   returns {"dmas": {dma_id: envelope(...)}, "extra": {...}}

Rules for every role:
  - Read only from `ctx`. Never read ground_truth_tag (the store keeps it elsewhere anyway).
  - Return one envelope for EVERY DMA in ctx.dmas, even when the role has nothing to say about
    it (score 0, a finding such as "no reports", and a confidence that reflects the data).
  - Every number in an envelope must come from ctx data or a computation on it.
  - Scores and confidences are in [0, 1]. A role does not rank and does not decide; the fusion
    layer (Phase 3) does.
  - A role may raise; the registry turns that into status "down" and the others carry on.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime

import pandas as pd

STATUSES = ("ok", "degraded", "down")
KINDS = ("support", "against", "context")


@dataclass(frozen=True)
class Ctx:
    """A consistent snapshot of the platform state, taken under the store lock."""

    clock: str | None  # platform clock, ISO "YYYY-MM-DDTHH:MM:SSZ"
    now: datetime | None  # the same, as an aware datetime
    dmas: list[dict]  # dma_master rows, sorted by dma_id
    metrics: list[dict]  # dma_metrics rows (daily and intraday), sorted by (dma_id, ts)
    reports: list[dict]  # citizen_reports rows, sorted by ts
    work_orders: list[dict]
    pressure_events: list[dict]
    critical_sites: list[dict]
    crews: list[dict]
    gazetteer: list[dict]  # landmark_gazetteer rows; aliases is a pipe-separated string
    sensors: list[dict]  # [{sensor_id, dma_id, feed_status, last_live_at}] — latest known state per sensor
    features: pd.DataFrame = field(repr=False)  # metrics rows with features.FEATURE_COLUMNS, index aligned to `metrics`
    state_version: int = 0

    def hours_since(self, iso: str | None) -> float | None:
        if not iso or not self.now:
            return None
        return (self.now - datetime.fromisoformat(iso.replace("Z", "+00:00"))).total_seconds() / 3600


def evidence(label: str, value, *, unit: str | None = None, baseline=None, source: str | None = None, kind: str = "support") -> dict:
    """One inspectable fact. `source` names the rows it came from, e.g. "dma_metrics DMA-GUL-014 2025-12-01"."""
    assert kind in KINDS, kind
    if isinstance(value, float):
        value = round(value, 3)
    if isinstance(baseline, float):
        baseline = round(baseline, 3)
    return {"label": label, "value": value, "unit": unit, "baseline": baseline, "source": source, "kind": kind}


def clamp01(x: float) -> float:
    if x is None or (isinstance(x, float) and math.isnan(x)):
        return 0.0
    return max(0.0, min(1.0, float(x)))


def envelope(
    dma_id: str,
    *,
    score: float,
    confidence: float,
    finding: str,
    summary: str,
    evidence: list[dict] | None = None,
    caveats: list[str] | None = None,
    status: str = "ok",
    details: dict | None = None,
) -> dict:
    """What a role says about one DMA.

    score       how strongly this role's evidence points at a problem worth investigating (0-1)
    confidence  how much the role trusts its own score given data quality and coverage (0-1)
    finding     a short machine-friendly label, e.g. "physical_loss_suspected", "report_cluster", "no_sensor"
    summary     one sentence for an operator, using the cautious wording the brief asks for
                ("suspected loss", "needs verification", "unusual pattern")
    """
    assert status in STATUSES, status
    return {
        "dma_id": dma_id,
        "score": round(clamp01(score), 3),
        "confidence": round(clamp01(confidence), 3),
        "status": status,
        "finding": finding,
        "summary": summary,
        "evidence": evidence or [],
        "caveats": caveats or [],
        "details": details or {},
    }
