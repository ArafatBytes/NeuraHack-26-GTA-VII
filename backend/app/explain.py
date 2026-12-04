"""Grounded AI briefs (English + Bangla) for one DMA.

WHY: the LLM may only phrase what the evidence payload already says. Every number it writes is checked against
the payload, forbidden wording is rejected, and any failure falls back to a deterministic template built from the
evidence card, so the operator always gets a brief and never an invented fact (problem statement section 15).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import threading
import time
from collections import OrderedDict
from typing import Any

import httpx

from .logs import log_event

URL = "https://openrouter.ai/api/v1/chat/completions"
DEFAULT_MODELS = ["google/gemma-4-31b-it:free", "google/gemma-4-26b-a4b-it:free", "openrouter/free"]
TIMEOUT_S = float(os.environ.get("PROBAHO_LLM_TIMEOUT_S") or 12)  # hard wall-clock cap per attempt; raise it to prime the cache with a slow free model
BUDGET_S = 2 * TIMEOUT_S + 1  # whole-call ceiling across keys and models
MAX_ATTEMPTS = 6
CACHE_MAX = 256
TEMPLATE_TTL_S = 300.0  # a template after an LLM failure is reused this long: repeat clicks cost no quota, a later click retries

BN_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
TO_BN = str.maketrans("0123456789", "০১২৩৪৫৬৭৮৯")
NUM_RE = re.compile(r"\d+(?:,\d{3})*(?:\.\d+)?")
ID_RE = re.compile(r"\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b")
BANNED_RE = re.compile(r"theft|steal|stolen|illegal|fraud|proof|proven|(?<!un)confirmed\s+(?:leak|loss)|leak\s+(?:is\s+|was\s+)?confirmed|চুরি|অবৈধ|প্রমাণিত", re.I)
BN_CHAR_RE = re.compile(r"[ঀ-৿]")


class Retry(Exception):
    """This key/network failed (401/402/429/5xx/timeout): try the next key."""


class Skip(Exception):
    """This model refused the request (other 4xx): try the next model."""


_cache: "OrderedDict[str, dict]" = OrderedDict()
_lock = threading.Lock()
_state: dict[str, Any] = {"cursor": 0, "last_error": None}


# ---------- configuration ----------

def models() -> list[str]:
    first = os.environ.get("OPENROUTER_MODEL", "").strip() or DEFAULT_MODELS[0]
    return list(dict.fromkeys([first, *DEFAULT_MODELS[1:]]))


def keys() -> list[str]:
    """Every env var whose NAME contains 'openrouter' and whose value looks like an OpenRouter key."""
    found = [v.strip() for k, v in os.environ.items() if "openrouter" in k.lower() and v.strip().startswith("sk-or-")]
    return list(dict.fromkeys(found))


def llm_enabled() -> bool:
    return os.environ.get("PROBAHO_LLM", "on").strip().lower() not in ("off", "0", "false", "no")


def status() -> dict:
    with _lock:
        return {"llm_enabled": llm_enabled() and bool(keys()), "keys_available": len(keys()), "models": models(), "cache_size": len(_cache), "last_error": _state["last_error"]}


# ---------- evidence payload ----------

def _fallback_item(dma_id: str, results: dict) -> dict:
    """No fused queue available: describe the DMA from the raw role envelopes only."""
    roles = {n: {k: e.get(k) for k in ("score", "confidence", "status", "finding", "summary")} for n, r in results.items() if (e := (r.get("dmas") or {}).get(dma_id))}
    lines = [r["summary"] for r in roles.values() if r.get("summary")]
    cav = [c for r in results.values() if (e := (r.get("dmas") or {}).get(dma_id)) for c in e.get("caveats", [])]
    return {"dma_id": dma_id, "roles": roles, "confidence_band": None, "factors": [], "hypotheses": [], "rules_fired": [], "disagreements": [], "human_decisions": [],
            "caveats": cav, "review_required": True, "review_reasons": ["fused ranking unavailable; role readings only"],
            "evidence_card": {"header": f"CASE: {dma_id}", "pattern": roles.get("temporal", {}).get("finding") or "role readings only", "evidence": "; ".join(lines),
                              "impact": roles.get("impact", {}).get("summary") or "not available", "next_step": "Verify remotely first", "caveat": "; ".join(cav) or "fused ranking unavailable"}}


def item_for(dma_id: str) -> tuple[dict, dict] | None:
    """(queue item, clock) for a DMA: main's queue if it exists, else fusion directly, else role envelopes. None if unknown."""
    from . import main as m  # lazy: main imports routers, not the other way round

    if dma_id not in m.store.dma_ids():
        return None
    q = None
    for name in ("queue", "get_queue"):
        fn = getattr(m, name, None)
        if callable(fn):
            try:
                cand = fn()
            except Exception:  # noqa: BLE001 — fall through to the next source
                continue
            if isinstance(cand, dict) and "items" in cand:
                q = cand
                break
    intel = m.intelligence()
    if q is None:
        try:
            from . import fusion, roles as roles_mod

            q = fusion.build_queue(roles_mod.build_ctx(m.store), intel["roles"])
        except Exception as e:  # noqa: BLE001
            log_event("explain.queue_unavailable", level="warning", error=f"{type(e).__name__}: {str(e)[:200]}")
    item = next((i for i in (q or {}).get("items", []) if i.get("dma_id") == dma_id), None)
    return (item or _fallback_item(dma_id, intel["roles"])), intel["clock"]


