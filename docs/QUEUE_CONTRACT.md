# Queue contract — fusion, ranking, crews and the Command Center

The single shape shared by `backend/app/fusion.py`, `backend/app/crews.py`, the API
(`GET /api/queue`) and the Command Center UI. Change it only here, and in all four places.

## Inputs to fusion

`run_all(ctx)` (backend/app/roles/__init__.py) returns `{role_name: RoleResult}` for
`temporal`, `hydraulic`, `reports`, `impact`. Each `RoleResult` has `status` (`ok` / `degraded` /
`down`), `error`, `version`, and `dmas: {dma_id: envelope}`; envelopes follow
`backend/app/roles/base.py` (`score`, `confidence`, `status`, `finding`, `summary`, `evidence`,
`caveats`, `details`). A role that is down has `dmas == {}`.

Findings the roles emit (fusion maps them to hypotheses):

| Role | Findings |
|---|---|
| temporal | `normal`, `physical_loss_suspected`, `billing_artifact`, `demand_surge`, `demand_plus_loss` (details: `probs`, `features`, `rules`, `loss`, `iforest_score`, `history`, `latest_ts`, `confidence_factors`) |
| hydraulic | `pressure_stress`, `work_order_backlog`, `pressure_and_backlog`, `no_signal`, `no_sensor` (details: `sensor`, `pressure`, `demand_check`, `work_orders`, `components`) |
| reports | `report_cluster`, `single_report`, `no_reports` (details: `window_h`, `raw`, `unique_texts`, `clusters`, `effective`, `channel_mix`, `languages`, `review`, `last_24h`, …) |
| impact | `high_impact`, `moderate_impact`, `low_impact` (details: `impact`, `components`, `contributions`, `weights`, `critical_sites`, `volume`, `urgency_factors`, `sla_hours_min`, `oldest_open_leak_days`, `ongoing_pressure_event`) |

## `GET /api/queue`

```jsonc
{
  "clock": {"now": "2025-12-01T16:14:00Z", "local": "2025-12-01 22:14 BST (UTC+6)", "basis": "..."},
  "policy_version": "fusion-1.0",          // bump when rules or weights change
  "model_versions": {"temporal": "1.0.0", "hydraulic": "1.0", "reports": "1.0", "impact": "1.0.0"},
  "ranker": "fusion",                       // or "fallback" when fusion cannot run (see below)
  "degraded": {
    "active": false,
    "roles_down": [],                       // role names with status "down"
    "stale_feeds": [],                      // [{"dma_id", "sensor_id", "feed_status", "last_live_at"}]
    "notes": []                             // human sentences for the banner
  },
  "weights": {"risk": 0.40, "impact": 0.25, "urgency": 0.20, "corroboration": 0.15},
  "items": [QueueItem, ...],                // every DMA, sorted by rank (1 = investigate first)
  "crew_plan": CrewPlan,
  "computed_ms": 12.3
}
```

### `QueueItem`

```jsonc
{
  "rank": 1,
  "dma_id": "DMA-GUL-014",
  "name": "Mohammadpur Beribadh",
  "centroid": [23.7563, 90.3689],                    // [lat, lon]
  "priority": 0.81,                                  // 0-1, after the confidence damper
  "priority_raw": 0.86,                              // 0-1, before it
  "factors": [                                       // the explicit ranking factors, always these four keys in this order
    {"key": "risk", "label": "Loss risk", "value": 0.95, "weight": 0.40, "contribution": 0.38, "why": "night flow +18% vs baseline, model 99%"},
    {"key": "impact", "label": "Impact", "value": 0.77, "weight": 0.25, "contribution": 0.19, "why": "42,000 people; clinic 147 m"},
    {"key": "urgency", "label": "Urgency", "value": 0.70, "weight": 0.20, "contribution": 0.14, "why": "WO-8831 SLA 36 h; pressure event ongoing"},
    {"key": "corroboration", "label": "Corroboration", "value": 0.67, "weight": 0.15, "contribution": 0.10, "why": "2 of 3 signal roles agree"}
  ],
  "confidence": 0.78,                                // 0-1, after caps
  "confidence_band": "high",                         // high >= 0.75, medium >= 0.50, low < 0.50
  "review_required": false,
  "review_reasons": [],                              // e.g. ["reports without metric support", "pressure feed stale"]
  "pattern": "physical_loss",                        // the leading hypothesis key
  "pattern_label": "Night-flow uplift + report cluster",
  "hypotheses": [                                    // alternatives considered, weights sum to 1, sorted desc
    {"key": "physical_loss", "label": "Physical loss (leak)", "weight": 0.82},
    {"key": "demand_surge", "label": "Demand surge", "weight": 0.08},
    {"key": "data_artifact", "label": "Data artifact (billing / meter)", "weight": 0.05},
    {"key": "report_driven_unverified", "label": "Reports only, unverified", "weight": 0.03},
    {"key": "normal", "label": "Nothing unusual", "weight": 0.02}
  ],
  "next_step": {"key": "acoustic_survey", "label": "Acoustic crew — verify before excavation", "crew_type": "acoustic_survey", "why": "..."},
  "rules_fired": [                                   // the policy trace, in firing order
    {"id": "F1", "name": "CORROBORATED_LOSS", "effect": "confidence +0.10; next step acoustic survey", "detail": "temporal + hydraulic + reports agree"}
  ],
  "disagreements": ["Reports suggest no water, but the hydraulic view shows only a medium dip"],
  "human_decisions": ["Whether to send CREW-N1 now or hold for the day shift", "Whether to excavate after the acoustic survey"],
  "caveats": [],
  "frozen": {"is_frozen": false, "since": null, "reason": null},   // true when a stale/offline feed froze the hydraulic term
  "roles": {                                          // the four role readings, summarised
    "temporal": {"score": 1.0, "confidence": 0.995, "status": "ok", "finding": "physical_loss_suspected", "summary": "..."},
    "hydraulic": {...}, "reports": {...}, "impact": {...}
  },
  "evidence_card": {                                  // the brief's format (problem statement §8), one line each, every number from data
    "header": "PRIORITY CASE: DMA-GUL-014 | Rank #1",
    "pattern": "Night-flow uplift + report cluster",
    "evidence": "+18% vs 28d baseline; 3 reports in 6h (1.3 independent); WO-8831 open 13d",
    "impact": "Excess loss ~37 kL/day; clinic within 400m",
    "next_step": "Acoustic crew - verify before excavation",
    "caveat": "None: all feeds live"
  },
  "crew_suggestion": {"crew_id": "CREW-N1", "crew_name": "Night Acoustic Crew 1", "job_no": 1, "reason": "..."}   // or null
}
```

