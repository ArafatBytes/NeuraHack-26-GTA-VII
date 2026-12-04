# Phase 1 walkthrough — data ingest and the Ingest Monitor

What was built: every Data_Pack source loads through one validator built on the organizers'
own schemas; bad rows are rejected with reasons and logged; ground truth is quarantined; the
metric history is extended with 60 labelled generated days per DMA; a platform clock follows
the replayed data; Supabase persistence with a memory-only fallback; and the console's first
page, **Data & ingest**. About 25 minutes.

**You need:** Docker Desktop, a terminal in the repository root, Chrome or Edge, and the
repository's `.env` (Supabase keys). Start from a fresh pull of `main`.

All times below are UTC unless they say BST (UTC+6).

---

## 0. Landing page: every figure is live

Open http://localhost:8080 (fresh baseline: press Reset to baseline in the console first if
anything was ingested).

| Expect | |
|---|---|
| Hero: tags on two DMAs only, `DMA-GUL-014 · night flow +18% vs own baseline` (amber) and `DMA-MDP-007 · night flow +55% vs own baseline` (red). Hovering a blue DMA beacon shows a fact from its own data, e.g. DMA-DHN-003 "billing_batch flag on 30 Nov", DMA-JTR-002 "suspected-leak work order WO-9155 open", DMA-UTT-011 "38,000 people · 15.1 km of pipe" | ☐ |
| Stats under the hero: `8` DMAs and `5` scenarios (read from the API; `—` if the API is down) | ☐ |
| Section 01 cards: Night-flow drift **+18%** with "baseline 18.24", footer "apparent loss 35 → 72 kL/day over the same 4 days"; Pressure events **128 kPa**, "3 events on file", footer "PE-4401 in GUL-014 has no end time: still ongoing"; Ageing work orders **13 days** (WO-8831), bars 36 / 48 / 72 / 120 h, footer "1 crew available now, CREW-N1"; Citizen reports **3 → 2** with RPT-1001, RPT-1002 and RPT-1003 (dashed, "duplicate of RPT-1001") | ☐ |
| Caption under the cards: "Every figure on these cards is fetched live from the running API…" | ☐ |
| Section 03 card: label "Live from the API · 2025-12-01 22:14 BST"; NIGHT FLOW **21.5 kL/h**, baseline 18.24; rows Pattern "Night-flow uplift + report cluster", Evidence "+18% vs 28-day baseline · 3 reports in 6 h (2 after explicit duplicates) · WO-8831 open 13 d", Impact "Apparent loss 42–72 kL/day · clinic 147 m from the DMA centre", Crew free now "CREW-N1 · Night Acoustic Crew 1 (acoustic survey, up to 2 jobs)", Pressure feed "live · SNS-GUL-14A · PE-4401 ongoing at 142 kPa". No confidence label anywhere | ☐ |
| Click **Simulate stale** | Pressure feed row turns amber: "Simulated stale feed: rule F6 caps confidence at 0.60, freezes the rank and shows the last live time." | ☐ |
| Click **বাংলা** | A Bangla paragraph with Bangla digits: ৬ ঘণ্টায় ৩টি অভিযোগ, ১টি পুনরাবৃত্তি, ১৮% বেশি, and (while simulating) the amber sentence about the stale sensor | ☐ |
| After replaying the holdout self-test (section 8) and reloading the landing page | The numbers follow the data (e.g. the clock in the card label moves to 2 Dec 06:00 BST) | ☐ |

## 1. Start and check health

```bash
docker compose up --build -d
```

Open http://localhost:8080/api/health

| Expect | |
|---|---|
| `"version": "0.2.0"`, `"phase": 1` | ☐ |
| `"ingest"`: `"accepted": 543`, `"rejected_rows": 0`, `"source_types": 9`, `"generated_metric_rows": 480`, `"starter_metric_rows": 17`, `"ground_truth_quarantined": 5` | ☐ |
| `"clock"`: `"now": "2025-12-01T16:14:00Z"`, `"local": "2025-12-01 22:14 BST (UTC+6)"`, basis `RPT-1003 · citizen_reports.ts` | ☐ |
| `"db"."status"` is `schema_missing` if nobody has run `supabase/schema.sql` yet (then `"status": "degraded"`), or `connected` if it has been run (then `"status": "ok"`) | ☐ |

