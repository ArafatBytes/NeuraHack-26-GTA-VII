"""Role 3: citizen-report NLP for Bangla, English and Banglish reports.

WHY: citizen reports are the earliest sign of a supply problem and the noisiest one. One viral
post reposted ten times is one observation, not ten. This role places each report on a DMA
through the landmark gazetteer, maps its words to shared concepts so a Bangla post and its
English copy look alike, groups reports of one issue at one place, and counts "effective
independent reports" with channel-credibility weights. Copies, translations and reports that
cannot be placed are shown, never silently counted. Reports are suspicion, not measurement, so
confidence stays below the metric roles by design.
"""

from __future__ import annotations

import math
from collections import Counter
from datetime import datetime

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from sklearn.feature_extraction.text import TfidfVectorizer

from ..logs import redact
from . import lexicon as lx
from .base import Ctx, envelope, evidence

NAME = "reports"
TITLE = "Citizen-report NLP"
VERSION = "1.0"
TECHNIQUES = [
    "script share + Banglish lexicon language detection",
    "concept canonicalization (Bangla / Banglish / English)",
    "gazetteer geocoding, longest alias wins, ambiguity to review",
    "char n-gram TF-IDF cosine dedup on canonical text",
    "virality guard: channel-credibility weighted independent reports",
]

WINDOW_H = 6.0  # the operator card's "reports in 6 h" window
DAY_H = 24.0
DEDUP_WINDOW_H = 3.0  # one issue at one place reported again within 3 h is the same incident
SIMILARITY = 0.8  # cosine on canonical strings; the same issue at the same landmark scores 1.0
# A call-centre log or a ward-booth visit is a person who can be called back; an app report is
# signed in; a social post may be a repost of a repost.
CHANNEL_WEIGHT = {"call_center": 1.0, "ward_booth": 1.0, "app": 0.8, "social": 0.4}
REPEAT_DECAY = 0.5  # the k-th independent text from one channel in one cluster counts 0.5^(k-1)
VAGUE_FACTOR = 0.5  # ambiguous / other reports may not be about supply at all
DIVERSITY_BONUS = 0.1  # per extra channel reporting the same cluster
SCORE_SCALE = 2.5  # score = 1 - exp(-effective / 2.5): one call ~0.33, three independent ~0.7
CONFIDENCE_CAP = 0.75  # never above this: reports are suspicion, not measurement
QUIET_CONF_ACTIVE = 0.15  # "no reports" while reports arrive elsewhere in the city in the last 24 h: silence is weak evidence
QUIET_CONF_SILENT = 0.05  # "no reports" while the whole feed is quiet says almost nothing

SUPPLY_ORDER = ("leak", "no_water", "low_pressure", "dirty_water")  # most specific cause first
LABEL = {"no_water": "no water", "low_pressure": "low pressure", "leak": "suspected leak or burst",
         "dirty_water": "dirty water", "ambiguous": "unclear issue", "other": "other water complaint",
         "waterlogging": "waterlogging"}


# ---------- per report ----------

def _language(text: str, toks: list[str]) -> str:
    """Script share decides bn / en / mixed; Latin text carrying Bangla words is Banglish."""
    bn = sum(1 for ch in text if "ঀ" <= ch <= "৿" and not ch.isdigit())
    la = sum(1 for ch in text if ch.isascii() and ch.isalpha())
    if bn + la == 0:
        return "unknown"
    if bn >= 0.9 * (bn + la):
        return "bn"
    if la >= 0.9 * (bn + la):
        return "banglish" if any(v in lx.BANGLISH for t in toks for v in lx.variants(t)) else "en"
    return "mixed"


def _gazetteer(rows: list[dict]) -> list[tuple[tuple[str, ...], dict]]:
    """(alias tokens, landmark row) for every alias and landmark name."""
    out = set()
    for i, g in enumerate(rows):
        for name in [g.get("landmark") or "", *(g.get("aliases") or "").split("|")]:
            if t := tuple(lx.tokens(name)):
                out.add((t, i))
    return [(t, rows[i]) for t, i in sorted(out)]


