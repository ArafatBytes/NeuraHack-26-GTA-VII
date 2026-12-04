# Phase 3 walkthrough: fusion, ranking, crews and the Command Center

What was built:
- **A fusion policy** (`backend/app/fusion.py`, policy `fusion-1.0`, rules F1–F12). It turns the
  four role readings into one ranked queue. Each item carries four explicit factors, a
  confidence, the hypotheses considered, the rules that fired, disagreements, caveats, what a
  human still decides, and the brief's evidence card.
- **A fallback ranker** for when the model role is down.
- **A crew optimizer** (`backend/app/crews.py`, Hungarian assignment) that suggests crews and
  never dispatches.
- **The Command Center** at `/app/command`: the console's first page, with a 3D map of the
  queue.
- **A stronger pattern model:** the temporal role is now `pattern_v2`, a calibrated
  three-model ensemble chosen in a model tournament.

The walkthrough takes about 20 minutes.

**You need:**
- Docker Desktop, a fresh pull of `main`, and Chrome or Edge.
- Start with `docker compose up --build -d`.
- Open http://localhost:8080/app/ingest and press **Reset to baseline**, so you start from the
  same data as this script.

All times are UTC unless they say BST. The platform clock is 2025-12-01 22:14 BST.

---

## 1. API

Open http://localhost:8080/api/health

| Expect | |
|---|---|
| `"version": "0.4.0"`, `"phase": 3` | ☐ |
| `"policy_version": "fusion-1.0"`, `"ranker": "fusion"`, `"global_ingest_status": "ok"` | ☐ |
| `"roles"`: temporal shows `"version": "2.0.0"`, and all four show `"status": "ok"` | ☐ |

Open http://localhost:8080/api/queue

| Expect | |
|---|---|
| Top-level keys `clock`, `policy_version`, `model_versions`, `ranker`, `degraded`, `weights`, `items`, `crew_plan`, `computed_ms` | ☐ |
| `weights` = risk 0.40, impact 0.25, urgency 0.20, corroboration 0.15 | ☐ |
| `degraded.active` is `false` and `items` has 8 entries, ranks 1–8 | ☐ |

The full shape is in `docs/QUEUE_CONTRACT.md`.

## 2. The ranked queue (baseline)

