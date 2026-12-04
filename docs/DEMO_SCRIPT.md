# Demo script (5 minutes per scenario)

The judge picks Scenario **B** or **C**; if scores tie they may ask for **B and C together** on one
baseline. Everything below is click by click on the UI, with what the judge should see. The numbers are
what the platform computes on the organizers' Data_Pack (checked against `fusion.build_queue` on a clean
baseline). Times are the platform clock (2025-12-01 22:14 BST at baseline), not the wall clock.

## 0. Before the judge arrives (60 seconds)

1. `docker compose up -d` (already built). Open http://localhost:8080/api/health: `"status": "ok"`, four roles `ok`.
2. Console → **Scenarios** → **Reset to baseline** (or **Data & ingest** → **Reset to baseline**). The platform clock reads 22:14 BST.
3. Console → **Command center**. Expect:
   - #1 **DMA-GUL-014**, suspected physical loss, confidence **high (0.85)**, rule F1, next step "Acoustic crew: verify before excavation";
   - #2 **DMA-MDP-007**, demand surge plus loss, **medium (0.70)**, rules F5 and F1;
   - #3 **DMA-JTR-002**, low confidence (0.36), **review required**, next step "Verify remotely first";
   - **Crew plan**: CREW-N1 (Night Acoustic Crew 1, the only free on-shift crew of the right type) suggested for GUL-014 and MDP-007, job 1 and 2 of 2; no degraded banner.

Opening line: "Probaho recommends; people decide. Nothing here dispatches a crew, touches a valve or changes a bill."

## 1. Scenario B: report flood, metrics stable (5 min)

Story: ten reports arrive for DMA-DHN-003 in 18 minutes, most from social media, many repeating one post.
Its metrics did not move. A weak system sends a crew; ours verifies first.