def build_payload(item: dict, clock: dict) -> dict:
    """Only what the brief may cite. Compact on purpose: small models drift on long context."""
    return {
        "dma_id": item["dma_id"],
        "name": item.get("name"),
        "rank": item.get("rank"),
        "clock": clock.get("local") or clock.get("now"),
        "evidence_card": item.get("evidence_card"),
        "confidence": item.get("confidence"),
        "confidence_band": item.get("confidence_band"),
        "review_required": item.get("review_required"),
        "review_reasons": item.get("review_reasons", []),
        "factors": [{k: f.get(k) for k in ("label", "value", "why")} for f in item.get("factors", [])],
        "hypotheses": [{"label": h.get("label"), "weight": h.get("weight")} for h in item.get("hypotheses", [])[:3]],
        "rules_fired": [{k: r.get(k) for k in ("id", "name", "detail")} for r in item.get("rules_fired", [])],
        "disagreements": item.get("disagreements", []),
        "caveats": item.get("caveats", []),
        "human_decisions": item.get("human_decisions", []),
        "roles": {n: {k: r.get(k) for k in ("finding", "summary", "confidence")} for n, r in (item.get("roles") or {}).items()},
    }


def payload_hash(payload: dict) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode()).hexdigest()


# ---------- grounding validator + wording linter ----------

def _numbers(text: str) -> list[str]:
    """Number tokens of a text with Bangla digits folded to Latin, thousands separators removed, IDs excluded."""
    t = ID_RE.sub(" ", text.translate(BN_DIGITS))
    return [m.replace(",", "") for m in NUM_RE.findall(t)]


def _half_up(x: float, k: int) -> float:
    f = 10**k
    return math.floor(x * f + 0.5) / f


def payload_numbers(payload: dict) -> set[float]:
    text = json.dumps(payload, ensure_ascii=False, default=str)
    nums = {float(n) for n in _numbers(text)}
    # fractions in 0-1 are shown as percentages in the UI and in the brief
    nums |= {p * 100 for p in nums if 0 < p <= 1}
    return nums


def check_grounding(text: str, payload: dict) -> tuple[list[str], list[str]]:
    """(numbers accepted, numbers rejected). A number is grounded if rounding some payload number to its shown precision gives it."""
    allowed = payload_numbers(payload)
    ptext = json.dumps(payload, ensure_ascii=False, default=str)
    ok: list[str] = []
    bad: list[str] = []
    for tok in _numbers(text):
        k = len(tok.split(".")[1]) if "." in tok else 0
        n = float(tok)
        good = any(abs(_half_up(p, k) - n) < 1e-9 or abs(round(p, k) - n) < 1e-9 for p in allowed)
        (ok if good else bad).append(tok)
    ids = set(ID_RE.findall(ptext))  # whole IDs only: "DMA-GUL-01" must not pass as a prefix of DMA-GUL-014
    for i in ID_RE.findall(text.translate(BN_DIGITS)):
        (ok if i in ids else bad).append(i)
    return list(dict.fromkeys(ok)), list(dict.fromkeys(bad))


