# Phase 5 walkthrough: scenario replay A–E, B + C, degraded mode

What was built:
- **Replay of the organizers' five scenario folders** through the normal ingest path
  (`backend/app/scenarios.py`). Nothing is special-cased.
- **The Scenarios page:** before/after tables, the feed-status table and the work-order audit.
- **A CLI:** `docker compose exec api python -m app.cli scenario B C`.
- **Endpoints:** `GET /api/scenarios`, `POST /api/scenarios/replay` (`{"ids": ["B","C"]}`) and
  `GET /api/scenarios/state`.

The walkthrough takes about 20 minutes. Press **Reset to baseline** before each scenario.

All numbers below were measured on this build (pattern_v2, policy fusion-1.0).

## Baseline

Command center: #1 GUL-014 (0.85 high, F1), #2 MDP-007 (0.70 medium, F5 + F1), #3 JTR-002
(0.36, needs review). CREW-N1 gets GUL-014 then MDP-007. ☐

## B: report flood, metrics stable

**Scenarios** → **Replay B**.

| Expect | |
|---|---|
| 10 citizen reports accepted, plus 1 metric row as an intraday check at 18:00Z (it does not replace the day's row) | ☐ |
| DMA-DHN-003: rank **#4**, pattern "Reports only, unverified", confidence **0.41 low**, **review required**, next step remote verification, rules **F2 + F11** | ☐ |
| Disagreement: "Reports point at a problem (10 reports, 2.9 independent) but flow metrics are within baseline (night flow +0%)" | ☐ |
| No crew for DHN-003; GUL-014 and MDP-007 keep CREW-N1 | ☐ |

## C: stale and offline pressure feeds

**Reset**, then **Replay C**.

| Expect | |
|---|---|
| Feed table: SNS-GUL-14A stale (last live 14:32Z), SNS-MDP-07B offline (10:05Z), SNS-DHN-03 live; global ingest **degraded** | ☐ |
| Command center: amber **Degraded mode** banner, first note "Ingest status reported by the pressure feed-status file: degraded…" | ☐ |
| GUL-014: confidence **0.37 low**, review required, "frozen since 14:32 UTC", rules F6, F1, F11 | ☐ |
| MDP-007: **0.37 low**, review required, frozen since 10:05Z, rules F6, **F7**, F5, F1, F11 | ☐ |
| DHN-003 unaffected; **no crew suggested at all** (both top items need review) | ☐ |
| `/api/health` → `"global_ingest_status": "degraded"` | ☐ |

## B + C together (tie-break)

**Reset**, then **Replay B + C together**. DHN-003 is verification-first (F2, F11), GUL-014 is
stale (F6), MDP-007 is offline (F6, F7), the banner is up and no crew is suggested. Replaying C
then B gives the same queue. ☐

## A: billing artifact

**Reset**, then **Replay A**. JTR-002 becomes **data artifact** (rule F3), confidence 0.59,
next step **meter / billing review**, with no crew ("612 kL metered while inflow barely
moves"). ☐

## D: demand surge on top of a leak

**Reset**, then **Replay D**.

| Expect | |
|---|---|
| The clock moves to 2025-12-03 06:00 BST | ☐ |
| MDP-007 is read as **demand plus loss** (F5 splits the extra water between demand and loss) | ☐ |
| No crew is suggested. The crew plan says why: "no acoustic_survey crew free now; CREW-D1 starts 2025-12-03T02:00:00Z" (the day shift starts at 08:00 BST) | ☐ |

## E: repair closes the work order

**Reset**, then **Replay E**.

| Expect | |
|---|---|
| WO-8831 closed; the work-order audit shows the change and the crew's note | ☐ |
| GUL-014 drops from #1 to **#3**, with rule **F10** (recovering after repair), next step monitor | ☐ |
| MDP-007 becomes #1 | ☐ |
| A case linked to WO-8831 is resolved (Phase 4) | ☐ |

## Bad input

`POST /api/scenarios/replay` with an unknown id (`{"ids":["Z"]}`) or an empty list returns 422
and changes nothing. The CLI `scenario Z` exits with code 2. ☐

Tests: `pytest -q tests/test_scenarios.py` → all pass. ☐

Note: sensors, the global ingest status and the work-order audit are kept in memory only.
After an API restart, replay C (and E) again.
