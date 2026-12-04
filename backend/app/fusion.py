"""Fusion policy layer: turns the four role readings into one ranked, explained, confidence-rated queue.

WHY: the roles each see one slice of the picture and none of them ranks. This layer is the only place
where they meet, so every judgement a control room operator sees (pattern, confidence, whether a human
must look first, what to do next, why this DMA is above that one) is made here, by named rules whose
firing is listed on the item. The output shape is docs/QUEUE_CONTRACT.md. The platform recommends; it
never dispatches, operates valves or changes bills.

Pipeline per DMA
----------------
1. Reliability. A role's reliability is rho = confidence, times DEGRADED_FACTOR when its envelope status
   is "degraded" (the role priced its own staleness into the confidence; this is the small extra discount
   for a reading made on partial data). A role that is down, or has no envelope for the DMA, has rho 0
   and is listed (F8).
2. Votes. Each signal role turns its reading into a distribution over the hypotheses physical_loss,
   data_artifact, demand_surge, demand_plus_loss, report_driven_unverified, normal.
     temporal   its pattern probabilities, mapped one to one (it abstains without a usable baseline)
     hydraulic  stress s (the role's score) is split between its pressure part p and work-order part w in
                the ratio p : w. The pressure part follows demand_check: loss-consistent -> physical_loss,
                demand-consistent -> demand_surge, mixed -> demand_plus_loss, no comparison -> no claim.
                The work-order part is physical_loss, except a meter audit, which is data_artifact. The
                remaining 1 - s is "normal"
     reports    score s goes to what the temporal role leans to when that is a loss pattern or a surge
                (the reports are consistent with it), else to report_driven_unverified; 1 - s is "normal"
     impact     never votes: how much a DMA matters is not evidence of what is wrong with it
   A quiet hydraulic or reports role (the 1 - s above) cannot tell "nothing unusual" from a demand surge or a
   billing artifact: neither moves pressure or prompts complaints. Its quiet is therefore shared with those two
   hypotheses in the temporal role's own proportions (and stays "normal" otherwise), so a surge or an artifact
   is not out-voted by roles that were never able to see it. "Does a role point at a problem" asks the
   role's own stress, not this shared vote.
3. Pooling. weights[h] = (PRIOR_RHO x PRIOR[h] + sum_r rho_r x vote_r[h]) / (PRIOR_RHO + sum_r rho_r).
   The prior is weak and mostly "normal": a DMA with no usable evidence reads "nothing unusual" at low
   confidence, and no hypothesis reaches exactly 0 or 1. Weights sum to 1.
4. Rules F1-F12 adjust the votes before pooling, the weights after it and the confidence at the end.
5. Confidence = lead weight x support, where support = sum(rho^2 x vote) / sum(rho x vote) over the roles
   voting for the lead (the reliability of the roles backing it, weighted by how much they back it).
   A "nothing unusual" lead is further multiplied by (1 - the strongest problem signal of any signal
   role): a clean bill of health is only as strong as the loudest role that disagrees. Any other lead is
   multiplied by (1 - CONTEST_OTHER x the strongest signal role pointing at a different kind of problem). Then the F9 factor,
   the F1 boost, the freshness caps (F6, F7, F8) and CONFIDENCE_MAX (NORMAL_MAX for a "nothing unusual" lead: only a
   positive finding can be high confidence). Bands: high >= 0.75, medium >= 0.50.
6. Ranking factors, each 0-1, weights in WEIGHTS:
     risk           physical_loss + demand_plus_loss weight; x ARTIFACT_SUPPRESSION when data_artifact leads
     impact         the impact role's impact component
     urgency        the impact role's urgency: the most pressing of SLA, ongoing pressure event, oldest leak order
     corroboration  share of the three signal roles (temporal, hydraulic, reports) that point at a problem of
                    the same kind as the DMA's strongest problem hypothesis
   priority_raw = sum(weight x value); priority = priority_raw x (0.6 + 0.4 x confidence). Rank by priority,
   ties by impact, then dma_id.

Rules, in firing order: F12 F8 F6 F7 F9 F2 (before pooling), F10 F3 F4 F5 (on the pooled weights), F1 (on
the confidence), F11 last.
    F1  CORROBORATED_LOSS      loss lead + night-flow uplift + (reports, pressure dip or old leak order): +0.10
    F2  REPORTS_WITHOUT_SCADA  reports high, metrics flat, feed live: verification first, review required
    F3  BILLING_ARTIFACT       data_artifact leads: freeze the loss estimate, meter/billing review, no crew
    F4  DEMAND_SURGE           surge leads: not a leak, monitor
    F5  DEMAND_PLUS_LOSS       two-cause narrative with the demand / loss split from the temporal role
    F6  STALE_FEED             stale sensor or stale-flagged metric rows: cap 0.60, hydraulic term frozen
    F7  OFFLINE_FEED           offline sensor: cap 0.45, review required
    F8  ROLE_DOWN              fuse the rest, cap 0.60, gap listed
    F9  SHORT_BASELINE         under 14 clean baseline days: confidence x F9_FACTOR
    F10 RECOVERY               leak order closed and night flow back in baseline: monitor, risk falls; hydraulic
                               stress that began before the closure is history, stress that began after it keeps
                               the case open (F10 does not fire)
    F11 LOW_CONFIDENCE         confidence < 0.50: review required, remote verification instead of a crew
    F12 GEO_AMBIGUOUS          reports that fit several DMAs are held for triage, not counted

Earlier rows in the temporal history window that its model reads as billing artifacts (DHN-003 on 30 Nov)
are named on the item's evidence line and caveats, so nobody mistakes them for loss.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import timedelta, timezone

from .features import MIN_BASELINE_DAYS, SUSPECT_NIGHT_FLOW_RATIO
from .logs import log_event
from .roles.base import Ctx, clamp01

POLICY_VERSION = "fusion-1.0"
WEIGHTS = {"risk": 0.40, "impact": 0.25, "urgency": 0.20, "corroboration": 0.15}
FACTOR_LABELS = {"risk": "Loss risk", "impact": "Impact", "urgency": "Urgency", "corroboration": "Corroboration"}
DAMPER = (0.6, 0.4)  # priority = raw x (0.6 + 0.4 x confidence): low confidence costs at most 40% of the priority

HYPOTHESES = {
    "physical_loss": "Physical loss (leak)",
    "demand_plus_loss": "Demand surge plus loss",
    "data_artifact": "Data artifact (billing / meter)",
    "demand_surge": "Demand surge",
    "report_driven_unverified": "Reports only, unverified",
    "normal": "Nothing unusual",
}
LOSS_FAMILY = ("physical_loss", "demand_plus_loss")
TEMPORAL_MAP = {"physical_loss_suspected": "physical_loss", "billing_artifact": "data_artifact", "demand_surge": "demand_surge",
                "demand_plus_loss": "demand_plus_loss", "normal": "normal"}
SIGNAL_ROLES = ("temporal", "hydraulic", "reports")
ROLES = (*SIGNAL_ROLES, "impact")

NEXT_STEPS = {  # key -> (label, crew_type); the only values next_step.key may take
    "remote_verify": ("Verify remotely first: call reporters, check meter and SCADA history", None),
    "acoustic_survey": ("Acoustic crew: verify before excavation", "acoustic_survey"),
    "pressure_survey": ("Pressure survey: check zone pressure profile", "pressure_survey"),
    "meter_billing_review": ("Meter / billing data review by the NRW analyst", "meter_audit"),
    "dma_boundary_review": ("DMA boundary review: check valves and inter-DMA transfers", None),
    "monitor": ("Monitor: no action now, re-check next cycle", None),
    "escalate": ("Escalate to the zone engineer", None),
}

# ---- policy parameters: every one is a judgement call, written down here ----
PRIOR = {"normal": 0.70, **{h: 0.06 for h in HYPOTHESES if h != "normal"}}
PRIOR_RHO = 0.20  # the prior counts like a weak role
DEGRADED_FACTOR = 0.85
POINT_MIN = 0.30  # a role "points at a problem" when its problem mass reaches this
OLD_LEAK_ORDER_DAYS = 7  # F1: a suspected-leak order open this long is corroboration
F1_BOOST = 0.10
F2_SHIFT = 0.60  # share of the metric roles' "normal" vote re-read as "no metric support" when reports are high
F2_HYDRAULIC_FACTOR = 0.60  # one pressure sensor cannot rule out a local outage
CAP_STALE, CAP_OFFLINE, CAP_ROLE_DOWN = 0.60, 0.45, 0.60
F9_FACTOR = 0.70
F10_KEEP = 0.20  # share of the loss weight kept as "watch" after a repair
F10_URGENCY_CAP = 0.20
ARTIFACT_SUPPRESSION = 0.20
CONFIDENCE_MAX = 0.95  # nothing here is certain
CONTEST_OTHER = 0.50  # share of a dissenting role's strength taken off a non-"normal" lead's confidence
NORMAL_MAX = 0.70  # "nothing unusual" is never high confidence: daily metrics cannot rule out a leak that began after the last reading
BAND_HIGH, BAND_MEDIUM = 0.75, 0.50
FALLBACK_CONFIDENCE = 0.30  # contract: at most 0.40
FALLBACK_REASON = "fallback ranker: model unavailable"
FALLBACK_PRIORITY = {"high": 1.0, "medium": 0.6, "low": 0.3}
FALLBACK_AGE_FULL_DAYS = 14.0
FALLBACK_REPORTS_FULL = 5
FALLBACK_SLA_HOURS = (24.0, 120.0)  # urgency 1 at or under the first, 0 at or over the second
FALLBACK_WINDOW_H = 6.0
BST = timezone(timedelta(hours=6))


# ---------- small helpers ----------

def _hhmm(iso: str | None) -> str:
    return f"{iso[11:16]} UTC" if iso else "an unknown time"


def _pct(ratio: float | None) -> str:
    """A baseline ratio as a signed % change: 1.18 -> "+18%"."""
    return "n/a" if ratio is None else f"{round((ratio - 1) * 100):+d}%"


def _g(x: float | None) -> str:
    return "n/a" if x is None else f"{x:g}"


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def _cap(text: str) -> str:
    return text[:1].upper() + text[1:]


def _round_to_one(w: dict[str, float], digits: int = 3) -> dict[str, float]:
    """Round each weight, then give the rounding remainder to the largest so the published weights sum to exactly 1."""
    out = {h: round(v, digits) for h, v in w.items()}
    top = max(w, key=w.get)
    out[top] = round(out[top] + (1 - sum(out.values())), digits)
    return out


def _family(h: str | None) -> str | None:
    return "loss" if h in LOSS_FAMILY else h


# ---------- votes ----------

def _vote_temporal(env: dict) -> dict[str, float] | None:
    probs = env["details"].get("probs")
    if not probs or env["finding"] in ("no_data", "no_baseline"):
        return None  # abstains: with no baseline the model's class is a guess from blanks
    vote = {h: 0.0 for h in HYPOTHESES}
    for k, p in probs.items():
        vote[TEMPORAL_MAP[k]] += p
    return vote


def _vote_hydraulic(env: dict) -> dict[str, float]:
    d, s = env["details"], env["score"]
    comp = d.get("components") or {}
    p, w = comp.get("pressure", 0.0), comp.get("work_orders", 0.0)
    vote = {h: 0.0 for h in HYPOTHESES}
    if s <= 0 or p + w <= 0:
        vote["normal"] = 1.0
        return vote
    vote["normal"] = 1.0 - s
    by_pressure = {"strengthens": "physical_loss", "weakens": "demand_surge", "mixed": "demand_plus_loss"}
    top = (d.get("work_orders") or [{}])[0].get("type")
    vote[by_pressure.get((d.get("demand_check") or {}).get("effect"), "normal")] += s * p / (p + w)
    vote["data_artifact" if top == "meter_audit" else "physical_loss"] += s * w / (p + w)
    return vote


def _vote_reports(env: dict, temporal_vote: dict[str, float] | None) -> dict[str, float]:
    s = env["score"]
    lean = max(temporal_vote, key=temporal_vote.get) if temporal_vote else None
    vote = {h: 0.0 for h in HYPOTHESES}
    vote[lean if lean in (*LOSS_FAMILY, "demand_surge") else "report_driven_unverified"] = s
    vote["normal"] += 1.0 - s
    return vote


def _quiet_share(temporal_vote: dict[str, float] | None) -> dict[str, float]:
    """Where a blind role's "quiet" goes: surge and artifact as far as the temporal role believes them, the rest "normal"."""
    if not temporal_vote:
        return {"normal": 1.0}
    surge, artifact = temporal_vote["demand_surge"], temporal_vote["data_artifact"]
    return {"demand_surge": surge, "data_artifact": artifact, "normal": 1.0 - surge - artifact}