def wording_violations(text: str) -> list[str]:
    return sorted({m.group(0).lower() for m in BANNED_RE.finditer(text)})


# ---------- deterministic template ----------

BN_PATTERN = {
    "physical_loss": "সম্ভাব্য ভৌত পানি-ক্ষতি (লিক সন্দেহ, যাচাই প্রয়োজন)",
    "data_artifact": "মিটার বা বিলিং তথ্যের অস্বাভাবিকতা",
    "demand_surge": "চাহিদা বৃদ্ধি",
    "demand_plus_loss": "চাহিদা বৃদ্ধি এবং সম্ভাব্য ক্ষতি একসাথে",
    "report_driven_unverified": "শুধু অভিযোগ-ভিত্তিক, এখনও যাচাই হয়নি",
    "normal": "অস্বাভাবিক কিছু দেখা যায়নি",
}
BN_STEP = {
    "remote_verify": "প্রথমে দূর থেকে যাচাই: অভিযোগকারীদের সাথে কথা বলা এবং মিটার ও SCADA ইতিহাস দেখা",
    "acoustic_survey": "খনন করার আগে অ্যাকোস্টিক দল দিয়ে যাচাই",
    "pressure_survey": "পানির চাপের প্রোফাইল যাচাই",
    "meter_billing_review": "NRW বিশ্লেষক দিয়ে মিটার ও বিলিং তথ্য পর্যালোচনা",
    "dma_boundary_review": "ভালভ ও DMA সীমানা পর্যালোচনা",
    "monitor": "এখনই কোনো পদক্ষেপ নয়, পরবর্তী চক্রে আবার দেখা",
    "escalate": "জোন প্রকৌশলীকে জানানো",
}
BN_BAND = {"high": "উচ্চ", "medium": "মাঝারি", "low": "নিম্ন"}
BN_FACTOR = {"risk": "ক্ষতির ঝুঁকি", "impact": "প্রভাব", "urgency": "জরুরিতা", "corroboration": "সমর্থন"}


def _bn(n: Any) -> str:
    return str(n).translate(TO_BN)


def template_brief(item: dict) -> dict:
    """English from the evidence card; Bangla from the same structured fields with a fixed vocabulary (Bangla digits)."""
    c = item.get("evidence_card") or {}
    rank = item.get("rank")
    normal = item.get("pattern") == "normal"
    # the card's caveat line only covers feed freshness; the item's caveats include it plus report and data-quality notes
    caveat = "; ".join(item.get("caveats") or []) or c.get("caveat", "n/a")
    en = (
        f"{c.get('header', item['dma_id'])}: {c.get('pattern', 'unusual pattern')}{'' if normal else ' (needs verification)'}. "
        f"Evidence: {c.get('evidence', 'n/a')}. Impact: {c.get('impact', 'n/a')}. "
        f"Safe next step: {c.get('next_step', 'verify remotely first')}. Caveat: {caveat}. "
        "A person decides; nothing is dispatched automatically."
    )
    hyp = (item.get("hypotheses") or [{}])[0]
    pat = BN_PATTERN.get(item.get("pattern") or "", item.get("pattern_label") or "অস্বাভাবিক প্রবণতা")
    facts = [f"{BN_FACTOR[f['key']]} {_bn(round(f['value'] * 100))}%" for f in item.get("factors", []) if f.get("key") in BN_FACTOR and f.get("value") is not None]
    head = f"{item.get('name') or item['dma_id']} ({item['dma_id']}) এলাকা অগ্রাধিকার তালিকায় #{_bn(rank)} নম্বরে।" if rank else f"{item['dma_id']} এলাকার জন্য পর্যালোচনা।"
    lines = [head, f"প্রবণতা: {pat}" + (f" (সম্ভাবনা {_bn(round(hyp['weight'] * 100))}%)" if hyp.get("weight") is not None else "") + "।"]
    if facts:
        lines.append("মূল্যায়নের উপাদান: " + ", ".join(facts) + "।")
    band = BN_BAND.get(item.get("confidence_band") or "")
    if band and item.get("confidence") is not None:
        lines.append(f"এই মূল্যায়নে আস্থা {band} ({_bn(round(item['confidence'] * 100))}%)।")
    step = BN_STEP.get((item.get("next_step") or {}).get("key") or "", "প্রথমে দূর থেকে যাচাই")
    limited = item.get("review_required") or item.get("caveats") or item.get("review_reasons")
    lines.append(f"নিরাপদ পরবর্তী পদক্ষেপ: {step}।")
    loss = item.get("pattern") in ("physical_loss", "demand_plus_loss")
    note = "কিছু তথ্য সীমিত বা অসম্পূর্ণ, মানুষের পর্যালোচনা প্রয়োজন।" if limited else "" if normal else ("এটি সম্ভাব্য ক্ষতি, " if loss else "") + "মাঠ পর্যায়ে যাচাই না হওয়া পর্যন্ত নিশ্চিত নয়।"
    lines.append("সতর্কতা: " + (note + " " if note else "") + "সিদ্ধান্ত মানুষের; কিছুই স্বয়ংক্রিয়ভাবে পাঠানো হয় না।")
    return {"en": en, "bn": " ".join(lines)}


