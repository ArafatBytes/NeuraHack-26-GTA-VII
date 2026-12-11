# Architecture

One FastAPI process, four guarded intelligence roles, one fusion policy layer, one React console.
Chosen for clear, demonstrable behaviour over infrastructure: a failing role is contained and shown,
not hidden behind a service mesh.

## Diagram: ingest → roles → fusion → app → monitoring

```mermaid
flowchart LR
  subgraph IN[Sources]
    DP[Data_Pack<br/>CSV / JSON / GeoJSON]
    UP[Upload · REST · CLI]
    GEN[Generated history<br/>60 normal days per DMA]
  end
  subgraph ING[Ingest]
    COE[Coerce documented quirks]
    VAL[JSON-Schema validation<br/>+ DMA reference checks]
    REJ[(Rejection log<br/>PII-redacted)]
    QUA[(Quarantine<br/>ground_truth_tag)]
  end
  subgraph ST[State]
    MEM[In-memory working copy<br/>versioned]
    SB[(Supabase<br/>system of record)]
  end
  subgraph ROLES[Intelligence roles - each guarded]
    R1[1 Temporal / NRW anomaly<br/>baseline · CUSUM · pattern_v2 ensemble · anomaly_v2]
    R2[2 Hydraulic stress<br/>pressure · work orders · feed state]
    R3[3 Citizen-report NLP<br/>BN/EN/Banglish · dedup · gazetteer]
    R4[4 Impact ranker<br/>people · critical sites · SLA]
  end
  subgraph FUS[Fusion and ranking]
    POL[Fusion policy F1-F12<br/>pattern · confidence · review_required]
    RK[Ranking<br/>risk · impact · urgency · corroboration]
    FB[Fallback ranker<br/>if fusion or temporal role is down]
    CR[Crew optimizer<br/>Hungarian assignment]
  end
  API[FastAPI<br/>/api/queue · /api/intelligence · /api/health]
  subgraph UI[Operator console]
    CC[Command Center<br/>queue · 3D map · evidence drawer]
    CS[Cases<br/>owner · status · audit]
    SC[Scenarios<br/>replay A-E, B + C]
    HL[Health<br/>chaos · events · load test]
    DC[Docs]
  end
  subgraph MON[Monitoring]
    LG[JSON logs, PII redacted]
    MT["/metrics (Prometheus format)"]
    PG[Prometheus + Grafana]
    K6[k6 load test]
  end
  LLM[LLM brief EN/BN<br/>grounded, template fallback]

  DP --> COE
  UP --> COE
  GEN --> MEM
  COE --> VAL
  VAL -->|accepted| MEM
  VAL -->|rejected| REJ
  VAL -->|ground truth| QUA
  MEM <-->|write-through, reload| SB
  MEM --> R1 & R2 & R3 & R4
  R1 & R2 & R3 & R4 --> POL
  POL --> RK
  RK --> CR
  POL -. fusion error .-> FB
  RK --> API
  CR --> API
  FB --> API
  API --> CC & CS & SC & HL & DC
  API --> LG
  API --> MT --> PG
  K6 -.-> API
  RK -. evidence payload only .-> LLM -.-> CC
  QUA -. validation page only .-> API
```

The LLM reads a fixed evidence payload after ranking and never influences it. The quarantine
(`validation_truth`) is read only by the validation endpoint, after the roles have run.

## Components