def _spread_quiet(stance: dict[str, float], share: dict[str, float]) -> dict[str, float]:
    vote, quiet = dict(stance), stance["normal"]
    vote["normal"] = 0.0
    for h, p in share.items():
        vote[h] += quiet * p
    return vote


@dataclass
class View:
    """One role's reading of one DMA, as fusion uses it.

    `stance` is what the role said; `vote` is what gets pooled and may be re-read by a rule (F2), so
    "does this role point at a problem" always asks the stance.
    """

    name: str
    env: dict | None
    rho: float = 0.0
    stance: dict[str, float] | None = None
    vote: dict[str, float] | None = None
    shown_confidence: float | None = None  # what the item displays (F2 lowers the hydraulic one)

    @property
    def strength(self) -> float:
        """Problem mass: how much of the stance is on anything but "normal"."""
        return 0.0 if not self.stance else 1.0 - self.stance["normal"]

    @property
    def lean(self) -> str | None:
        """The problem hypothesis this role leans to most."""
        return max((h for h in self.stance if h != "normal"), key=lambda h: self.stance[h]) if self.stance else None

    def points_at_problem(self) -> bool:
        return self.strength >= POINT_MIN


def _build_views(results: dict, dma_id: str) -> dict[str, View]:
    views = {}
    for name in ROLES:
        env = (results.get(name) or {}).get("dmas", {}).get(dma_id)
        v = View(name, env)
        if env:
            v.rho = env["confidence"] * (DEGRADED_FACTOR if env["status"] == "degraded" else 1.0)
            v.shown_confidence = env["confidence"]
        views[name] = v
    t = views["temporal"]
    stances = {"temporal": _vote_temporal(t.env) if t.env else None}
    if views["hydraulic"].env:
        stances["hydraulic"] = _vote_hydraulic(views["hydraulic"].env)
    if views["reports"].env:
        stances["reports"] = _vote_reports(views["reports"].env, stances["temporal"])
    share = _quiet_share(stances["temporal"])
    for name, st in stances.items():
        views[name].stance = st
        views[name].vote = None if st is None else _spread_quiet(st, share) if name in ("hydraulic", "reports") else dict(st)
    if t.vote is None:
        t.rho = 0.0
    return views


# ---------- the working state of one DMA ----------