def _match(toks: list[str], gaz: list[tuple[tuple[str, ...], dict]]) -> dict:
    """Gazetteer lookup in one field. The longest alias wins; aliases of two DMAs, or a word that
    only begins an alias ("Mirpur" of "Mirpur 10" / "Mirpur 12"), go to review instead of a guess."""
    full, part = [], []
    for i in range(len(toks)):
        for alias, g in gaz:
            n = len(alias)
            if i + n <= len(toks) and all(alias[j] in lx.variants(toks[i + j]) for j in range(n)):
                full.append((i, i + n, g))
            elif n > 1 and alias[0] in lx.variants(toks[i]):
                part.append((i, g))
    full = [m for m in full if not any(o[0] <= m[0] and m[1] <= o[1] and o[1] - o[0] > m[1] - m[0] for o in full)]
    spans = {k for s, e, _ in full for k in range(s, e)}
    part = [(i, g) for i, g in part if i not in spans]
    dmas = sorted({g["dma_id"] for *_, g in full})
    if len(dmas) == 1:
        g = max(full, key=lambda m: m[1] - m[0])[2]
        return {"status": "resolved", "candidates": dmas, "landmark": g, "place": g.get("landmark") or "", "spans": spans}
    if dmas:
        place = " / ".join(sorted({" ".join(toks[s:e]) for s, e, _ in full}))
        return {"status": "needs_review", "candidates": dmas, "landmark": None, "place": place, "spans": spans}
    cands = sorted({g["dma_id"] for _, g in part})
    place = " / ".join(sorted({toks[i] for i, _ in part}))
    return {"status": "needs_review" if cands else "unresolved", "candidates": cands, "landmark": None,
            "place": place, "spans": {i for i, _ in part}}


def _geo(r: dict, dma_ids: set[str], lm: dict, tx: dict) -> dict:
    """A valid hint wins; then the landmark field, then the text. A landmark in another DMA than the
    hint is not this report's place. Lat/lon are kept as context only."""
    hint = r.get("dma_id_hint") if r.get("dma_id_hint") in dma_ids else None
    found = next((m for m in (lm, tx) if m["status"] == "resolved" and hint in (None, m["candidates"][0])), None)
    if hint:
        dma, method = hint, "hint"
    elif found:
        dma, method = found["candidates"][0], "landmark" if found is lm else "text"
    else:
        dma, method = None, None
    cands = [dma] if dma else sorted(set(lm["candidates"]) | set(tx["candidates"]))
    if found:
        place = found["place"]
    elif dma:  # a landmark field that resolved here names another DMA's landmark
        place = dma if lm["status"] == "resolved" else r.get("landmark") or dma
    else:
        place = lm["place"] or tx["place"] or r.get("landmark") or ""
    return {"dma_id": dma, "method": method, "status": "resolved" if dma else "needs_review" if cands else "unresolved",
            "candidates": cands, "landmark_id": found and found["landmark"].get("landmark_id"), "place": place,
            "lat": r.get("lat"), "lon": r.get("lon")}


def _signals(c: set[str]) -> list[str]:
    """Issue signals from concepts, e.g. WATER + NONE -> no_water, PRESSURE + LOW -> low_pressure."""
    s = []
    if "DRY" in c or "NOT_COMING" in c or {"NOT", "COMING"} <= c or ("NONE" in c and c & {"WATER", "SUPPLY", "OUTLET"}):
        s.append("no_water")
    if "TRICKLE" in c or ("LOW" in c and c & {"PRESSURE", "WATER", "SUPPLY", "OUTLET"}) or {"NONE", "PRESSURE"} <= c:
        s.append("low_pressure")
    if c & {"LEAK", "BURST"}:
        s.append("leak")
    if "DIRTY" in c:
        s.append("dirty_water")
    if "WATERLOGGING" in c:
        s.append("waterlogging")
    return s


def _category(sig: list[str]) -> str:
    """Waterlogging is drainage, not supply: alone it is "other", with a supply issue "ambiguous"."""
    supply = [s for s in SUPPLY_ORDER if s in sig]
    if "waterlogging" in sig:
        return "ambiguous" if supply else "other"
    return supply[0] if supply else "other"


