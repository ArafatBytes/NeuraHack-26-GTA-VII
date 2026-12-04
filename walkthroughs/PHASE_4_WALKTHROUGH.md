# Phase 4 walkthrough: cases, ownership and the audit trail

What was built:
- **A case workflow** (`backend/app/cases.py`, `routes_cases.py`): a coordinator opens a case
  from a queue item, and it moves through open → assigned → acknowledged → in progress →
  resolved, or escalated, or false positive.
- **Role checks:** coordinator, crew lead and NRW analyst. A wrong role gets 403 and an illegal
  move gets 409.
- **An audit entry for every action**, with the actor, the time and an evidence hash.
- **CSV and JSON export.**
- **Supabase write-through** (tables `cases`, `case_audit`).
- **In the console:** the **Cases** page, and an **Open case** box in the Command Center drawer.
- **Scenario E** resolves a case whose linked work order closes.

The walkthrough takes about 15 minutes.

**You need:**
- The stack from `feature/phases-3-8`: `docker compose up --build -d`.
- **Re-run `supabase/schema.sql`** in the Supabase SQL editor first. It adds the `cases` and
  `case_audit` tables; without them, cases stay in memory and the API logs `cases.load_failed`.
- Press **Reset to baseline** (Scenarios or Data & ingest).

## 1. Open a case from the Command Center

Command center → DMA-GUL-014 → evidence drawer → **Case** box.

| Expect | |
|---|---|
| "No case for this DMA. A coordinator opens one after reading the evidence; the platform never does it on its own." | ☐ |
| Type a note, press **Open case** → the box shows status **Open**, the owner and the audit entry | ☐ |
| DMA-JTR-002 (needs review): **Open case** stays disabled until you tick that you reviewed it | ☐ |

## 2. The Cases page

Console → **Cases** (http://localhost:8080/app/cases).

| Expect | |
|---|---|
| Header "Every recommendation ends in a named human decision." with counts per status | ☐ |
| A strip of queue items with no active case, and a board with the case(s) you opened | ☐ |
| Role switcher (Coordinator / Crew lead / NRW analyst): actions not allowed for the role are not offered, and the API refuses them with a readable message | ☐ |
| As Coordinator, assign GUL-014's case to CREW-N1, linked to WO-8831 → status **Assigned** | ☐ |
| As Crew lead: **Acknowledge**, then **Start work** → **In progress** | ☐ |
| As NRW analyst, on another case: **False positive** with a resolution code | ☐ |
| **Escalate** without a note → refused (422) with the reason shown | ☐ |
| Case drawer: the audit timeline lists every action with who, when (UTC and platform time) and the note | ☐ |
| **Export CSV** and **Export JSON** download the cases with their audit rows. Text starting with `=`, `+`, `-` or `@` is prefixed with `'` so it cannot run as a formula | ☐ |

## 3. Scenario E closes the linked case

With GUL-014's case assigned and linked to WO-8831: **Scenarios** → **Replay E**.

The case becomes **Resolved**, and the audit names WO-8831's closure and the crew's note. ☐

## 4. Persistence

With Supabase connected: restart with `docker compose restart api`. The cases and their audit
come back. During a database outage (Health → Simulate a database outage), new actions say
"pending". They sync when the database returns. ☐

## 5. API (optional)

```powershell
Invoke-RestMethod http://localhost:8080/api/cases
Invoke-RestMethod "http://localhost:8080/api/cases/export?format=json"
```

Tests: `docker compose run --rm -e SUPABASE_URL= api pytest -q tests/test_cases.py` → all pass. ☐