@dataclass
class Case:
    """Everything fusion knows about one DMA while the rules run. Rules mutate it and call `fire`."""

    ctx: Ctx
    results: dict
    dma: dict
    views: dict[str, View]
    sensors: list[dict]
    weights: dict[str, float] = field(default_factory=dict)
    rules: list[dict] = field(default_factory=list)
    caps: list[float] = field(default_factory=list)
    review: list[str] = field(default_factory=list)
    caveats: list[str] = field(default_factory=list)  # everything worth showing
    rule_caveats: list[str] = field(default_factory=list)  # freshness / availability, as the rules word them: the card's caveat line
    disagree: list[str] = field(default_factory=list)
    human: list[str] = field(default_factory=list)
    frozen: dict = field(default_factory=lambda: {"is_frozen": False, "since": None, "reason": None})
    next_step: tuple[str, str] | None = None  # (key, why) set by a rule; None means the default for the lead
    no_crew: bool = False  # F3: an analyst's data review needs no field crew
    conf_factor: float = 1.0
    conf_boost: float = 0.0
    risk_scale: float = 1.0  # F10
    urgency_cap: float | None = None  # F10
    narrative: str | None = None  # F5
    recovered: str | None = None  # F10: the wo_id of the repaired order
    hydraulic_history: bool = False  # F10: the hydraulic stress predates the repair
    lead: str = "normal"
    confidence: float = 0.0

    def d(self, role: str) -> dict:
        v = self.views[role]
        return v.env["details"] if v.env else {}

    def finding(self, role: str) -> str | None:
        v = self.views[role]
        return v.env["finding"] if v.env else None

    @property
    def dma_id(self) -> str:
        return self.dma["dma_id"]

    def nf_ratio(self) -> float | None:
        return (self.d("temporal").get("features") or {}).get("night_flow_ratio")

    def fire(self, rule_id: str, name: str, effect: str, detail: str) -> None:
        self.rules.append({"id": rule_id, "name": name, "effect": effect, "detail": detail})

    def caveat(self, text: str, *, rule: bool = False) -> None:
        if text not in self.caveats:
            self.caveats.append(text)
        if rule and text not in self.rule_caveats:
            self.rule_caveats.append(text)

    def add_review(self, reason: str) -> None:
        if reason not in self.review:
            self.review.append(reason)

    def freeze(self, since: str | None, reason: str) -> None:
        if not self.frozen["is_frozen"] or (since and (self.frozen["since"] is None or since < self.frozen["since"])):
            self.frozen = {"is_frozen": True, "since": since, "reason": reason}

    def pool(self) -> None:
        num = {h: PRIOR_RHO * p for h, p in PRIOR.items()}
        den = PRIOR_RHO
        for v in self.views.values():
            if v.vote and v.rho > 0:
                den += v.rho
                for h, p in v.vote.items():
                    num[h] += v.rho * p
        self.weights = {h: num[h] / den for h in HYPOTHESES}

    def loss_weight(self) -> float:
        return sum(self.weights[h] for h in LOSS_FAMILY)


# ---------- rules that condition the evidence (fire before pooling) ----------

def rule_f12_geo_ambiguous(c: Case) -> None:
    """F12: reports that fit more than one DMA are held for a human, never guessed into this DMA's evidence."""
    held = c.d("reports").get("review") or []
    if not held:
        return
    c.fire("F12", "GEO_AMBIGUOUS", f"{_plural(len(held), 'report')} held for triage; not counted in this DMA's evidence",
           f"{', '.join(held)} could fit this DMA and another; the reports role leaves them out until a human places them")
    c.human.append(f"Which DMA the held {_plural(len(held), 'report')} ({', '.join(held)}) belong to")
    c.caveat(f"{_plural(len(held), 'report')} could not be placed in one DMA and are held for triage, not counted")


def rule_f8_role_down(c: Case) -> None:
    """F8: a role without output contributes nothing; the others are fused, the gap is named and confidence capped."""
    down = [n for n in ROLES if c.views[n].env is None]
    if not down:
        return
    notes = []
    for n in down:
        err = (c.results.get(n) or {}).get("error") or "no output for this DMA"
        notes.append(f"{n} ({err})")
        c.caveat(f"The {n} role has no reading for this DMA ({err}); the ranking uses the remaining roles.", rule=True)
    c.caps.append(CAP_ROLE_DOWN)
    # A missing role can hide a disagreement (e.g. hydraulic down removes JTR-002's conflict), so losing evidence must
    # never clear a review: a person looks at every row until the role is back.
    c.add_review(f"{', '.join(down)} role down: its reading, and any disagreement it would raise, is missing")
    c.fire("F8", "ROLE_DOWN", f"fused the remaining roles; confidence capped at {CAP_ROLE_DOWN:.2f}; review required", "missing: " + "; ".join(notes))


def rule_f6_stale_feed(c: Case) -> None:
    """F6: a stale sensor feed or stale/estimated metric rows cap confidence at 0.60 and freeze the hydraulic term at the last live reading."""
    stale = [s for s in c.sensors if s.get("feed_status") == "stale"]
    metrics_stale = (c.d("temporal").get("confidence_factors") or {}).get("flags", 1.0) < 1.0
    if not stale and not metrics_stale:
        return
    parts = []
    for s in stale:
        c.caveat(f"Pressure feed {s['sensor_id']} stale since {_hhmm(s.get('last_live_at'))} (rank frozen)", rule=True)
        c.freeze(s.get("last_live_at"), f"pressure feed {s['sensor_id']} is stale; the hydraulic view is held at its last live reading")
        parts.append(f"{s['sensor_id']} last live {s.get('last_live_at') or 'at an unknown time'}")
    if metrics_stale:
        # a flag-only overlay (Scenario C) carries the last values forward: name when they were observed, not when the flags arrived
        ts = c.d("temporal").get("latest_ts")
        seen = (_metric_row(c) or {}).get("values_observed_at") or ts
        applied = f", flags applied {_hhmm(ts)}" if seen != ts else ""
        c.caveat(f"Metric rows flagged stale or estimated; values last observed {seen}{applied} (rank frozen)", rule=True)
        # frozen from when the flags arrived; a stale sensor's earlier last-live time wins inside freeze()
        c.freeze(ts, f"metric rows are flagged stale or estimated; the values observed {seen} are carried forward")
        parts.append(f"metrics last observed {seen}{applied}")
    c.caps.append(CAP_STALE)
    c.fire("F6", "STALE_FEED", f"confidence capped at {CAP_STALE:.2f}; hydraulic term frozen at the last live reading", "; ".join(parts))


def rule_f7_offline_feed(c: Case) -> None:
    """F7: an offline sensor means the pressure side is blind: cap 0.45 and a human must look."""
    off = [s for s in c.sensors if s.get("feed_status") == "offline"]
    if not off:
        return
    for s in off:
        since = _hhmm(s.get("last_live_at"))
        c.caveat(f"Pressure feed {s['sensor_id']} offline since {since} (rank frozen; review required)", rule=True)
        c.freeze(s.get("last_live_at"), f"pressure feed {s['sensor_id']} is offline; the hydraulic view is held at its last live reading")
        c.add_review(f"pressure feed {s['sensor_id']} offline since {since}")
    c.caps.append(CAP_OFFLINE)
    c.fire("F7", "OFFLINE_FEED", f"confidence capped at {CAP_OFFLINE:.2f}; review required",
           "; ".join(f"{s['sensor_id']} offline, last live {s.get('last_live_at') or 'at an unknown time'}" for s in off))


def rule_f9_short_baseline(c: Case) -> None:
    """F9: under MIN_BASELINE_DAYS clean baseline days a ratio against "normal" is not trustworthy."""
    if not c.views["temporal"].env:
        return  # F8 already names the gap
    days = (c.d("temporal").get("features") or {}).get("baseline_days_available")
    if days is not None and days >= MIN_BASELINE_DAYS:
        return
    days = days or 0
    c.conf_factor *= F9_FACTOR
    c.caveat(f"Only {days:.0f} clean baseline days on record ({MIN_BASELINE_DAYS} needed); the comparison with normal is weak.", rule=True)
    c.fire("F9", "SHORT_BASELINE", f"confidence x {F9_FACTOR:g}", f"{days:.0f} clean baseline days against {MIN_BASELINE_DAYS} needed")