def _hours(ts: str | None) -> float | None:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() / 3600 if ts else None


def _enrich(ctx: Ctx, r: dict, dma_ids: set[str], gaz: list) -> dict:
    text = r.get("text") or ""
    toks = lx.tokens(text)
    lm, tx = _match(lx.tokens(r.get("landmark")), gaz), _match(toks, gaz)
    geo = _geo(r, dma_ids, lm, tx)
    concepts, unknown = [], []
    for i, t in enumerate(toks):
        if i not in tx["spans"]:
            c = lx.concept(t)
            if c is None:
                unknown.append(t)
            elif c and c not in concepts:
                concepts.append(c)
    sig = _signals(set(concepts))
    head = sorted(sig) or sorted(c.lower() for c in concepts)
    supplied, detected = r.get("language"), _language(text, toks)
    return {
        "report_id": r["report_id"], "ts": r.get("ts"), "channel": r.get("channel"), "text": redact(text),
        "language_supplied": supplied, "language_detected": detected,
        # the schema has no "banglish" label, so "mixed" is an acceptable label for Banglish
        "language_mismatch": detected != "unknown" and supplied != detected and not (supplied == "mixed" and detected == "banglish"),
        "concepts": concepts, "canonical": f"{' '.join(head)} @ {lx.normalize(geo['place'])}",
        "category": _category(sig), "geo": geo, "cluster_id": None,
        "duplicate_of_explicit": r.get("duplicate_of") or None, "duplicate_of_inferred": None,
        "weight": 0.0, "unknown_tokens": unknown,
        "_sig": sig, "_t": _hours(r.get("ts")), "_age": ctx.hours_since(r.get("ts")), "_text": lx.normalize(text),
    }


# ---------- across reports ----------

def _infer_duplicates(reps: list[dict]) -> dict[str, str]:
    """report_id -> best earlier report of the same category in the same DMA within 3 h whose
    canonical string (issue + place) has char n-gram cosine >= 0.8. Ignores explicit links, so it
    can be scored against them."""
    if len(reps) < 2:
        return {}
    # ponytail: dense n x n similarity, fine to a few thousand reports; block by DMA beyond that
    x = TfidfVectorizer(analyzer="char_wb", ngram_range=(2, 4)).fit_transform([r["canonical"] for r in reps])
    sim = (x @ x.T).toarray()
    out = {}
    for i, r in enumerate(reps):
        best = None
        for j in range(i):
            p = reps[j]
            if (r["geo"]["dma_id"] and p["geo"]["dma_id"] == r["geo"]["dma_id"] and p["category"] == r["category"]
                    and r["_t"] is not None and p["_t"] is not None and 0 <= r["_t"] - p["_t"] <= DEDUP_WINDOW_H
                    and sim[i, j] >= SIMILARITY and (best is None or sim[i, j] > sim[i, best] + 1e-9)):
                best = j
        if best is not None:
            out[r["report_id"]] = reps[best]["report_id"]
    return out


def _groups(ids: list[str], links) -> dict[str, str]:
    """report_id -> earliest report of its connected group (ids are in time order)."""
    idx = {r: k for k, r in enumerate(ids)}
    pairs = [(idx[a], idx[b]) for a, b in links if a in idx and b in idx]
    g = coo_matrix((np.ones(len(pairs)), ([a for a, _ in pairs], [b for _, b in pairs])), shape=(len(ids), len(ids)))
    _, label = connected_components(g, directed=False)
    first: dict[int, str] = {}
    for k, lab in enumerate(label):
        first.setdefault(lab, ids[k])
    return {r: first[label[k]] for k, r in enumerate(ids)}


