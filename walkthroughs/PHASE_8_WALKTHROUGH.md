# Phase 8 walkthrough: load test, docs and the Docs page

What was built:
- **A k6 load test** against the ranking endpoints (`loadtest/queue.js`, `run.sh` / `run.ps1`,
  compose profile `loadtest`), with its result shown on the Health page.
- **Rewritten README.**
- **Docs:** `docs/ARCHITECTURE.md`, `DATA_NOTE.md`, `RESPONSIBLE_DESIGN.md` and `DEMO_SCRIPT.md`.
- **The in-app Docs page**, which bundles the same markdown the judges read on GitHub.

The walkthrough takes about 10 minutes, plus about 2 minutes for the optional load run.

## 1. Load-test result

Console → **Health** → load-test card.

These are the numbers from the run on this build: k6 ramping 10 → 25 → 50 virtual users over 90 s,
against `/api/queue`, `/api/health` and `/api/intelligence` through nginx.

| Expect | |
|---|---|
| 22,545 requests, **0.00% errors** | ☐ |
| p50 / p95 / p99: 52.7 / 124.7 / 159 ms | ☐ |
| `/api/queue` p95 106 ms | ☐ |
| Every threshold passes (p95 < 300 ms per endpoint, errors < 1%, checks > 99%) | ☐ |

To re-run it (the stack must be up on :8080):

```powershell
.\loadtest\run.ps1
Copy-Item loadtest\results\summary.json backend\app\data\loadtest_summary.json
docker compose up -d --build api
```

The full report is written to `loadtest/results/REPORT.md`. ☐

## 2. Docs page

Console → **Docs**.

| Expect | |
|---|---|
| Tabs: Overview & setup, Architecture, Data note, Responsible design, Demo script, Queue contract, Ingest rules. None shows "not bundled" | ☐ |
| Architecture: the diagram of ingest → roles → fusion → queue → cases | ☐ |
| Data note §5 names the deployed model, pattern_v2, with its shifted-data scores and the organizer-tag result (4 of 5, all 5 inside the 90% set) | ☐ |
| Demo script numbers match what you saw in Phase 5 (GUL-014 0.85 → 0.37 in C, DHN-003 0.41 in B) | ☐ |
| Light and dark, 1440 and phone width: no sideways scrolling of the page | ☐ |

## 3. One-command start from a clean clone

```powershell
git clone https://github.com/ArafatBytes/NeuraHack-26-GTA-VII.git; cd NeuraHack-26-GTA-VII
git checkout feature/phases-3-8
docker compose up --build
```

Open http://localhost:8080. The console works without `.env`: memory only, and briefs fall back
to the template. ☐

## 4. Full test suite

`docker compose run --rm -e SUPABASE_URL= api pytest -q` → **182 passed**. ☐