def rule_f2_reports_without_scada(c: Case) -> None:
    """F2: reports point at a problem, the metrics and a live sensor do not: verify first.

    Flat daily metrics cannot see a short local outage, so for F2_SHIFT of its weight their quiet is
    read as "no metric support for the reports" (report_driven_unverified) instead of as "nothing
    unusual". The hydraulic view is one sensor, so its reliability is lowered too.
    """
    rep, tmp, hyd = c.views["reports"], c.views["temporal"], c.views["hydraulic"]
    if not (rep.env and rep.points_at_problem() and tmp.vote and not tmp.points_at_problem()):
        return
    if c.finding("reports") not in ("report_cluster", "single_report") or any(s.get("feed_status") in ("stale", "offline") for s in c.sensors):
        return
    for v in (tmp, hyd):
        if v.vote:
            moved = v.vote["normal"] * F2_SHIFT
            v.vote["normal"] -= moved
            v.vote["report_driven_unverified"] += moved
    hyd.rho *= F2_HYDRAULIC_FACTOR
    hyd.shown_confidence = round((hyd.shown_confidence or 0.0) * F2_HYDRAULIC_FACTOR, 3)
    r = c.d("reports")
    place = (r.get("clusters") or [{}])[0].get("place") or "this DMA"
    ids = [s["sensor_id"] for s in c.sensors]
    feed = f"pressure feed {', '.join(ids)} is live" if ids else "there is no pressure sensor in this DMA"
    c.add_review("reports without metric support")
    c.next_step = ("remote_verify", f"{r['raw']} reports in {r['window_h']:g} h ({_g(r['effective'])} independent) but night flow {_pct(c.nf_ratio())} and apparent loss "
                   f"are within baseline and {feed}: call reporters and check meter and SCADA history before sending anyone")
    c.human += ["Whether the reports describe a local outage the daily metrics cannot see", "Whether to wait for the next metric cycle before sending a crew"]
    c.fire("F2", "REPORTS_WITHOUT_SCADA", "verification first; hydraulic confidence lowered; review required",
           f"{r['raw']} reports ({_g(r['effective'])} effective independent) at {place}; temporal reads {c.finding('temporal')} "
           f"(night flow {_pct(c.nf_ratio())}); {feed}")


PRE_RULES = (rule_f12_geo_ambiguous, rule_f8_role_down, rule_f6_stale_feed, rule_f7_offline_feed, rule_f9_short_baseline, rule_f2_reports_without_scada)


# ---------- rules on the pooled hypotheses ----------

def _metric_row(c: Case) -> dict | None:
    ts = c.d("temporal").get("latest_ts")
    return next((m for m in reversed(c.ctx.metrics) if m["dma_id"] == c.dma_id and m["ts"] == ts), None)


def _split(c: Case) -> dict | None:
    """The extra water against baseline split into metered demand and unmetered loss, from the temporal role's numbers."""
    f, loss, row = c.d("temporal").get("features") or {}, c.d("temporal").get("loss") or {}, _metric_row(c)
    excess, ratio = loss.get("excess_kl_day"), f.get("metered_ratio")
    if not row or excess is None or not ratio or row.get("metered_consumption_kl") is None:
        return None
    demand = row["metered_consumption_kl"] * (1 - 1 / ratio)
    if demand <= 0 or excess <= 0:
        return None
    total = demand + excess
    return {"demand_kl": demand, "loss_kl": excess, "demand_share": demand / total, "loss_share": excess / total}


def rule_f10_recovery(c: Case) -> None:
    """F10: a suspected-leak order is closed, a night flow reading taken after the closure is back within baseline,
    and no hydraulic stress began after the closure (a new dip or order means the case has not recovered)."""
    closed = [w for w in c.ctx.work_orders if w["dma_id"] == c.dma_id and w.get("type") == "suspected_leak" and w.get("status") == "closed" and w.get("closed_at")]
    ratio, latest = c.nf_ratio(), c.d("temporal").get("latest_ts")
    if not closed or ratio is None or not latest:
        return
    wo = max(closed, key=lambda w: w["closed_at"])
    if latest < wo["closed_at"]:
        c.disagree.append(f"{wo['wo_id']} was closed {wo['closed_at']} but no night flow reading since then, so the repair cannot be judged yet")
        return
    if ratio > SUSPECT_NIGHT_FLOW_RATIO:
        c.disagree.append(f"{wo['wo_id']} is closed but night flow is still {_pct(ratio)} vs baseline; the repair may not have worked")
        return
    hyd, p = c.views["hydraulic"], c.d("hydraulic").get("pressure") or {}
    newer = ([p["event_id"]] if (p.get("ts_start") or "") > wo["closed_at"] else []) + [
        w["wo_id"] for w in c.ctx.work_orders if w["dma_id"] == c.dma_id and w.get("status") != "closed" and (w.get("opened_at") or "") > wo["closed_at"]]
    if hyd.points_at_problem() and newer:
        c.disagree.append(f"{wo['wo_id']} is closed and night flow is {_pct(ratio)} vs baseline, but {', '.join(newer)} began after the closure: the case stays open")
        return
    for h in LOSS_FAMILY:
        moved = c.weights[h] * (1 - F10_KEEP)
        c.weights[h] -= moved
        c.weights["normal"] += moved
    c.recovered, c.risk_scale, c.urgency_cap = wo["wo_id"], F10_KEEP, F10_URGENCY_CAP
    if hyd.points_at_problem():  # stress that began before the closure (an event with no end time logged) is record lag, not a reading
        hyd.stance = {h: float(h == "normal") for h in HYPOTHESES}
        c.hydraulic_history = True
        what = f"pressure event {p['event_id']}" if p.get("event_id") else "the hydraulic stress"
        c.caveat(f"{_cap(what)} began before {wo['wo_id']} was repaired and is treated as history, not as a current reading.", rule=True)
    c.next_step = ("monitor", f"{wo['wo_id']} closed {wo['closed_at']} ({wo.get('resolution_code') or 'no resolution code'}) and night flow is {_pct(ratio)} vs baseline: re-check next cycle")
    c.human.append(f"Whether to close the case after the next night flow reading shows {wo['wo_id']}'s repair held")
    c.fire("F10", "RECOVERY", f"monitor; loss weight cut by {1 - F10_KEEP:.0%}; urgency capped at {F10_URGENCY_CAP:g}",
           f"{wo['wo_id']} closed {wo['closed_at']}; night flow {_pct(ratio)} vs baseline on {latest}")


def rule_f3_billing_artifact(c: Case) -> None:
    """F3: the signature of a billing batch (metered up, inflow flat, apparent loss negative) is a data problem, not a loss signal."""
    if c.lead != "data_artifact":
        return
    f, loss = c.d("temporal").get("features") or {}, c.d("temporal").get("loss") or {}
    rng, rows = loss.get("recent_range"), loss.get("recent_range_rows") or []
    frozen = (f"loss estimate frozen at the last clean days: {_g(rng[0])}-{_g(rng[1])} kL/day apparent loss up to {rows[-1][:10]}" if rng and rows
              else "no clean day to freeze the loss estimate at")
    sig = f"metered {_pct(f.get('metered_ratio'))}, inflow {_pct(f.get('inflow_ratio'))}, apparent loss {_g(loss.get('apparent_loss_kl_day'))} kL/day"
    c.next_step = ("meter_billing_review", f"{_cap(sig)}: the NRW analyst should check the billing batch and the meters; no field crew is needed")
    c.no_crew = True
    c.human.append("Whether the NRW analyst corrects or re-issues the billing record (the platform changes no bills)")
    c.caveat(f"The latest row looks like a billing artifact; {frozen}.")
    c.fire("F3", "BILLING_ARTIFACT", f"classified as data artifact; loss estimate frozen; meter / billing review; no crew; risk x{ARTIFACT_SUPPRESSION:g}", f"{sig}; {frozen}")