# ---------- LLM ----------

PROMPT = """You write short decision-support briefs for a water utility operator in Dhaka. Use ONLY the facts and numbers in the EVIDENCE JSON below. Do not compute, estimate or add any number, name or fact that is not in it. Use cautious words: "suspected loss", "needs verification", "unusual pattern". Never say theft, illegal, fraud, proof, or confirmed leak. The platform recommends, a human decides, nothing is dispatched automatically.

Write:
(a) "en": 2-3 sentence English operator brief: what is unusual, the strongest evidence with its numbers, the safe next step, and the caveat.
(b) "bn": a Bangla alert (Bengali script) in this style, with the same facts and numbers: "<area> এলাকায় গত <h> ঘণ্টায় <n>টি অভিযোগ এসেছে। <DMA-ID> এলাকায় রাতের প্রবাহ স্বাভাবিকের চেয়ে <x>% বেশি। <caveat>। তাই এই মূল্যায়নে আস্থা <মাঝারি/উচ্চ/নিম্ন>। নিরাপদ পরবর্তী পদক্ষেপ: <step>।" End with the safe next step and the caveat. Only mention facts that exist in the evidence.

Output strict JSON only, no markdown: {"en": "...", "bn": "..."}

EVIDENCE:
"""


def _chat(model: str, key: str, prompt: str, deadline: float) -> str:
    """One OpenRouter call, stopped at `deadline` (time.monotonic). Raises Retry (rotate key) or Skip (next model); never logs the key.

    WHY streamed: OpenRouter trickles keep-alive bytes while a free model works, so an httpx read timeout alone never fires
    (a live call ran 47 s); reading chunk by chunk lets us enforce a real wall-clock cap.
    """
    body = {"model": model, "messages": [{"role": "user", "content": prompt}], "temperature": 0.2, "max_tokens": 2500}
    buf = bytearray()
    try:
        with httpx.stream("POST", URL, headers={"Authorization": f"Bearer {key}", "X-Title": "Probaho"}, json=body,
                          timeout=max(0.5, deadline - time.monotonic())) as r:
            if r.status_code in (401, 402, 429) or r.status_code >= 500:
                raise Retry(f"HTTP {r.status_code}")
            if r.status_code != 200:
                raise Skip(f"HTTP {r.status_code}")
            for chunk in r.iter_bytes():
                buf += chunk
                if time.monotonic() > deadline:
                    raise Retry(f"timeout after {TIMEOUT_S:g} s")
    except httpx.HTTPError as e:
        raise Retry(type(e).__name__) from None
    try:
        return json.loads(bytes(buf))["choices"][0]["message"]["content"] or ""
    except (ValueError, KeyError, IndexError, TypeError):
        raise Skip("malformed response") from None


def _parse(raw: str) -> dict | None:
    s = raw.strip()
    a, b = s.find("{"), s.rfind("}")
    try:
        d = json.loads(s[a : b + 1]) if a >= 0 < b else None
    except ValueError:
        return None
    ok = isinstance(d, dict) and all(isinstance(d.get(k), str) and d[k].strip() for k in ("en", "bn"))
    return {"en": d["en"].strip(), "bn": d["bn"].strip()} if ok else None