| # | Click / do | What the judge should see |
|---|---|---|
| 1 | **Scenarios** → **Replay B** | The result lists the batches: 10 citizen reports accepted, then 1 metric row accepted as an **intraday check** at 18:00Z (it does not replace the day's row). The before / after table shows DHN-003's change |
| 2 | **Intelligence** → **DMA-DHN-003**, Citizen-report NLP | "10 citizen reports ... about **2.9 effective independent reports**". Caveats: 8 of 10 are social posts, 4 repeat one text; 4 marked by the source as duplicates, counted 0; RPT-B-0006 is ambiguous, counted at half weight. Reports without a DMA hint are placed by landmark through the gazetteer |
| 3 | **Command center** → **DMA-DHN-003** | Rank **#4** (below GUL-014, MDP-007, JTR-002), pattern "Reports only, unverified", confidence **low (0.41)**, **review required**, next step **"Verify remotely first: call reporters, check meter and SCADA history"**. The factor bar shows risk, impact, urgency, corroboration |
| 4 | Click the row → evidence drawer → **Policy trace** | **F2 REPORTS_WITHOUT_SCADA**: "verification first; hydraulic confidence lowered; review required", then **F11 LOW_CONFIDENCE** |
| 5 | **Where signals disagree** and **Alternatives considered** | "Reports point at a problem (10 reports, 2.9 independent) but flow metrics are within baseline (night flow +0%)". Weights: reports only 0.55, nothing unusual 0.41, data artifact 0.02 |
| 6 | **Crew suggestion** and **What a human still decides** | No crew, with the reason (reports without metric support; confidence below 50%). Human decisions: a local outage the daily metrics cannot see? wait for the next metric cycle? who checks meter and SCADA history and calls the reporters? send a crew once the remote check supports a loss? |
| 7 | Scroll to **Crew plan** | DHN-003 under **Held back from crew planning** with that reason; CREW-N1 still suggested for GUL-014 and MDP-007 |
| 8 | Drawer → **Open case** (acting as Coordinator; tick that the review-required item was reviewed) → **Cases** → assign to the NRW analyst | Owner, status and next step visible; the audit timeline records who did what and when |

Say: "Ten reports did not become ten alarms. They became about three independent observations, and because
the metrics are flat and the sensor is live, the policy sends someone to check by phone, not a crew to dig."

## 2. Scenario C: stale pressure feed (5 min)

Story: the pressure sensor in DMA-GUL-014 stopped updating at 14:32Z, DMA-MDP-007's sensor has been
offline since 10:05Z, DMA-DHN-003's is live. The platform must admit what it does not know.

| # | Click / do | What the judge should see |
|---|---|---|
| 1 | **Scenarios** → **Replay C** | Feed table: SNS-GUL-14A stale (last live 14:32Z), SNS-MDP-07B offline (10:05Z), SNS-DHN-03 live; global ingest **degraded** |
| 2 | **Command center** | **Degraded mode** banner naming both feeds: "confidence is capped at 0.60" (GUL-014) and "capped at 0.45; review is required" (MDP-007) |
| 3 | Look at the top of the queue | **GUL-014**: confidence drops from 0.85 to **0.37 (low)**, **review required**, rank marked **frozen since 14:32Z**. **MDP-007**: from 0.70 to **0.37 (low)**, review required, frozen since 10:05Z. **DHN-003**: unaffected |
| 4 | Click GUL-014 → **Policy trace** | **F6 STALE_FEED**: "confidence capped at 0.60; hydraulic term frozen at the last live reading", then F1 and **F11** (below 0.50, verify remotely first) |
| 5 | Click MDP-007 → **Policy trace** | **F6** and **F7 OFFLINE_FEED**: "confidence capped at 0.45; review required" |
| 6 | **The four role readings** | The hydraulic reading is held at the last **live** values with their **original** observation time; the overlay time is only when the flags were applied |
| 7 | **Crew plan** | **No crew suggested at all**: both former top items now need review, so CREW-N1 is left for the coordinator to decide. Each is listed under Held back with its reason |

Say: "No item shows high confidence on stale data. The platform keeps the last live readings, labels them
with when they were true, and asks a person to look before anyone is sent."

## 3. B + C together (tie-break, 3 min)

1. **Reset to baseline.**
2. **Scenarios** → **Replay B + C together** (or Replay B then Replay C; either order gives the same state).
3. Command center: DHN-003 verification-first with no crew (F2, F11), GUL-014 stale (F6), MDP-007 offline (F6, F7), the degraded banner is up, every top item is low confidence and review-required, and no crew is suggested.
4. Open the drawer for DHN-003 and for GUL-014 in turn to show the two different traces.

## 4. Resilience demonstrations (2 min each, pick one or two)

| Demo | Click | What the judge should see |
|---|---|---|
| **Model down, fallback ranker** | **Health** → **Take a role offline** → temporal | Banner "Degraded mode: fallback ranker in use"; every row **review required**, confidence 0.30, pattern "unassessed", order by work-order priority, SLA, work-order age and raw report count; no crew suggested. Switch it back on: normal ranking returns |
| **One signal role down** | **Health** → take hydraulic, reports or impact offline | Fusion carries on with the other roles; **F8 ROLE_DOWN** in each trace, confidence capped at 0.60, the gap listed, every row **review required** (a missing role can hide a disagreement), so no crew is suggested |
| **Database outage** | **Health** → **Simulate a database outage** (`POST /api/admin/chaos/db`) | Database pill turns amber; the console keeps ranking from memory and says writes are not persisted; switching back reconnects and syncs. Without Supabase configured the page says the platform is already memory-only |
| **Invalid ingest** | **Data & ingest** → run the organizers' invalid file | 6 of 6 rows rejected, each with its code (`out_of_range`, `bad_timestamp`, `unknown_dma`, `unknown_value`, `wrong_type`, `missing_field`) and a PII-redacted preview; nothing reached the platform |
| **LLM down** | Start the API with `PROBAHO_LLM=off` or no OpenRouter key | The brief in the drawer is the deterministic template, labelled as such; ranking is unchanged |

## 5. Where the evidence for the rubric is on screen

| Rubric item | Where |
|---|---|
| Three or more roles, all moving rank | **Intelligence** (8 DMAs by 4 roles), Command center drawer → **The four role readings** |
| Fusion handles conflict, emits confidence and `review_required` | Drawer → **Policy trace**, **Where signals disagree**, **Alternatives considered** |
| Validation approach | **Intelligence** → Validation: organizer-tagged rows scored (with the small-sample warning), pattern model on held-out synthetic DMAs, duplicate detection, language labels |
| Ingest and rejection log | **Data & ingest** |
| Case ownership and audit | **Cases** |
| Resilience | Section 4 above, **Health** |
| Load test | **Health** → load-test card (k6 against `/api/queue`: p50, p95, error rate); method in `README.md` and `loadtest/README.md` |
| Observability | **Health** → event log and request metrics; `/metrics`; Grafana with `--profile observability` |
| Architecture, data note, responsible design | **Docs** |

## 6. If something goes wrong

- A page is empty: check http://localhost:8080/api/health. If `status` is `degraded`, the database is the reason; the console still works from memory.
- State looks odd after rehearsal: **Reset to baseline** and replay.
- Wi-Fi drops: fonts are self-hosted and the 3D map needs no tiles; only the AI brief needs the network, and it falls back to a template.