def _effective(reps: list[dict]) -> tuple[float, dict[str, float], dict[str, float]]:
    """Virality guard over a set of reports (time order). Per cluster: source-marked duplicates
    count 0 and copies of a text already seen count 0; other reports count their channel weight,
    decaying for repeats from one channel and halved when vague; extra channels add a small bonus.
    Returns (total, weight per report, effective per cluster)."""
    ids = {r["report_id"] for r in reps}
    weight: dict[str, float] = {}
    per_cluster: dict[str, float] = {}
    for cid in dict.fromkeys(r["cluster_id"] for r in reps):
        seen, per_channel, total = set(), Counter(), 0.0
        for r in (m for m in reps if m["cluster_id"] == cid):
            w = 0.0
            if r["duplicate_of_explicit"] not in ids and r["_text"] not in seen:
                ch = r["channel"]
                w = CHANNEL_WEIGHT.get(ch, min(CHANNEL_WEIGHT.values())) * REPEAT_DECAY ** per_channel[ch]
                w *= VAGUE_FACTOR if r["category"] in ("ambiguous", "other") else 1.0
                per_channel[ch] += 1
            seen.add(r["_text"])
            weight[r["report_id"]] = round(w, 3)
            total += w
        per_cluster[cid] = round(total + DIVERSITY_BONUS * max(0, len(per_channel) - 1), 3)
    return round(sum(per_cluster.values()), 3), weight, per_cluster


def _clusters(reps: list[dict], per_cluster: dict[str, float]) -> list[dict]:
    """Cluster summaries for a set of reports, strongest first. Category is the members' most common."""
    out = []
    for cid, eff in per_cluster.items():
        members = [r for r in reps if r["cluster_id"] == cid]
        out.append({"cluster_id": cid, "category": Counter(r["category"] for r in members).most_common(1)[0][0],
                    "dma_id": members[0]["geo"]["dma_id"], "place": members[0]["geo"]["place"],
                    "report_ids": [r["report_id"] for r in members], "channels": dict(Counter(r["channel"] for r in members)),
                    "effective": eff, "first_ts": members[0]["ts"], "last_ts": members[-1]["ts"]})
    return sorted(out, key=lambda c: (-c["effective"], -len(c["report_ids"])))


def _dedup_check(reps: list[dict], inferred: dict[str, str]) -> dict:
    """How many source-marked duplicate_of links the similarity method alone would have found."""
    ids = [r["report_id"] for r in reps]
    known = set(ids)
    explicit = [(r["report_id"], r["duplicate_of_explicit"]) for r in reps if r["duplicate_of_explicit"] in known]
    by_inf, by_exp = _groups(ids, inferred.items()), _groups(ids, explicit)
    found = [(a, b) for a, b in explicit if by_inf[a] == by_inf[b]]
    confirmed = sum(1 for a, b in inferred.items() if by_exp[a] == by_exp[b])
    return {
        "explicit_links": len(explicit), "recovered_by_inference": len(found),
        "inferred_links": len(inferred), "inferred_confirmed_by_explicit": confirmed,
        "precision": round(confirmed / len(inferred), 3) if inferred else None,
        "recall": round(len(found) / len(explicit), 3) if explicit else None,
        "missed": [[a, b] for a, b in explicit if (a, b) not in found],
        "note": "The pack marks some duplicates and not others, so precision against its marks is a lower bound.",
    }


# ---------- per DMA ----------

def _review_caveats(review: list[dict]) -> list[str]:
    groups = Counter((r["geo"]["place"], tuple(r["geo"]["candidates"])) for r in review)
    return [f"{n} report{'s' if n > 1 else ''} could not be placed ('{place}' matches {' and '.join(c)}) — needs review"
            for (place, c), n in groups.items()]