def rule_f4_demand_surge(c: Case) -> None:
    """F4: metered use and inflow rise together while night flow stays flat: demand, not a leak."""
    if c.lead != "demand_surge":
        return
    f = c.d("temporal").get("features") or {}
    sig = f"metered {_pct(f.get('metered_ratio'))}, inflow {_pct(f.get('inflow_ratio'))}, night flow {_pct(f.get('night_flow_ratio'))}"
    c.next_step = ("monitor", f"{_cap(sig)}: consistent with demand rather than a leak; re-check next cycle")
    c.human.append("Whether the rise is seasonal demand that can wait for the next cycle")
    c.fire("F4", "DEMAND_SURGE", "not a leak pattern; monitor", sig)


def rule_f5_demand_plus_loss(c: Case) -> None:
    """F5: demand is up and so is night flow, so two causes: say how much of the extra water each explains."""
    if c.lead != "demand_plus_loss":
        return
    f, s = c.d("temporal").get("features") or {}, _split(c)
    head = f"inflow {_pct(f.get('inflow_ratio'))}, metered {_pct(f.get('metered_ratio'))}, night flow {_pct(f.get('night_flow_ratio'))}"
    if s:
        c.narrative = (f"Two causes: about {s['demand_share']:.0%} of the extra water (~{s['demand_kl']:.0f} kL/day) is higher metered demand and about "
                       f"{s['loss_share']:.0%} (~{s['loss_kl']:.0f} kL/day) is unmetered, a suspected loss; night flow stays high, which demand alone does not explain")
    else:
        c.narrative = "Two causes: demand is up and night flow is up too; the split between demand and loss cannot be computed from the available rows"
    c.fire("F5", "DEMAND_PLUS_LOSS", "two-cause narrative; acoustic survey for the loss share", f"{head}. {c.narrative}")


LEAD_RULES = (rule_f3_billing_artifact, rule_f4_demand_surge, rule_f5_demand_plus_loss)


def rule_f1_corroborated_loss(c: Case) -> None:
    """F1: a loss lead backed by night-flow uplift and at least one independent corroborator is more trustworthy."""
    nf = c.nf_ratio()
    if c.lead not in LOSS_FAMILY or c.recovered or nf is None or nf < SUSPECT_NIGHT_FLOW_RATIO:
        return
    h, corro = c.d("hydraulic"), []
    if c.views["reports"].points_at_problem():
        r = c.d("reports")
        corro.append(f"{r['raw']} reports ({_g(r['effective'])} independent)")
    p = h.get("pressure")
    if p and (h.get("components") or {}).get("pressure", 0.0) >= POINT_MIN and (h.get("demand_check") or {}).get("effect") in ("strengthens", "mixed"):
        corro.append(f"pressure event {p['event_id']} ({p['severity']}, {_g(p.get('kpa'))} kPa)")
    leak = next((w for w in h.get("work_orders") or [] if w["type"] == "suspected_leak" and (w.get("age_days") or 0) >= OLD_LEAK_ORDER_DAYS), None)
    if leak:
        corro.append(f"{leak['wo_id']} open {round(leak['age_days'])} d")
    if corro:
        c.conf_boost += F1_BOOST
        c.fire("F1", "CORROBORATED_LOSS", f"confidence +{F1_BOOST:.2f}; next step acoustic survey", f"night flow {_pct(nf)} vs baseline corroborated by " + ", ".join(corro))


def _has_reports(c: Case) -> bool:
    """Reporters can only be called back when this DMA has reports in the window."""
    return bool(c.d("reports").get("raw"))


def rule_f11_low_confidence(c: Case) -> None:
    """F11: under 0.50 a human must look and no crew is suggested: verify remotely first."""
    if c.confidence >= BAND_MEDIUM:
        return
    c.add_review(f"confidence {c.confidence:.0%} is below {BAND_MEDIUM:.0%}")
    effect = "review required; excluded from crew suggestions"
    if c.lead in LOSS_FAMILY and not c.next_step:
        c.next_step = ("remote_verify", f"Confidence is too low to send a crew: check meter and SCADA history{' and call the reporters' if _has_reports(c) else ''} first")
        effect += "; next step becomes remote verification"
    c.fire("F11", "LOW_CONFIDENCE", effect, f"confidence {c.confidence:.2f} after the caps")


# ---------- assembling an item ----------

def _settle_confidence(c: Case) -> None:
    """Lead weight x support, a contest penalty for a "normal" lead, then F9, F1 and the caps."""
    # a blind role's shared quiet backs a surge or an artifact only by default: it is not evidence, so it does not count as support
    blind = c.lead in ("demand_surge", "data_artifact")
    voters = [v for v in c.views.values() if v.vote and v.rho > 0 and v.vote[c.lead] > 0 and not (blind and v.name in ("hydraulic", "reports") and v.stance[c.lead] == 0)]
    den = sum(v.rho * v.vote[c.lead] for v in voters)
    conf = c.weights[c.lead] * (sum(v.rho ** 2 * v.vote[c.lead] for v in voters) / den if den else 0.0)
    if c.lead == "normal":
        conf *= 1 - max((c.views[n].strength for n in SIGNAL_ROLES), default=0.0)
    else:  # a role pointing at a different kind of problem (an open leak order beside a billing artifact) halves its strength off the confidence
        other = [c.views[n].strength for n in SIGNAL_ROLES if c.views[n].points_at_problem() and _family(c.views[n].lean) != _family(c.lead)]
        conf *= 1 - CONTEST_OTHER * max(other, default=0.0)
    ceiling = NORMAL_MAX if c.lead == "normal" else CONFIDENCE_MAX
    c.confidence = round(clamp01(min(conf * c.conf_factor + c.conf_boost, ceiling, *c.caps)), 3)


def _disagreements(c: Case) -> list[str]:
    out = list(c.disagree)
    t, h, r = c.views["temporal"], c.views["hydraulic"], c.views["reports"]
    hd, rd = c.d("hydraulic"), c.d("reports")
    t_quiet = bool(t.stance) and not t.points_at_problem()
    if r.points_at_problem() and t_quiet:
        out.append(f"Reports point at a problem ({rd['raw']} reports, {_g(rd['effective'])} independent) but flow metrics are within baseline (night flow {_pct(c.nf_ratio())})")
    dc = hd.get("demand_check") or {}
    if dc.get("effect") == "weakens" and (hd.get("components") or {}).get("pressure", 0.0) >= POINT_MIN:
        out.append(f"A pressure dip is present but higher demand (metered {_g(dc.get('metered_change_pct'))}%) explains it")
    if h.points_at_problem() and t_quiet and c.lead != "report_driven_unverified":
        wo = (hd.get("work_orders") or [{}])[0]
        what = f"The open {wo['type'].replace('_', ' ')} order {wo['wo_id']}" if wo.get("wo_id") else "The hydraulic view"
        out.append(f"{what} points at a problem but night flow and apparent loss are within baseline")
    if t.points_at_problem() and h.env and h.env["finding"] == "no_signal":
        out.append("Flow metrics suggest a problem but the live pressure sensor shows no dip")
    if c.lead == "data_artifact" and h.points_at_problem():
        out.append("The latest metric row is a billing artifact, but an open work order still points at a problem; the artifact is neither evidence for nor against it")
    return out