Console → **Command center** (http://localhost:8080/app/command). It is the first tab.

| Rank | DMA | Priority | Confidence | Pattern | Next step | Rules | |
|---|---|---|---|---|---|---|---|
| 1 | DMA-GUL-014 | 0.79 | 85% high | physical loss | Acoustic crew: verify before excavation | F1 | ☐ |
| 2 | DMA-MDP-007 | 0.62 | 70% medium | demand plus loss | Acoustic crew: verify before excavation | F5, F1 | ☐ |
| 3 | DMA-JTR-002 | 0.30 | 36% low, **needs review** | normal | Verify remotely first | F11 | ☐ |
| 4–8 | DHN-003, MDP-019, UTT-011, BRD-005, MOT-012 | 0.10 → 0.02 | 70% medium | normal | Monitor | — | ☐ |

Header tiles: **1** item needs review, **2** crew suggestions, **2 of 5** crews on shift. ☐

The line under the title reads "8 DMAs · computed in … ms · clock basis: …" and names the real
event that set the clock. ☐

**Cards / Table** switch: both views show the same order. The table has the four factor
columns. ☐

## 3. The 3D map

Next to the queue (above it on a phone) is a 3D map of the eight DMAs. Column height and colour
follow priority.

| Expect | |
|---|---|
| DMA-GUL-014 is selected at the start and highlighted | ☐ |
| Clicking another DMA on the map selects it in the list and opens its detail below | ☐ |
| Drag rotates the map, scroll zooms; it works in light and dark theme | ☐ |

## 4. One case in full (DMA-GUL-014)

Select rank #1. The detail panel shows these sections:

| Section | Expect | |
|---|---|---|
| **Priority case** | The brief's card. Header "PRIORITY CASE: DMA-GUL-014 \| Rank #1". Pattern "Night-flow uplift + pressure dip + report cluster". Evidence "Night flow +18% vs 28d baseline; PE-4401 medium dip 142 kPa ongoing; 3 reports in 6h (1.3 independent); WO-8831 open 13d". Impact "Excess loss ~37 kL/day; clinic 147 m, school 240 m". Next step "Acoustic crew - verify before excavation". Caveat "None: all feeds live" | ☐ |
| **Policy trace** | F1 CORROBORATED_LOSS, "confidence +0.10; next step acoustic survey", with the detail naming the +18%, the 3 reports, PE-4401 and WO-8831 | ☐ |
| **Alternatives considered** | Physical loss 84%, nothing unusual 14%, then four small alternatives | ☐ |
| **What a human still decides** | "Whether to dispatch an acoustic crew now or hold for the next shift" and "Whether to excavate after the acoustic survey; nothing is excavated before it" | ☐ |
| **Factor breakdown** | risk 0.85 × 0.40 = 0.34, impact 0.65 × 0.25 = 0.16, urgency 0.95 × 0.20 = 0.19, corroboration 1.00 × 0.15 = 0.15. Priority = sum × (0.6 + 0.4 × confidence) | ☐ |
| **Crew suggestion** | CREW-N1 Night Acoustic Crew 1, job 1. Reason "priority 0.79, rank #1; crew type acoustic_survey matches the next step; base zone GUL matches GUL; job 1 of 2" | ☐ |
| **The four role readings** | temporal physical loss suspected; hydraulic pressure and backlog; reports report cluster; impact high impact | ☐ |

Select **DMA-MDP-007**. The evidence reads "Night flow +55% vs 28d baseline; inflow +37%: ~23%
demand, ~77% loss; …" (rule F5 splits the extra water between demand and loss). Impact is
"Excess loss ~150 kL/day; school 129 m". ☐

Select **DMA-JTR-002**. It shows "needs review", reason "confidence 36% is below 50%". The next
step is remote verification, and the caveat is "No pressure sensor in this DMA". ☐

## 5. Crew plan

Scroll to **Who could go where** (or click the "crew suggestions" tile).

| Expect | |
|---|---|
| Method: Hungarian assignment (scipy `linear_sum_assignment`) over crew job slots | ☐ |
| CREW-N1 gets DMA-GUL-014 (job 1) and DMA-MDP-007 (job 2); it is now at 2 of 2 | ☐ |
| CREW-N2 is busy; CREW-D1, D2 and D3 are off shift | ☐ |
| Excluded: DMA-JTR-002 "review required: confidence 36% is below 50%", and the monitor-only DMAs "next step 'monitor' needs no crew" | ☐ |
| Note: suggestions only; a coordinator assigns and nothing is dispatched automatically | ☐ |

## 6. Resilience: take a role down

Run these in PowerShell. The Phase 7 Health page will have buttons for them.

```powershell
Invoke-RestMethod -Method Post http://localhost:8080/api/admin/roles/temporal/disable
```

Reload the Command Center.

| Expect | |
|---|---|
| Red banner "Degraded mode: fallback ranker in use", which says the temporal role is down | ☐ |
| All 8 items need review, and confidence is capped (GUL-014 is still first, at 30%) | ☐ |
| Items show pattern "unassessed" and no rules; the order comes from work orders, SLA and raw report counts | ☐ |

```powershell
Invoke-RestMethod -Method Post http://localhost:8080/api/admin/roles/temporal/enable
Invoke-RestMethod -Method Post http://localhost:8080/api/admin/roles/reports/disable
```

| Expect | |
|---|---|
| Banner "Degraded mode: an intelligence role is down" with a "reports role down" pill; the ranker stays `fusion` | ☐ |
| Every DMA fires **F8** (a role is down): GUL-014 and MDP-007 fall to 60% confidence, every row is **review required** ("reports role down: its reading, and any disagreement it would raise, is missing") and no crew is suggested | ☐ |

```powershell
Invoke-RestMethod -Method Post http://localhost:8080/api/admin/roles/reports/enable
```

The banner disappears and the baseline order returns. ☐

Unknown role names give a 404:
`Invoke-RestMethod -Method Post http://localhost:8080/api/admin/roles/nope/disable` ☐

## 7. Landing page

Open http://localhost:8080/

The priority preview shows the live rank #1 (DMA-GUL-014) with the same evidence-card lines and
confidence as the Command Center. The Bangla version is built from the same numbers. ☐

## 8. The new pattern model (Intelligence page)

Console → **Intelligence**.

| Expect | |
|---|---|
| Temporal card: version 2.0.0; for GUL-014 a "90% set" (conformal prediction set) and the member spread | ☐ |
| Validation: model `pattern_v2`, configuration `vote_eq:top3`, members `ens_ctx_et`, `ens_ctx_xgb_z`, `ens_ctx_logreg`, temperature 0.8712 | ☐ |
| Shifted-data macro-F1 shown with "was … with pattern_v1" for comparison | ☐ |
| Organizer-tagged rows: **4 of 5** called correctly; "The 90% conformal set contains the tag in 5 of 5" | ☐ |
| The miss is DMA-MDP-007, 29 Nov, `heat_demand_surge`. The model says normal, with "90% set: normal, demand surge". Metered and inflow were both only +7% that day | ☐ |

Why the trade-off is worth it, measured on the team's held-out, distribution-shifted corpus
(seed 7, never used for training or selection):

| | pattern_v1 | pattern_v2 |
|---|---|---|
| macro-F1 | 0.808 | 0.877 |
| false-alarm rate on normal days | 2.42% | 0.37% |

Calibration error (ECE) is 0.009. The 90% sets cover 95.3% with an average size of 1.03.
Details are in `backend/train/LEADERBOARD.md`.

## 9. Tests

```powershell
docker compose run --rm -e SUPABASE_URL= api pytest -q
```

Expect **113 passed**. The new tests cover fusion rules and caps, the fallback ranker, crew
assignment and capacity, the queue contract, caching, chaos toggles, failure isolation, and
validation set coverage. ☐
