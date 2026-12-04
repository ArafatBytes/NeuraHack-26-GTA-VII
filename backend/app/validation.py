"""Validation of the intelligence roles: the evidence the brief asks for ("validation approach").

This is the ONLY place the organizers' ground_truth_tag is read, and only after the roles ran:
it joins the temporal role's per-row predictions with the quarantined tags to score them. The
roles never see the tags, so nothing here can leak into ranking.
"""

from __future__ import annotations

from collections import Counter

# organizer tag → the pattern class it corresponds to
TAG_TO_CLASS = {
    "physical_leak_onset": "physical_loss_suspected",
    "billing_batch_artifact": "billing_artifact",
    "heat_demand_surge": "demand_surge",
    "ok": "normal",
}
CLASSES = ["normal", "physical_loss_suspected", "billing_artifact", "demand_surge", "demand_plus_loss"]


def build(store, roles: dict) -> dict:
    temporal = roles.get("temporal", {})
    reports = roles.get("reports", {})
    preds = {(p["dma_id"], p["ts"], p["obs_kind"]): p for p in (temporal.get("extra") or {}).get("row_predictions", [])}

    rows = []
    with store.lock:
        truth = list(store.truth.values())
    for t in sorted(truth, key=lambda t: (t["dma_id"], t["ts"])):
        want = TAG_TO_CLASS.get(t["ground_truth_tag"])
        p = preds.get((t["dma_id"], t["ts"], t["obs_kind"]))
        got = p["finding"] if p else None
        # a heat surge on top of a leak is still a correct "loss present" call for a leak tag
        ok = got == want or (want == "physical_loss_suspected" and got == "demand_plus_loss")
        cset = (p or {}).get("conformal_set")
        in_set = None if not p or cset is None else (want in cset or (want == "physical_loss_suspected" and "demand_plus_loss" in cset))
        rows.append({
            "dma_id": t["dma_id"], "ts": t["ts"], "tag": t["ground_truth_tag"], "source": t["source"], "expected": want,
            "predicted": got, "probs": p.get("probs") if p else None, "correct": ok if p else None,
            "conformal_set": cset, "in_set": in_set,
        })
    scored = [r for r in rows if r["correct"] is not None]
    confusion = Counter((r["expected"], r["predicted"]) for r in scored)

    rep = reports.get("extra") or {}
    enriched = rep.get("reports", [])
    model = (temporal.get("extra") or {}).get("model")
    return {
        "organizer_tags": {
            "rows": rows,
            "scored": len(scored),
            "correct": sum(1 for r in scored if r["correct"]),
            "in_set": sum(1 for r in scored if r["in_set"]),  # the tag is inside the 90% conformal prediction set
            "classes": CLASSES,
            "confusion": [{"expected": e, "predicted": p, "count": n} for (e, p), n in sorted(confusion.items())],
            "note": "Tags are the organizers' ground_truth_tag, split off at ingest and read only here. "
                    "Few tagged rows exist (starter data, scenarios A and D, holdout), so treat this as a sanity check, not a benchmark.",
        },
        "model": model,
        "dedup": rep.get("dedup_check"),
        "language": {
            "reports": len(enriched),
            "mismatches": [
                {k: r.get(k) for k in ("report_id", "text", "language_supplied", "language_detected")}
                for r in enriched if r.get("language_mismatch")
            ],
        },
        "geo": {
            "needs_review": rep.get("needs_review", []),
            "by_method": dict(Counter((r.get("geo") or {}).get("method") for r in enriched)),
        },
    }