| Component | File | Responsibility | Failure behaviour |
|---|---|---|---|
| Ingest | `backend/app/ingest.py` | Coerce documented quirks, validate against the organizers' own JSON Schemas, check DMA references, split ground truth off, write the rejection log | A bad row is rejected whole with every reason and logged; the batch continues. Unreadable, oversized (over 2 MB or 20,000 rows) or non-UTF-8 files are rejected as a file |
| Store | `backend/app/store.py`, `db.py` | In-memory working copy with a version counter, platform clock, Supabase write-through, reload on boot, reset | Supabase down or schema missing: serve from memory, say so in the console, retry with backoff, re-sync every 30 s until it returns |
| Features | `backend/app/features.py` | Per-DMA 28-day robust baseline (`[t-35, t-8]`, median/MAD) and 13 size-invariant change features, shared by the app and the offline generator | Fewer than 14 usable baseline days: lower confidence (rule F9), never a made-up baseline |
| Role 1, Temporal / NRW | `backend/app/roles/temporal.py` | Night flow and apparent loss against the DMA's own baseline: robust z, CUSUM, 7-day trend, signature rules, the pattern_v2 ensemble (ExtraTrees + XGBoost + spline logistic regression, calibrated, with 90% conformal sets and member disagreement in the confidence) and the anomaly_v2 detector (IsolationForest, LOF, MCD, robust z, CUSUM as percentiles). Classes: normal, physical loss suspected, billing artifact, demand surge, demand plus loss | Guard turns an exception into `status: down` for this role only. Stale or estimated rows lower its confidence |
| Role 2, Hydraulic stress | `roles/hydraulic.py` | Severity-weighted pressure events with recency decay, work-order urgency (priority, SLA, age), pressure-vs-demand consistency, sensor feed state | No sensor: scores on work orders alone and says so. Stale or offline feed: frozen at last live reading, confidence capped |
| Role 3, Citizen reports | `roles/reports.py`, `lexicon.py` | Language detection (script plus Banglish lexicon), concept canonicalisation, gazetteer geocoding (longest alias, ambiguity to review), char n-gram TF-IDF dedup, virality guard (effective independent reports) | Reports it cannot place are listed, never counted. Confidence is kept below the metric roles by design |
| Role 4, Impact | `roles/impact.py` | Population, critical sites by type and distance, volume at stake, SLA / leak age / pressure urgency | Never votes on what is wrong with a DMA; only on how much it matters |
| Role guard | `roles/__init__.py` | Runs each role on its own snapshot, records status and latency, honours operator-disabled roles | One role raising or disabled: the others still report; fusion lists the gap (F8) |
| Fusion policy | `backend/app/fusion.py` | Reliability-weighted pooling of role votes into six hypotheses, rules F1-F12 (each fired rule is listed on the item), confidence with caps, `review_required`, safe next-step catalogue, disagreements, human decisions | Hard confidence caps for stale (0.60), offline (0.45), role-down (0.60) data. Raising inside fusion switches the whole queue to the fallback ranker |
| Ranking | `fusion.py` | `priority = (0.40 risk + 0.25 impact + 0.20 urgency + 0.15 corroboration) x (0.6 + 0.4 x confidence)`; four factors shown on every row | Artifact suppression: a billing artifact does not raise loss risk |
| Fallback ranker | `fusion.py` | Priority hint, SLA hours left, work-order age, raw report count; every row `review_required`, confidence at most 0.40 | Banner names the role that is down |
| Crew optimizer | `backend/app/crews.py` | Hungarian assignment (`scipy.optimize.linear_sum_assignment`) over crew job slots: crew type must match the next step, on-shift crews only, capacity per shift | Low-confidence and review-required items get no crew; items with no feasible crew are listed as unassigned with the reason. Suggestions only |
| Validation | `backend/app/validation.py` | Scores the roles against the quarantined organizer tags, the dedup links, the language labels | Read-only; cannot influence ranking |
| Cases | `backend/app/cases.py`, `routes_cases.py` | A human opens a case from a queue item; owner, status, role-checked actions, append-only audit trail, CSV / JSON export | A forbidden action for the acting role is refused with 403 and the allowed roles; a second active case for a DMA is refused with 409 |
| Scenarios | `backend/app/scenarios.py`, `routes_scenarios.py` | Replays A-E through the same ingest path; C applies sensor feed states and a flag-only overlay; E merges the work-order update and writes its audit | A missing or invalid scenario file becomes a rejected batch; unknown ids are refused before anything changes |
| API | `backend/app/main.py` | All endpoints, including `GET /api/queue` with the ranking cached per data version and set of enabled roles | Typed 4xx for bad input; `/api/health` never makes a network call |
| Signal Atlas | `frontend/public/atlas/`, `scripts/export_atlas_snapshot.py` | Static simulator at `/atlas/`: the pipeline as Flow, Network and Directory views for the baseline, Scenarios A-E and B + C, drawn from a snapshot the real pipeline computed in memory | Static files only: it works with the API down, and its footer names the commit the snapshot came from |
| Console | `frontend/src/console/` | Command center, Data & ingest, Intelligence, Cases, Scenarios, Health, Docs | Banners for degraded ingest, memory-only storage, API unreachable |
| LLM brief | `backend/app/explain.py`, `routes_explain.py` | EN / Bangla brief from a fixed evidence payload, numeric grounding validator (Latin and Bangla digits), wording linter, cache by evidence hash | Any failure, no key, or `PROBAHO_LLM=off`: deterministic template text, labelled as such |
| Monitoring | `backend/app/logs.py`, `observability.py`, `monitoring/`, `loadtest/` | JSON event logs with PII redaction, recent events on `/api/events`, Prometheus `/metrics`, Grafana dashboards, k6 load test | Logging never raises into a request; the load-test card says "not run yet" rather than showing a number it does not have |

