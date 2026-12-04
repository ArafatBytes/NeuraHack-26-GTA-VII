# Ingest — how data enters Probaho

Everything the platform knows enters through one pipeline, whether it comes from the Data_Pack
at boot, a file dropped into the console, the CLI, or an API call. This page documents that
pipeline: entry points, the rules a row must pass, how the organizers' known data quirks are
handled, what we add to their schemas, and where the data is stored.

Code: `backend/app/ingest.py` (rules), `backend/app/store.py` (state, Supabase, clock),
`backend/app/main.py` (API), `backend/app/cli.py` (CLI). Tests: `backend/tests/test_ingest.py`.

## Entry points

| Way in | How | Notes |
|---|---|---|
| Boot | automatic on `docker compose up` | Loads Supabase if it holds data; otherwise the Data_Pack baseline below |
| Console | http://localhost:8080/app/ingest → "Ingest a file" | CSV, JSON or GeoJSON, entity auto-detected or chosen |
| API | `POST /api/ingest/upload` (multipart: `file`, `entity=auto\|<entity>`) | Returns accepted / rejected / warnings / reasons |
| Organizer test files | `POST /api/ingest/samples/invalid`, `POST /api/ingest/samples/holdout` | Buttons in the console |
| CLI | `docker compose exec api python -m app.cli ingest /data/pack/samples/invalid_ingest.csv` | Talks to the running API; also `sample`, `summary`, `rejections`, `reset` |
| Reset | `POST /api/admin/reset` or the console button | Empties every table and reloads the baseline |

Baseline load order (references first): `dma_master.csv` → generated `live_history.csv` →
`dma_metrics.csv` → `citizen_reports.csv` → `work_orders.csv` → `pressure_events.csv` →
`critical_sites.csv` → `crews.csv` → `landmark_gazetteer.csv` → `dma_boundaries.geojson` →
generated squares for the six DMAs without a polygon.

## The four steps every row passes

1. **Coerce** the documented CSV quirks, guided by each field's type in the organizers' schema:

   | Quirk (problem statement §12, Data_Pack README) | Coercion |
   |---|---|
   | `data_quality_flags` is a string in CSV, an array in the schema | split on `\|` into an array |
   | `assignee_role` written as the literal string `null` | `null`, only where the schema allows null |
   | Empty CSV cells | `null` where the schema allows null, otherwise absent (so a required field fails) |
   | Numbers arrive as text | parsed to numbers; text that is not a number is left as text so validation names it |
   | Empty `ts_end` in pressure events | `null` = the event is still ongoing |
   | Timestamps with offsets | normalised to UTC `YYYY-MM-DDTHH:MM:SSZ` |

2. **Validate** against the organizers' own schema file (`Data_Pack/schemas/*.schema.json`,
   JSON Schema 2020-12). Timestamps must be real RFC 3339 times carrying a timezone.
3. **Check references**: the row's `dma_id` must exist in `dma_master`. A citizen report's
   `dma_id_hint` that is not a known DMA is cleared with a warning (the report is kept and will
   be matched by landmark) rather than rejected.
4. **Split** the accepted row: `ground_truth_tag` (and the holdout's `notes_for_team_validation`)
   move to a validation-only store that no ranking code reads; lineage fields are added;
   plausibility warnings are recorded.

A row is accepted whole or rejected whole, with every reason. Rejected rows are logged as JSON
on stdout (`event: ingest.reject`), kept in the rejection log, and shown in the console with a
PII-redacted preview (phone numbers, e-mail addresses and long digit runs are masked).

### Rejection codes

| Code | Meaning | Example from `invalid_ingest.csv` |
|---|---|---|
| `out_of_range` | below a schema minimum | `metered_consumption_kl = -50.0` (row 2) |
| `bad_timestamp` | not an RFC 3339 time with a timezone | `not-a-timestamp` (row 3) |
| `unknown_dma` | DMA not in `dma_master` | `DMA-XXX-999` (row 4) |
| `unknown_value` | value outside the schema's enum | flag `unknown_flag` (row 5) |
| `wrong_type` | text where a number is required | `abc` (row 6) |
| `missing_field` | required field empty or absent | empty `dma_id` (row 7) |
| `bad_format`, `too_long`, `bad_geometry`, `unreadable_file` | pattern mismatch, text over 2,000 characters, bad GeoJSON ring, file not UTF-8 / not parseable / over 2 MB / over 20,000 rows | |

### Warnings (row accepted)

| Code | When |
|---|---|
| `implausible_night_flow` | `night_flow_kl_h × 24 ≥ inflow_kl`; the Data_Pack README says night flow stays below average hourly inflow |
| `unknown_dma_hint` | a report's `dma_id_hint` is not a known DMA |
| `duplicate_key` | the same key appears twice in one file; the later row wins |
| `ignored_columns` | columns that are not in the schema |

## What we add to the organizers' schemas

Every accepted row gains `source` (`starter`, `generated_v1`, `holdout`, `upload`,
`sample_test`, later `scenario_*`) and `batch_id`. Uploaded files cannot set these.

| Entity | Added fields |
|---|---|
| `dma_metrics` | `obs_kind` (`daily` for rows at 00:00Z; `intraday_check` for point-in-time rows such as Scenario B's 18:00Z overlay; `flag_overlay` reserved for Scenario C), `is_generated`, `values_observed_at`, `flags_applied_at`. The key is `(dma_id, ts, obs_kind)`, so an intraday check never overwrites the day's row |
| `dma_boundaries` | `generated` — `true` for the six 0.005° squares drawn around centroids, `false` for the two supplied polygons |
| new | `validation_truth`, `ingest_batches`, `ingest_rejections` |

## Holdout self-test

`holdout_injection.csv` carries only `dma_id`, `ts`, `night_flow_kl_h` and validation notes,
so its rows would fail the `dma_metrics` schema as they are. The self-test completes each row
from the DMA's last known row (`metered_consumption_kl`, `inflow_kl`), flags it `estimated`,
and ingests it with `source = holdout`. Its two ground-truth tags (`physical_leak_onset` for
DMA-BRD-005, `ok` for DMA-UTT-011) go to the validation-only store, to be scored against the
intelligence roles in Phase 2. Reset removes the rows.

## Platform clock

The Data_Pack is dated late 2025 and is replayed, so "now" is not the wall clock. The platform
clock is the latest event timestamp ingested: metric `ts`, report `ts`, pressure `ts_start` /
`ts_end`, work order `opened_at` / `closed_at`. Crew shift times are schedules, not events.
At baseline it is **2025-12-01 16:14 UTC (22:14 BST)**, set by citizen report RPT-1003. Ages,
SLAs and feed staleness in later phases are measured against it.

## Storage

Supabase is the system of record when `supabase/schema.sql` has been run once in its SQL
editor. Then boot loads from Supabase, every batch is written through, and Reset empties the
tables through `probaho_reset()`. RLS is on with no policies, so only the service-role key
(server-side) can read or write.

When Supabase is unreachable or its tables are missing, the platform seeds itself from the
Data_Pack and serves from memory. The console says so in a banner. A background check every
30 s notices when Supabase becomes usable and pushes everything held in memory; the
"Reconnect" button does the same at once.