def _next_step(c: Case) -> dict:
    if c.next_step:
        key, why = c.next_step
    elif c.lead in LOSS_FAMILY:
        key = "acoustic_survey"
        why = _cap("; ".join([*([c.narrative] if c.narrative else []), f"night flow {_pct(c.nf_ratio())} vs baseline suggests a loss; an acoustic survey locates it before any excavation"]))
    elif c.lead == "report_driven_unverified":
        key, why = "remote_verify", "Reports exist without metric support: verify remotely first"
    elif who := next((n for n in SIGNAL_ROLES if c.views[n].points_at_problem()), None):
        key, why = "remote_verify", f"The {who} role points at a problem the other roles do not see: check meter and SCADA history before any crew"
    else:
        key, why = "monitor", "No role points at a problem: re-check next cycle"
    label, crew = NEXT_STEPS[key]
    return {"key": key, "label": label, "crew_type": None if c.no_crew else crew, "why": why}


def _decisions(c: Case, step: str) -> list[str]:
    """What a person must decide. Never empty when the item asks for any action or for a review."""
    base = {
        "acoustic_survey": ["Whether to dispatch an acoustic crew now or hold for the next shift", "Whether to excavate after the acoustic survey; nothing is excavated before it"],
        "remote_verify": [f"Who checks meter and SCADA history{' and calls the reporters' if _has_reports(c) else ''}", "Whether to send a crew once the remote check supports a loss"],
    }.get(step, [])
    out = [*c.human, *(d for d in base if d not in c.human)]
    if not out and c.review:
        out.append(f"Whether this DMA needs any action once someone has looked at why it was flagged ({'; '.join(c.review)})")
    return out


def _problem_hypothesis(c: Case) -> str:
    """The strongest hypothesis other than "normal": what the DMA would be if something is wrong."""
    return max((h for h in HYPOTHESES if h != "normal"), key=lambda h: c.weights[h])


def _pattern_label(c: Case) -> str:
    if c.recovered:
        return "Recovering after repair"
    comp = c.d("hydraulic").get("components") or {}
    if c.lead == "physical_loss":
        parts = (["night-flow uplift"] if c.views["temporal"].points_at_problem() else []) + (["pressure dip"] if comp.get("pressure", 0.0) >= POINT_MIN else []) \
            + (["report cluster"] if c.views["reports"].points_at_problem() else [])
        return _cap(" + ".join(parts) or ("open leak order" if comp.get("work_orders", 0.0) >= POINT_MIN else "suspected loss, thin evidence"))
    if c.lead == "normal":
        other = any(c.views[n].points_at_problem() for n in SIGNAL_ROLES)
        if c.views["temporal"].vote is None:  # no baseline or no rows: "nothing unusual" would claim what nobody checked
            return "No usable flow metrics" + ("; another signal points at a problem" if other else "")
        return "Flow metrics normal; another signal disagrees" if other else "Nothing unusual"
    return {"demand_plus_loss": "Demand rise + night-flow uplift", "data_artifact": "Billing-batch artifact (metered up, inflow flat)",
            "demand_surge": "Demand surge, night flow flat", "report_driven_unverified": "Report cluster without metric support"}[c.lead]


def _evidence_line(c: Case) -> str:
    f, loss, hd, rd = c.d("temporal").get("features") or {}, c.d("temporal").get("loss") or {}, c.d("hydraulic"), c.d("reports")
    parts = []
    if c.lead == "data_artifact" and f.get("metered_ratio") is not None:
        parts.append(f"metered {_pct(f['metered_ratio'])} vs 28d baseline with inflow {_pct(f.get('inflow_ratio'))}, apparent loss {_g(loss.get('apparent_loss_kl_day'))} kL/day")
    elif c.nf_ratio() is not None:
        parts.append(f"night flow {_pct(c.nf_ratio())} vs 28d baseline")
    if c.lead == "demand_plus_loss" and (s := _split(c)):
        parts.append(f"inflow {_pct(f.get('inflow_ratio'))}: ~{s['demand_share']:.0%} demand, ~{s['loss_share']:.0%} loss")
    p = hd.get("pressure")
    if p and (hd.get("components") or {}).get("pressure", 0.0) >= 0.15:
        live = " at the last live reading" if c.frozen["is_frozen"] else ""
        if c.hydraulic_history:
            state = f"began before the {c.recovered} repair" + (", no end time logged" if p["ongoing"] else "")
        elif p["ongoing"]:
            state = f"ongoing{live}"
        elif p["hours_since_end"] is None:  # no platform clock to age it against
            state = "ended"
        else:
            state = f"ended {p['hours_since_end']:.0f} h " + ("before the last live reading" if live else "ago")
        parts.append(f"{p['event_id']} {p['severity']} dip {_g(p.get('kpa'))} kPa {state}")
    if rd.get("raw"):
        parts.append(f"{rd['raw']} reports in {rd['window_h']:g}h ({_g(rd['effective'])} independent)")
    if hd.get("work_orders"):
        w = hd["work_orders"][0]
        parts.append(f"{w['wo_id']} open {round(w['age_days'])}d" if w.get("age_days") is not None else f"{w['wo_id']} open")
    parts += [a["short"] for a in _past_artifacts(c)]
    empty = "No flow metrics on record" if c.finding("temporal") == "no_data" else "No unusual signal in the latest data"
    return _cap("; ".join(parts) or empty)


def _past_artifacts(c: Case) -> list[dict]:
    """Earlier rows in the temporal role's history window that its model reads as billing artifacts.

    WHY: a billing batch a few days back (DHN-003 on 30 Nov) is the first thing an analyst asks about when
    a DMA reads "nothing unusual"; naming it says it was seen and not taken for a loss. The latest row is
    F3's business. Baselines use only rows flagged "ok", so a flagged artifact is also kept out of them.
    """
    t = c.results.get("temporal") or {}
    window = {h["ts"] for h in c.d("temporal").get("history") or []} - {c.d("temporal").get("latest_ts")}
    out = []
    for p in (t.get("extra") or {}).get("row_predictions") or []:
        if p["dma_id"] != c.dma_id or p["finding"] != "billing_artifact" or p["ts"] not in window:
            continue
        row = next((m for m in c.ctx.metrics if m["dma_id"] == c.dma_id and m["ts"] == p["ts"] and m.get("obs_kind") == p.get("obs_kind")), None)
        met, inflow = (row or {}).get("metered_consumption_kl"), (row or {}).get("inflow_kl")
        if met is None or inflow is None:
            continue
        flags = row.get("data_quality_flags") or []
        flags = sorted(set(flags.split("|") if isinstance(flags, str) else flags) - {"ok"})
        day, loss = p["ts"][:10], inflow - met
        out.append({"short": f"{day} row reads as a billing artifact (apparent loss {loss:+.0f} kL/day), not loss",
                    "long": f"The {day} row reads as a billing artifact, not a loss: metered {met:g} kL against inflow {inflow:g} kL gives apparent loss "
                            f"{loss:+.1f} kL/day" + (f"; flagged {', '.join(flags)}, so it is also kept out of the 28-day baseline" if flags else "") + "."})
    return out