def _call_llm(payload: dict) -> tuple[dict | None, str | None, str]:
    """(parsed brief, model, reason-if-failed). Rotates keys on Retry, models on Skip, within a time and attempt budget."""
    ks = keys()
    if not ks:
        return None, None, "no OpenRouter key configured"
    prompt = PROMPT + json.dumps(payload, ensure_ascii=False, default=str)
    t0, attempts, trail = time.monotonic(), 0, []
    for model in models():
        start = _state["cursor"] % len(ks)
        for key in ks[start:] + ks[:start]:
            if attempts >= MAX_ATTEMPTS or time.monotonic() - t0 > BUDGET_S:
                return None, None, "; ".join(trail)
            attempts += 1
            try:
                raw = _chat(model, key, prompt, min(time.monotonic() + TIMEOUT_S, t0 + BUDGET_S))
            except Retry as e:
                trail.append(f"{model.split('/')[-1]}: {e}")
                _state["cursor"] += 1
                continue
            except Skip as e:
                trail.append(f"{model.split('/')[-1]}: {e}")
                break
            d = _parse(raw)
            if d:
                return d, model, ""
            trail.append(f"{model.split('/')[-1]}: invalid JSON ({len(raw)} chars)")
            break  # a model that cannot follow the format is not retried with another key
    return None, None, "; ".join(trail)


def _validate(d: dict, payload: dict) -> tuple[list[str], list[str], str | None]:
    """(checked numbers, rejected numbers, failure reason or None)."""
    ok, bad = check_grounding(d["en"] + "\n" + d["bn"], payload)
    words = wording_violations(d["en"] + " " + d["bn"])
    if not BN_CHAR_RE.search(d["bn"]):
        return ok, bad, "AI draft rejected: Bangla text is not in Bangla script"
    if bad:
        return ok, bad, "AI draft rejected: numbers not found in the evidence: " + ", ".join(bad)
    if words:
        return ok, bad, "AI draft rejected: forbidden wording: " + ", ".join(words)
    return ok, bad, None


# ---------- entry point ----------

def _remember(h: str, res: dict) -> None:
    with _lock:
        _cache[h] = res
        while len(_cache) > CACHE_MAX:
            _cache.popitem(last=False)


def explain(dma_id: str, refresh: bool = False) -> dict | None:
    found = item_for(dma_id)
    if found is None:
        return None
    item, clock = found
    payload = build_payload(item, clock)
    h = payload_hash(payload)
    t0 = time.perf_counter()
    base = {"dma_id": dma_id, "payload_hash": h}
    with _lock:
        hit = _cache.get(h)
        fresh = hit and (hit.get("source") == "llm" or time.monotonic() - hit.get("_at", 0) < TEMPLATE_TTL_S)
        if fresh and not refresh and llm_enabled():
            _cache.move_to_end(h)
            return {**{k: v for k, v in hit.items() if k != "_at"}, "cached": True, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}

    brief, model, reason, checked, rejected = None, None, "", [], []
    if not llm_enabled():
        reason = "switched off for this run (PROBAHO_LLM=off)"
    else:
        brief, model, reason = _call_llm(payload)
        if brief:
            checked, rejected, fail = _validate(brief, payload)
            if fail:
                reason, brief = fail, None
    if brief:
        res = {**base, **brief, "source": "llm", "model": model, "reason": None, "numbers_checked": checked, "rejected_numbers": rejected}
    else:
        tpl = template_brief(item)
        checked, rejected = check_grounding(tpl["en"] + "\n" + tpl["bn"], payload)[0], rejected
        res = {**base, **tpl, "source": "template", "model": None, "reason": reason, "numbers_checked": checked, "rejected_numbers": rejected}
        _state["last_error"] = reason
        log_event("explain.template", level="warning", dma_id=dma_id, reason=reason[:200])
    res = {**res, "cached": False, "latency_ms": round((time.perf_counter() - t0) * 1000, 1)}
    if llm_enabled():  # an LLM brief is kept; a failure's template only for TEMPLATE_TTL_S, so it does not stick
        _remember(h, {**res, "_at": time.monotonic()})
    return res