## 2. Open the console

Open http://localhost:8080 and click **Open console** (top-right of the navbar).

| Expect | |
|---|---|
| The address becomes `/app/ingest`; the page title reads "Every row, checked against the organizers' schemas." | ☐ |
| Top bar: Probaho logo · **Data & ingest** tab (highlighted) · a pill `PLATFORM 2025-12-01 22:14 BST` · a database pill · `API v0.2.0` with a green dot · theme button | ☐ |
| Hovering the PLATFORM pill explains it is the latest ingested event, not the wall clock | ☐ |
| Database pill reads **Supabase: schema missing** (amber) and an amber banner explains the platform runs from memory and how to fix it — or, if the schema is installed, **Supabase synced** (green) and no banner | ☐ |
| Reloading the page at `/app/ingest` directly works (no 404); the browser Back button returns to the landing page | ☐ |

## 3. Headline figures (fresh baseline)

If anything was ingested earlier, press **Reset to baseline** first and confirm.

| Tile | Expect | |
|---|---|---|
| Rows accepted | **543**, "11 batches read" | ☐ |
| Rows rejected | **0**, "none since the last reset" | ☐ |
| Source types live | **9 / 9**, "the brief asks for at least 2" | ☐ |
| Generated history | **480**, "60 days × 8 DMAs, labelled generated_v1" | ☐ |
| Ground truth quarantined | **5** | ☐ |
| Platform clock | **22:14**, "BST, 1 Dec 2025 · from RPT-1003" | ☐ |

## 4. Source types

Nine cards, each with a coloured icon, the schema file it is checked against, a row count and a
thin bar split by source (blue = organizer data, orange = generated, green = tests & uploads).

| Card | Rows | Bar / legend | |
|---|---|---|---|
| DMA master | 8 | all organizer | ☐ |
| DMA metrics | 497 | Organizer starter files 17, Generated (generated_v1) 480 | ☐ |
| Citizen reports | 5 | organizer | ☐ |
| Work orders | 4 | organizer | ☐ |
| Pressure events | 3 | organizer | ☐ |
| Critical sites | 5 | organizer | ☐ |
| Crews | 5 | organizer | ☐ |
| Landmark gazetteer | 8 | organizer | ☐ |
| DMA boundaries | 8 | Organizer starter files 2, Generated 6; schema reads "GeoJSON (checked in code)" | ☐ |

## 5. History explorer

| Do | Expect | |
|---|---|---|
| Look at the default view (DMA-GUL-014, Night flow) | An orange line for 29 Sep – 27 Nov hovering around 18 kL/h, then a blue line with dots rising 18.2 → 19.1 → 19.8 → 21.5; a hairline labelled "organizer rows from 28 Nov →"; legend: Organizer data, Generated history | ☐ |
| Hover the last blue dot | Tooltip: **21.5 kL/h**, "1 Dec 2025", "Organizer starter files", "flags: ok" | ☐ |
| Click the chart, then press ← and → | The crosshair and tooltip step through the rows | ☐ |
| Pick **DMA-DHN-003**, then **Apparent loss** | The line sits near +10 kL/day, drops to about **−129** on 30 Nov with an amber ring labelled **billing_batch**, and recovers on 1 Dec. This is the billing-artifact signature: consumption up, inflow flat | ☐ |
| Pick **DMA-MDP-007**, **Night flow** | Generated history near 15.0, then organizer rows 15.0 → 15.2 → 22.8 → 23.4 | ☐ |
| Click **Show table** | The same rows as a table, newest first, with flags and source; **Show chart** returns | ☐ |
| Under the metric tabs, the right side shows e.g. `4 organizer · 60 generated` | Counts match the chosen DMA (the five single-day DMAs show `1 organizer · 60 generated`) | ☐ |