def _impact_line(c: Case) -> str:
    imp = c.d("impact")
    if not imp:
        return "Impact role unavailable"
    vol, sites = imp.get("volume") or {}, imp.get("critical_sites") or []
    excess = vol.get("excess_kl_day")
    if c.lead == "data_artifact":
        loss = f"Loss estimate frozen at the last clean day ({vol['from_ts'][:10]}): ~{round(excess)} kL/day above baseline" if vol.get("from_ts") and excess is not None else "Loss estimate unavailable"
    elif excess is None:
        loss = "Loss volume unknown"
    elif round(excess) > 0:
        loss = f"Excess loss ~{round(excess)} kL/day"
    else:
        loss = "No excess loss against baseline"
    near = ", ".join(f"{s['site_type']} {s['distance_m']} m" for s in sorted(sites, key=lambda s: -s["weight"])[:2] if s.get("distance_m") is not None)
    return f"{loss}; {near}" if near else loss


def _factors(c: Case) -> list[dict]:
    imp, hd = c.d("impact"), c.d("hydraulic")
    # risk: the weight on loss patterns, suppressed when the data points at an artifact
    suppress = c.lead == "data_artifact"
    risk = c.loss_weight() * c.risk_scale * (ARTIFACT_SUPPRESSION if suppress else 1.0)
    risk_why = f"{c.loss_weight():.0%} of the weight on loss patterns" + (f"; night flow {_pct(c.nf_ratio())} vs baseline" if c.nf_ratio() is not None else "")
    risk_why += f"; a billing artifact leads, so risk is scaled x{ARTIFACT_SUPPRESSION:g}" if suppress else ""
    risk_why += f"; the repair is closed, so risk is scaled x{F10_KEEP:g}" if c.recovered else ""
    # impact: the impact role's impact component
    pop = c.dma.get("population_est")
    sites = [s for s in sorted(imp.get("critical_sites") or [], key=lambda s: -s["weight"])[:2] if s.get("distance_m") is not None]
    impact_why = "impact role unavailable" if not imp else ((f"{int(pop):,} people" if pop is not None else "population unknown") + "".join(f"; {s['site_type']} {s['distance_m']} m" for s in sites))
    # urgency: the impact role's most pressing urgency factor
    urgency = min(imp.get("components", {}).get("urgency", 0.0), c.urgency_cap if c.urgency_cap is not None else 1.0) if imp else 0.0
    facts, bits = imp.get("urgency_factors") or {}, []
    if facts.get("sla"):
        wo = next((w for w in hd.get("work_orders") or [] if w.get("sla_hours_remaining") == imp.get("sla_hours_min")), None)
        bits.append(f"{wo['wo_id'] + ' ' if wo else ''}SLA {_g(imp.get('sla_hours_min'))} h")
    if facts.get("pressure") and imp.get("ongoing_pressure_event"):
        bits.append(f"pressure event {imp['ongoing_pressure_event']['event_id']} ongoing")
    if facts.get("leak_age"):
        bits.append(f"leak order open {_g(imp.get('oldest_open_leak_days'))} d")
    urgency_why = "impact role unavailable" if not imp else "; ".join(bits) or "no open work order or ongoing pressure event"
    urgency_why += f"; capped at {F10_URGENCY_CAP:g} after the repair" if c.urgency_cap is not None else ""
    # corroboration: signal roles pointing at the same kind of problem
    problem = _problem_hypothesis(c)
    agree = [n for n in SIGNAL_ROLES if c.views[n].points_at_problem() and _family(c.views[n].lean) == _family(problem)]
    pointing = [n for n in SIGNAL_ROLES if c.views[n].points_at_problem()]
    corro_why = (f"{len(agree)} of {len(SIGNAL_ROLES)} signal roles point at {HYPOTHESES[problem].lower()}: {', '.join(agree)}" if agree
                 else f"no signal role agrees on one problem ({', '.join(pointing)} point elsewhere)" if pointing else "no signal role points at a problem")
    values = {"risk": (risk, risk_why), "impact": (imp.get("impact", 0.0), impact_why), "urgency": (urgency, urgency_why),
              "corroboration": (len(agree) / len(SIGNAL_ROLES), corro_why)}
    return [{"key": k, "label": FACTOR_LABELS[k], "value": round(clamp01(values[k][0]), 3), "weight": WEIGHTS[k],
             "contribution": round(WEIGHTS[k] * clamp01(values[k][0]), 3), "why": values[k][1]} for k in WEIGHTS]


def _band(conf: float) -> str:
    return "high" if conf >= BAND_HIGH else "medium" if conf >= BAND_MEDIUM else "low"


def _role_summary(results: dict, role: str, dma_id: str, confidence: float | None = None) -> dict:
    env = (results.get(role) or {}).get("dmas", {}).get(dma_id)
    if env:
        return {"score": env["score"], "confidence": env["confidence"] if confidence is None else confidence, "status": env["status"],
                "finding": env["finding"], "summary": env["summary"]}
    err = (results.get(role) or {}).get("error") or "no output for this DMA"
    return {"score": 0.0, "confidence": 0.0, "status": "down", "finding": "role_down", "summary": f"Role unavailable: {err}."}


def _fuse_dma(ctx: Ctx, results: dict, dma: dict) -> dict:
    c = Case(ctx, results, dma, _build_views(results, dma["dma_id"]), [s for s in ctx.sensors if s.get("dma_id") == dma["dma_id"]])
    for rule in PRE_RULES:
        rule(c)
    c.pool()
    rule_f10_recovery(c)
    c.lead = max(c.weights, key=c.weights.get)
    for rule in LEAD_RULES:
        rule(c)
    rule_f1_corroborated_loss(c)  # F1 adds to the confidence, so it runs before the confidence is settled
    _settle_confidence(c)
    rule_f11_low_confidence(c)
    role_data = [x for n in ("temporal", "hydraulic", "impact") for x in (c.views[n].env or {}).get("caveats", [])]
    for x in role_data:  # the roles' own data-quality caveats follow the rules' wording
        c.caveat(x)
    for x in (c.views["reports"].env or {}).get("caveats", []):
        if not x.startswith("Citizen reports are suspicion"):
            c.caveat(x)
    for a in _past_artifacts(c):
        c.caveat(a["long"])
    step, factors, label = _next_step(c), _factors(c), _pattern_label(c)
    raw = sum(f["value"] * f["weight"] for f in factors)
    return {
        "rank": 0, "dma_id": dma["dma_id"], "name": dma["name"], "centroid": [dma["centroid_lat"], dma["centroid_lon"]],
        "priority": round(raw * (DAMPER[0] + DAMPER[1] * c.confidence), 3), "priority_raw": round(raw, 3), "factors": factors,
        "confidence": c.confidence, "confidence_band": _band(c.confidence),
        "review_required": bool(c.review), "review_reasons": c.review,
        "pattern": c.lead, "pattern_label": label,
        "hypotheses": [{"key": h, "label": HYPOTHESES[h], "weight": w} for h, w in sorted(_round_to_one(c.weights).items(), key=lambda kv: -kv[1])],
        "next_step": step, "rules_fired": c.rules, "disagreements": _disagreements(c),
        "human_decisions": _decisions(c, step["key"]), "caveats": c.caveats, "frozen": c.frozen,
        "roles": {n: _role_summary(results, n, dma["dma_id"], c.views[n].shown_confidence) for n in ROLES},
        "evidence_card": {"header": "", "pattern": label, "evidence": _evidence_line(c), "impact": _impact_line(c),
                          "next_step": step["label"].replace(": ", " - ", 1),
                          "caveat": ". ".join(_cap(x.rstrip(".")) for x in (c.rule_caveats or role_data)[:2]) or "None: all feeds live"},
    }


# ---------- the queue ----------

def _clock(ctx: Ctx) -> dict:
    local = ctx.now.astimezone(BST).strftime("%Y-%m-%d %H:%M BST (UTC+6)") if ctx.now else None
    return {"now": ctx.clock, "local": local, "basis": "latest event the platform has ingested (replay clock, not wall time)"}