def _envelope(dma_id: str, mine: list[dict], review: list[dict], feed_active: bool) -> dict:
    win = [r for r in mine if r["_age"] is not None and r["_age"] <= WINDOW_H]
    day = [r for r in mine if r["_age"] is not None and r["_age"] <= DAY_H]
    rv = [r for r in review if dma_id in r["geo"]["candidates"] and r["_age"] is not None and r["_age"] <= WINDOW_H]
    eff, weight, per_cluster = _effective(win)
    eff24, _, _ = _effective(day)
    clusters = _clusters(win, per_cluster)
    last = mine[-1] if mine else None
    details = {
        "window_h": WINDOW_H, "raw": len(win), "unique_texts": len({r["_text"] for r in win}),
        "clusters": clusters, "effective": eff,
        "channel_mix": dict(Counter(r["channel"] for r in win)),
        "languages": dict(Counter(r["language_detected"] for r in win)),
        "language_mismatch": [r["report_id"] for r in win if r["language_mismatch"]],
        "duplicates": {"explicit": {r["report_id"]: r["duplicate_of_explicit"] for r in win if r["duplicate_of_explicit"]},
                       "inferred": {r["report_id"]: r["duplicate_of_inferred"] for r in win if r["duplicate_of_inferred"]}},
        "review": [r["report_id"] for r in rv],
        "last_24h": {"raw": len(day), "unique_texts": len({r["_text"] for r in day}), "effective": eff24},
        "last_report": last and {"report_id": last["report_id"], "ts": last["ts"], "age_h": round(last["_age"], 1) if last["_age"] is not None else None,
                                 "category": last["category"], "place": last["geo"]["place"]},
    }
    caveats = _review_caveats(rv)
    ev = [evidence("Citizen reports, last 24 h", len(day), unit="reports", kind="context",
                   source=f"citizen_reports {', '.join(r['report_id'] for r in day)}" if day else None)]

    if not win:
        tail = ""
        if last:
            age = f" {last['_age']:.0f} h ago" if last["_age"] is not None else ""
            tail = f"; the last one, {last['report_id']}{age}, was {LABEL[last['category']]} at {last['geo']['place']}"
            ev.append(evidence("Last citizen report", f"{LABEL[last['category']]} at {last['geo']['place']}", kind="context",
                               source=f"citizen_reports {last['report_id']} {last['ts']}"))
        return envelope(dma_id, score=0.0, confidence=QUIET_CONF_ACTIVE if feed_active else QUIET_CONF_SILENT,
                        finding="no_reports", summary=f"No citizen reports in the last {WINDOW_H:.0f} h{tail}.",
                        evidence=ev, caveats=caveats, details=details)

    raw, channels = len(win), Counter(r["channel"] for r in win)
    independent = sum(1 for r in win if weight[r["report_id"]] > 0)
    credibility = sum(CHANNEL_WEIGHT.get(r["channel"], min(CHANNEL_WEIGHT.values())) for r in win) / raw
    confidence = CONFIDENCE_CAP * credibility * (0.5 + 0.5 * len(channels) / len(CHANNEL_WEIGHT)) * (0.5 + 0.5 * independent / raw)
    top = clusters[0]
    ids = ", ".join(r["report_id"] for r in win)
    ev = [
        evidence(f"Citizen reports, last {WINDOW_H:.0f} h", raw, unit="reports", source=f"citizen_reports {ids}"),
        evidence("Effective independent reports", eff, unit="report-equivalents", baseline=raw,
                 source=f"citizen_reports {', '.join(r['report_id'] for r in win if weight[r['report_id']] > 0)}"),
        evidence("Strongest cluster", f"{LABEL[top['category']]} at {top['place']} ({len(top['report_ids'])} reports, {top['effective']} effective)",
                 source=f"citizen_reports {', '.join(top['report_ids'])}"),
        evidence("Channels", " · ".join(f"{c} {n}" for c, n in channels.most_common()), kind="context"),
        *ev,
    ]
    if raw > 1:
        repeat = max(Counter(r["_text"] for r in win).values())
        n_social = channels.get("social", 0)
        parts = ([f"{n_social} of {raw} reports are social posts"] if n_social else []) + ([f"{repeat} repeat one text"] if repeat > 1 else [])
        if parts:
            caveats.insert(0, "; ".join(parts))
        if n_social * 2 >= raw:
            ev.append(evidence("Social posts", n_social, unit=f"of {raw} reports", kind="against",
                               source=f"citizen_reports {', '.join(r['report_id'] for r in win if r['channel'] == 'social')}"))
        if raw - independent:
            ev.append(evidence("Copies and source-marked duplicates", raw - independent, unit=f"of {raw} reports", kind="against",
                               source=f"citizen_reports {', '.join(r['report_id'] for r in win if weight[r['report_id']] == 0)}"))
    marked = sum(1 for r in win if r["duplicate_of_explicit"])
    if marked:
        caveats.append(f"{marked} marked by the source as duplicate{'s' if marked > 1 else ''} of earlier reports; counted 0")
    for r in (r for r in win if r["category"] == "ambiguous"):
        caveats.append(f"{r['report_id']} is ambiguous ({' or '.join(LABEL[s] for s in r['_sig'])}) — counted at half weight")
    mism = [r for r in win if r["language_mismatch"]]
    if mism:
        caveats.append("Language label disagrees with the text for " + ", ".join(
            f"{r['report_id']} (labelled {r['language_supplied']}, reads as {r['language_detected']})" for r in mism))
    caveats.append("Citizen reports are suspicion, not measurement — needs verification against flow and pressure data.")

    finding = "report_cluster" if raw > 1 else "single_report"
    if raw > 1:
        places = " / ".join(dict.fromkeys(c["place"] for c in clusters))
        issues = " / ".join(LABEL[c] for c, _ in Counter(r["category"] for r in win).most_common())
        summary = (f"{raw} citizen reports in the last {WINDOW_H:.0f} h at {places} ({issues}); "
                   f"about {eff:.1f} effective independent reports after copies and duplicates — unusual pattern, needs verification.")
    else:
        summary = f"1 citizen report in the last {WINDOW_H:.0f} h: {LABEL[top['category']]} at {top['place']} via {win[0]['channel']} — needs verification."
    return envelope(dma_id, score=1 - math.exp(-eff / SCORE_SCALE), confidence=confidence, finding=finding,
                    summary=summary, evidence=ev, caveats=caveats, details=details)