## Fusion in one paragraph

Each signal role turns its reading into a distribution over `physical_loss`, `data_artifact`,
`demand_surge`, `demand_plus_loss`, `report_driven_unverified`, `normal`, weighted by its own reliability
(its confidence, discounted when its data is degraded). The impact role does not vote. Weights are pooled
with a weak prior that favours "nothing unusual", then named rules adjust them. Rule IDs and effects are
the policy trace shown in the UI: F1 corroborated loss, F2 reports without SCADA, F3 billing artifact,
F4 demand surge, F5 demand plus loss, F6 stale feed, F7 offline feed, F8 role down, F9 short baseline,
F10 recovery, F11 low confidence, F12 geo-ambiguous. The policy version (`fusion-1.0`) and every role
version are in the `/api/queue` response. Exact shapes: [`QUEUE_CONTRACT.md`](QUEUE_CONTRACT.md).

## Data flow of one request: `GET /api/queue`

1. The browser calls `/api/queue` through nginx (`web` container proxies `/api` to `api:8000`).
2. The API reads the store's state version. If a ranked queue for this version (and this set of enabled
   roles) is cached, it is returned (the load-test path).
3. Otherwise the store is snapshotted under its lock into one immutable context: DMA master, metrics with
   features, reports, work orders, pressure events, sensors, crews, gazetteer, critical sites.
4. The guard runs the four roles on that snapshot; each returns one envelope per DMA
   (`score`, `confidence`, `status`, `finding`, `summary`, `evidence[]`, `caveats[]`, `details`).
5. Fusion pools the votes per DMA, fires rules F1-F12, settles confidence, picks the next safe step,
   computes the four ranking factors and sorts. If it raises, the fallback ranker answers instead.
6. The crew optimizer matches review-free items to on-shift crews of the right type.
7. The response carries the clock, `policy_version`, `model_versions`, `ranker`, degraded banner data,
   weights, items with evidence cards, and the crew plan. The Command Center draws it; nothing is sent
   anywhere.

Writes (upload, scenario replay, reset) go through ingest, bump the state version in memory, then
write through to Supabase. The queue recomputes on the next read.

## Deployment

`docker compose up --build` starts two containers: `web` (nginx serves the built SPA and proxies `/api`)
and `api` (uvicorn, health-checked on `/api/health`, restarts unless stopped). The Data_Pack is mounted
read-only. Optional profiles: `observability` (Prometheus and Grafana) and `loadtest` (k6).