Hypothesis keys: `physical_loss`, `data_artifact`, `demand_surge`, `demand_plus_loss`,
`report_driven_unverified`, `normal`.

Next-step catalogue (the only values `next_step.key` may take; the platform never acts on its own):

| key | label | crew_type |
|---|---|---|
| `remote_verify` | Verify remotely first — call reporters, check meter and SCADA history | null |
| `acoustic_survey` | Acoustic crew — verify before excavation | `acoustic_survey` |
| `pressure_survey` | Pressure survey — check zone pressure profile | `pressure_survey` |
| `meter_billing_review` | Meter / billing data review by the NRW analyst | `meter_audit` |
| `dma_boundary_review` | DMA boundary review — check valves and inter-DMA transfers | null |
| `monitor` | Monitor — no action now, re-check next cycle | null |
| `escalate` | Escalate to the zone engineer | null |

### `CrewPlan`

```jsonc
{
  "method": "Hungarian assignment (scipy.optimize.linear_sum_assignment) over crew job slots",
  "assignments": [{"crew_id": "CREW-N1", "crew_name": "...", "crew_type": "acoustic_survey", "dma_id": "DMA-GUL-014", "rank": 1, "job_no": 1, "cost": 0.2, "reason": "..."}],
  "unassigned": [{"dma_id": "DMA-JTR-002", "rank": 3, "needs": "acoustic_survey", "reason": "no acoustic crew left this shift; CREW-D1 starts 2025-12-02T02:00Z"}],
  "crews": [{"crew_id": "CREW-N1", "crew_name": "...", "crew_type": "...", "status": "available", "on_shift": true, "shift_start": "...", "shift_end": "...", "capacity": 2, "assigned": 1}],
  "excluded": [{"dma_id": "...", "reason": "review required: reports without metric support"}],
  "note": "Suggestions only. A coordinator assigns; nothing is dispatched automatically."
}
```

## Fallback ranker

Used when fusion cannot run (the temporal role is down, or fusion raises). `ranker: "fallback"`,
every item `review_required: true` with reason "fallback ranker: model unavailable",
`confidence` ≤ 0.40, priority from the work orders' `priority_hint`, SLA hours left, work-order
age and the raw count of reports in 6 h, with the same `factors` keys (values explained in `why`).
The degraded banner says which role is down.

## Corrections to match the implementation (Phase 3 integration)

- `GET /api/queue/{dma_id}` returns `{clock, policy_version, ranker, degraded, item}` (404 for a DMA not in dma_master).
- `crew_suggestion` is `{crew_id, crew_name, job_no, reason}` for assigned items and `null` otherwise. The reason an eligible item got no crew is in `crew_plan.unassigned`, an excluded one in `crew_plan.excluded`; the UI shows those reasons.
- F3 (billing artifact) sets `next_step.crew_type` to `null` for `meter_billing_review` ("no crew" per the problem statement), although the catalogue above says `meter_audit`. The crew optimizer therefore excludes it with "needs no crew".
- Fallback items have `pattern: "unassessed"`, `hypotheses: []` and `rules_fired: []`; the UI must handle that.
- `clock.basis` is the real event that set the replay clock (`store.clock()["basis"]`), not a fixed string.
- `GET /api/health` also carries `policy_version`, `ranker` (`"unavailable"` and status `degraded` if the queue cannot be built) and `global_ingest_status`. The queue is cached per (store, state version, disabled roles).
- When the store's global ingest status is not `ok` (Scenario C's feed-status file says `degraded`), `degraded.active` is true and the first note says so: the brief's "ingest degraded" banner.
- F6's caveat for flag-only metric rows names when the carried-forward values were observed (`values_observed_at`) and when the flags arrived, e.g. "values last observed 2025-12-01T00:00:00Z, flags applied 18:00 UTC"; `frozen.since` stays the earliest of the stale sensor's `last_live_at` and the flag time.
- Chaos toggles for the resilience demo: `GET /api/admin/roles` (each role with `disabled`), `POST /api/admin/roles/{name}/disable` and `/enable` (404 for an unknown role); the three calls return the role list.
- A crew-planner failure leaves the ranked queue intact: `crew_plan` is empty with a note saying suggestions are unavailable.