def run(ctx: Ctx) -> dict:
    dma_ids = {d["dma_id"] for d in ctx.dmas}
    gaz = _gazetteer(ctx.gazetteer)
    reps = [_enrich(ctx, r, dma_ids, gaz) for r in ctx.reports]
    ids = [r["report_id"] for r in reps]
    inferred = _infer_duplicates(reps)
    explicit = [(r["report_id"], r["duplicate_of_explicit"]) for r in reps if r["duplicate_of_explicit"]]
    roots = _groups(ids, [*explicit, *inferred.items()])
    for r in reps:
        r["duplicate_of_inferred"] = inferred.get(r["report_id"])
        r["cluster_id"] = f"CL-{roots[r['report_id']]}"
    placed = [r for r in reps if r["geo"]["dma_id"]]
    _, weight, per_cluster = _effective(placed)  # reports held for review count for no DMA, so weigh 0
    for r in reps:
        r["weight"] = weight.get(r["report_id"], 0.0)
        r["cluster_id"] = r["cluster_id"] if r["cluster_id"] in per_cluster else None

    review = [r for r in reps if r["geo"]["status"] != "resolved"]
    feed_active = any(r["_age"] is not None and r["_age"] <= DAY_H for r in reps)
    dmas = {d: _envelope(d, [r for r in reps if r["geo"]["dma_id"] == d], review, feed_active) for d in sorted(dma_ids)}

    return {"dmas": dmas, "extra": {
        "reports": [{k: v for k, v in r.items() if not k.startswith("_")} for r in reps],
        "clusters": _clusters(placed, per_cluster),
        "needs_review": [{"report_id": r["report_id"], "ts": r["ts"], "text": r["text"], "status": r["geo"]["status"],
                          "place": r["geo"]["place"], "candidates": r["geo"]["candidates"]} for r in review],
        "dedup_check": _dedup_check(reps, inferred),
        "weights": {"channel": CHANNEL_WEIGHT, "repeat_decay": REPEAT_DECAY, "vague_factor": VAGUE_FACTOR,
                    "diversity_bonus": DIVERSITY_BONUS, "window_h": WINDOW_H, "dedup_window_h": DEDUP_WINDOW_H,
                    "similarity_threshold": SIMILARITY, "score": f"1 - exp(-effective / {SCORE_SCALE})",
                    "confidence": f"{CONFIDENCE_CAP} x mean channel weight x (0.5 + 0.5 x channels / {len(CHANNEL_WEIGHT)}) x (0.5 + 0.5 x independent share)"},
    }}