Cross-check against the files: `Data_Pack/Data_Pack/samples/dma_metrics.csv` (DHN-003 30 Nov:
inflow 391.5, metered 520.8 → −129.3) and `backend/app/data/live_history.csv` (60 rows per DMA). ☐

## 6. Rejecting bad rows (the organizers' invalid_ingest.csv)

| Do | Expect | |
|---|---|---|
| Click **Replay invalid_ingest.csv** | Green message: "invalid_ingest.csv: 6 of 6 rows rejected and logged, 0 accepted." | ☐ |
| Tiles | Rows rejected **6**; Rows accepted still **543** | ☐ |
| DMA metrics card | A red "6 rejected" badge | ☐ |
| Rejection log | Six entries for `invalid_ingest.csv`, rows in file order, each with a red code and a readable reason, plus a one-line preview of the raw row: | ☐ |

| Row | Code | Reason shown |
|---|---|---|
| 2 | `out_of_range` | metered_consumption_kl = -50.0 is outside the allowed range (minimum 0) |
| 3 | `bad_timestamp` | ts: 'not-a-timestamp' is not a valid timestamp with a timezone |
| 4 | `unknown_dma` | DMA-XXX-999 is not in dma_master |
| 5 | `unknown_value` | data_quality_flags: 'unknown_flag' is not one of ok, estimated, stale, interpolated, billing_batch |
| 6 | `wrong_type` | metered_consumption_kl must be a number, got 'abc' |
| 7 | `missing_field` | dma_id is required but empty or absent |

| Do | Expect | |
|---|---|---|
| Ingest batches table (bottom of page) | A new top row: `invalid_ingest.csv`, dma_metrics, accepted 0, rejected 6 (red) | ☐ |
| Terminal: `docker compose logs api \| grep ingest.reject` | Six JSON lines, one per rejected row, each with `codes` and a `preview` | ☐ |

## 7. Data quirks handled

Fresh baseline (Reset first if needed). The card lists what the ingest corrected, with counts
taken from the rows it read:

| Line | Count | |
|---|---|---|
| pipe-separated list split into an array | 497 | ☐ |
| polygon generated for a DMA the organizers did not map | 6 | ☐ |
| ground_truth_tag moved to the validation-only store | 5 | ☐ |
| literal 'null' read as null | 2 | ☐ |
| work order with no assignee | 2 | ☐ |
| empty ts_end read as an ongoing event | 1 | ☐ |
| report without coordinates | 1 | ☐ |
| explicit duplicate_of link | 1 | ☐ |
| billing_batch flag carried for the fusion layer | 1 | ☐ |

The note under it reads "5 ground-truth tags were split off at ingest…". ☐

## 8. Holdout self-test

| Do | Expect | |
|---|---|---|
| Click **Run self-test** | Two result cards | ☐ |
| DMA-BRD-005, 2 Dec 2025 | night flow **14.2 kL/h** (from the file); imputed `metered_consumption_kl = 378`, `inflow_kl = 400` (both "← DMA-BRD-005 2025-12-01T00:00:00Z"), `data_quality_flags = ["estimated"]` | ☐ |
| DMA-UTT-011, 2 Dec 2025 | night flow **11.1**; imputed 398, 405, `["estimated"]` | ☐ |
| Tiles | Ground truth quarantined **7**; Platform clock **06:00**, "BST, 2 Dec 2025 · from DMA-BRD-005" | ☐ |
| History explorer → DMA-BRD-005, Night flow | A green point (Test & uploads) on 2 Dec at 14.2 with an amber ring labelled **estimated**; the legend adds "Test & uploads" | ☐ |

## 9. Upload a file

| Do | Expect | |
|---|---|---|
| Drag `Data_Pack/Data_Pack/samples/invalid_ingest.csv` onto "Ingest a file" (or click and choose it), leave Entity on "auto-detect from columns", click **Validate & ingest** | Result: `invalid_ingest.csv → dma_metrics`, **0 accepted, 6 rejected, 0 warnings**; six more entries appear in the rejection log | ☐ |
| Upload `Data_Pack/Data_Pack/scenarios/scenario_b_report_flood/citizen_reports_burst.csv` | `→ citizen_reports`, **10 accepted, 0 rejected**; Citizen reports card becomes 15 with a green "Uploaded 10" part; quirks gain 4 explicit duplicate_of links, 7 reports without coordinates, 3 without dma_id_hint; the platform clock moves to **23:18 BST** (RPT-B-0010) | ☐ |
| Upload any image or a `.txt` with random text | Rejected whole with a readable reason (not UTF-8, or columns that match no schema) | ☐ |