def _degraded(ctx: Ctx, results: dict, notes: list[str], ranker: str) -> dict:
    """The banner. Under the fallback ranker nothing is fused, so the notes must not say the roles are."""
    down = [n for n in ROLES if (results.get(n) or {}).get("status", "down") == "down"]
    stale = [{"dma_id": s["dma_id"], "sensor_id": s["sensor_id"], "feed_status": s["feed_status"], "last_live_at": s.get("last_live_at")}
             for s in ctx.sensors if s.get("feed_status") not in (None, "live")]
    fused = ranker == "fusion"
    out = list(notes)
    for n in down:
        r = results.get(n) or {}
        tail = f": the other roles are still fused and confidence is capped at {CAP_ROLE_DOWN:.2f}." if fused else "."
        out.append(f"The {r.get('title', n)} role is down ({r.get('error') or 'no result'}){tail}")
    for s in stale:
        cap = CAP_OFFLINE if s["feed_status"] == "offline" else CAP_STALE
        tail = (f" and confidence is capped at {cap:.2f}" + ("; review is required." if s["feed_status"] == "offline" else ".")) if fused else "."
        out.append(f"Pressure feed {s['sensor_id']} ({s['dma_id']}) is {s['feed_status']} since {_hhmm(s['last_live_at'])}: its hydraulic reading is frozen{tail}")
    return {"active": bool(down or stale or out), "roles_down": down, "stale_feeds": stale, "notes": out}


def _finish(ctx: Ctx, results: dict, items: list[dict], ranker: str, notes: list[str]) -> dict:
    items.sort(key=lambda i: (-i["priority"], -next(f["value"] for f in i["factors"] if f["key"] == "impact"), i["dma_id"]))
    for rank, i in enumerate(items, 1):
        i["rank"] = rank
        i["evidence_card"]["header"] = f"PRIORITY CASE: {i['dma_id']} | Rank #{rank}"
    return {"clock": _clock(ctx), "policy_version": POLICY_VERSION,
            "model_versions": {n: (results.get(n) or {}).get("version") for n in ROLES}, "ranker": ranker,
            "degraded": _degraded(ctx, results, notes, ranker), "weights": dict(WEIGHTS), "items": items}


def build_queue(ctx: Ctx, results: dict) -> dict:
    """The fused queue (everything in GET /api/queue except crew_plan and computed_ms). Falls back when fusion cannot run."""
    temporal = results.get("temporal") or {}
    if temporal.get("status", "down") == "down":
        return fallback_queue(ctx, results, f"the temporal role is down: {temporal.get('error') or 'no result'}")
    try:
        return _finish(ctx, results, [_fuse_dma(ctx, results, d) for d in ctx.dmas], "fusion", [])
    except Exception as e:  # noqa: BLE001 — a fusion bug must degrade to the fallback ranker, never to an empty screen
        log_event("fusion.failed", level="error", error=f"{type(e).__name__}: {str(e)[:300]}")
        return fallback_queue(ctx, results, f"fusion failed ({type(e).__name__})")


# ---------- fallback ranker ----------

def _ramp(x: float, full: float, zero: float) -> float:
    return clamp01((zero - x) / (zero - full))


def _fallback_item(ctx: Ctx, results: dict, dma: dict) -> dict:
    """One DMA from work orders and raw report counts only: no model, no fusion, every row for manual review."""
    dma_id = dma["dma_id"]
    orders = [w for w in ctx.work_orders if w["dma_id"] == dma_id and w.get("status") != "closed"]
    hint_wo = max(orders, key=lambda w: FALLBACK_PRIORITY.get(w.get("priority_hint"), 0.0), default=None)
    hint = FALLBACK_PRIORITY.get(hint_wo.get("priority_hint"), 0.0) if hint_wo else 0.0
    aged = [(h / 24, w) for w in orders if (h := ctx.hours_since(w.get("opened_at"))) is not None]
    age, age_wo = max(aged, key=lambda t: t[0], default=(None, None))
    slas = [(w["sla_hours_remaining"], w) for w in orders if isinstance(w.get("sla_hours_remaining"), (int, float))]
    sla, sla_wo = min(slas, key=lambda t: t[0], default=(None, None))
    n = sum(1 for r in ctx.reports if r.get("dma_id_hint") == dma_id and (h := ctx.hours_since(r.get("ts"))) is not None and 0 <= h <= FALLBACK_WINDOW_H)
    values = {
        "risk": (hint, f"{hint_wo['wo_id']} priority hint {hint_wo.get('priority_hint')}" if hint_wo else "no open work order"),
        "impact": (clamp01(age / FALLBACK_AGE_FULL_DAYS) if age is not None else 0.0,
                   f"fallback uses work-order age: {age_wo['wo_id']} open {age:.1f} d" if age_wo else "fallback uses work-order age: no open work order"),
        "urgency": (_ramp(sla, *FALLBACK_SLA_HOURS) if sla is not None else 0.0, f"{sla_wo['wo_id']} SLA {_g(sla)} h left" if sla_wo else "no SLA on record"),
        "corroboration": (clamp01(n / FALLBACK_REPORTS_FULL), f"{n} raw reports with this DMA hint in the last {FALLBACK_WINDOW_H:g} h (not de-duplicated)"),
    }
    labels = {**FACTOR_LABELS, "risk": "Loss risk (fallback: work-order priority)", "impact": "Impact (fallback: work-order age)", "corroboration": "Corroboration (fallback: raw report count)"}
    factors = [{"key": k, "label": labels[k], "value": round(values[k][0], 3), "weight": WEIGHTS[k], "contribution": round(WEIGHTS[k] * values[k][0], 3), "why": values[k][1]} for k in WEIGHTS]
    raw = round(sum(f["contribution"] for f in factors), 3)
    key = "remote_verify" if hint or n else "monitor"
    label, crew = NEXT_STEPS[key]
    why = "The model is unavailable: check work orders, meter and SCADA history by hand" if key == "remote_verify" else "No open work order or report: nothing to rank on"
    return {
        "rank": 0, "dma_id": dma_id, "name": dma["name"], "centroid": [dma["centroid_lat"], dma["centroid_lon"]],
        "priority": raw, "priority_raw": raw, "factors": factors,
        "confidence": FALLBACK_CONFIDENCE, "confidence_band": _band(FALLBACK_CONFIDENCE),
        "review_required": True, "review_reasons": [FALLBACK_REASON],
        "pattern": "unassessed", "pattern_label": "Not assessed: model unavailable", "hypotheses": [],
        "next_step": {"key": key, "label": label, "crew_type": crew, "why": why}, "rules_fired": [], "disagreements": [],
        "human_decisions": ["Whether this DMA deserves attention first: the order uses work orders and raw report counts only"] if key == "remote_verify" else [],
        "caveats": [FALLBACK_REASON.capitalize() + "; no pattern, impact or confidence model was applied."],
        "frozen": {"is_frozen": False, "since": None, "reason": None},
        "roles": {r: _role_summary(results, r, dma_id) for r in ROLES},
        "evidence_card": {"header": "", "pattern": "Not assessed: model unavailable",
                          "evidence": "; ".join([values["risk"][1], values["urgency"][1], values["corroboration"][1]]),
                          "impact": "Impact model unavailable", "next_step": label.replace(": ", " - ", 1),
                          "caveat": FALLBACK_REASON.capitalize()},
    }


def fallback_queue(ctx: Ctx, results: dict, reason: str) -> dict:
    """The queue when fusion cannot run: ranker "fallback", work-order and raw-report ordering, manual review on every row."""
    note = f"Fallback ranker active ({reason}): the order uses work-order priority, SLA, work-order age and raw report counts only, and every row needs manual review."
    return _finish(ctx, results, [_fallback_item(ctx, results, d) for d in ctx.dmas], "fallback", [note])