(Uploading the Scenario B file here only tests ingest. The proper scenario replay comes in Phase 5.)

## 10. DMA geometry

| Expect | |
|---|---|
| Eight tiles. DMA-GUL-014 and DMA-MDP-007 show a filled blue square marked "supplied"; the other six show a dashed orange square marked "generated" | ☐ |
| Critical sites as dots inside the squares: GUL-014 has 2 (clinic orange, school violet), DHN-003 1 clinic, MDP-007 1 school, JTR-002 1 hospital (red); hovering a dot names the site | ☐ |
| Each tile lists population and the number of critical sites (e.g. "42,000 people · 2 critical sites") | ☐ |

## 11. Reset

| Do | Expect | |
|---|---|---|
| Click **Reset to baseline** | A browser confirm dialog explains what is cleared | ☐ |
| Confirm | Green message "Reset in … s: 543 rows reloaded from the Data_Pack."; tiles return to section 3's values; rejection log is empty with the message "No rejected rows since the last reset." | ☐ |

## 12. Dark theme and phone

| Do | Expect | |
|---|---|---|
| Moon button | Whole console turns dark; chart, bars and tiles stay readable; the primary buttons keep dark text on the light gradient | ☐ |
| F12 → device mode, 390 × 844 | No sideways scrolling; the top bar shows icons only; cards stack in one or two columns | ☐ |

## 13. CLI and tests (terminal)

```bash
docker compose exec api python -m app.cli summary
docker compose exec api python -m app.cli sample invalid
docker compose exec api python -m app.cli ingest /data/pack/samples/invalid_ingest.csv
docker compose exec api python -m app.cli rejections --limit 6
docker compose exec api python -m app.cli reset
docker compose run --rm -e SUPABASE_URL= api pytest -q
```

| Expect | |
|---|---|
| `summary` prints the platform clock, the database status and one line per entity with counts by source | ☐ |
| `sample invalid` and `ingest …` print `accepted 0  rejected 6` and one line per rejected row with its code | ☐ |
| The console updates within 5 seconds of each CLI command | ☐ |
| `pytest` ends with **10 passed** | ☐ |

## 14. Supabase persistence (needs the SQL step once)

In the Supabase dashboard: **SQL Editor → New query →** paste the whole of the **latest**
`supabase/schema.sql` → **Run** (safe to run again; the latest version grants table privileges
to `service_role`, which newer Supabase projects no longer do automatically). Then:

| Do | Expect | |
|---|---|---|
| Wait up to 30 s, or click **Reconnect** in the amber banner | Green message "Supabase connected; every row in memory is now stored." (or the banner simply disappears after the automatic check); the pill reads **Supabase synced**; the batches table's "Stored" column reads **in Supabase** | ☐ |
| If the banner says "tables exist but the service role has no privileges" | The older `schema.sql` was run: run the latest one again | ☐ |
| Supabase → Table Editor | Tables `dma_master` (8 rows), `dma_metrics` (497), `ingest_batches`, `validation_truth` (5), etc. exist and hold the data | ☐ |
| Replay invalid_ingest.csv, then `docker compose restart api`, wait 10 s, reload | Rows rejected is still **6** and the rejection log still lists them: the state came back from Supabase. `/api/health` shows `"loaded_from": "supabase"` | ☐ |
| Reset to baseline | Supabase tables are emptied and refilled (543 rows) | ☐ |

## 15. Stop

```bash
docker compose down
```

---

## What to report back

For each unticked box: the section and row, what you saw, a screenshot, and browser and
screen size. Not part of this phase: the intelligence roles, the ranked queue and map, cases,
scenario replay buttons, chaos controls.
