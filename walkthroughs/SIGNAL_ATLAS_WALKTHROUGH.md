# Signal Atlas walkthrough

What changed:
- **The simulator is part of the app.** The Signal Atlas is served at `/atlas/` by the web
  container (`frontend/public/atlas/`: plain HTML, CSS and JavaScript, fonts bundled).
- **Links to it** from the console page bar ("Signal Atlas"), the console search (`Ctrl K`), the
  homepage top bar and the homepage closing card. The atlas links back to the homepage (logo) and to
  the console ("Console").
- **One theme.** The atlas reads and writes the same theme setting as the rest of the app.
- **Snapshot from `main`.** `scripts/export_atlas_snapshot.py` runs the real pipeline in memory and
  writes `frontend/public/atlas/data/snapshot.js`. The footer of the atlas names the branch and commit.
- **README** shows recordings of the atlas and the console; `analysis/` holds one chart sheet per
  intelligence layer with the scripts that draw them.
- **nginx**: `/atlas` and `/grafana` keep the public port when they redirect to add the slash.

No API endpoint, payload or backend module changed.

Rebuild, then open http://localhost:8080:

```bash
docker compose up -d --build web
```

About 5 minutes.

## 1. Getting there

| Step | Expected |
|---|---|
| Open `/app/command`, click **Signal Atlas** in the page bar | The atlas opens at `/atlas/` |
| Click **Console** in the atlas top bar | Back on the Command center |
| In the console press `Ctrl K`, type `atlas`, Enter | The atlas opens |
| On the homepage click **Signal Atlas** in the top bar | The atlas opens |
| Open `http://localhost:8080/atlas` (no slash) | Redirects to `/atlas/` on the same port |
| Switch the console to the dark theme, then open the atlas | The atlas is dark too |

## 2. The simulation

| Step | Expected |
|---|---|
| Load the atlas and wait | The trace plays by itself: Signals, Intercept, Discover, Detect, Act, with a caption for each |
| Pause, then step with the arrows | One stage per click; the caption and the event log follow |
| Stage 2, Intercept | 543 rows accepted; the 6 rows of `invalid_ingest.csv` rejected with 6 codes; 5 ground-truth tags held back |
| Stage 4, Detect | Rules F1, F5 and F11 fire at baseline; GUL-014 is rank 1 with priority 0.79 |
| Click **Stale pressure feed** (C) | Degraded banner; GUL-014 stays rank 1 at 0.57; the clock reads 2025-12-02 00:00 BST |
| Click **B+C** | 83 nodes; the banner stays; report-driven rules appear |
| **Network** view | The same nodes in 3D: the seven hubs and a few front nodes as cards, the rest as chips. It turns slowly without cards jumping; drag rotates, scroll zooms, a click opens the detail panel |
| In the Network view switch between scenarios | The view stays sparse: chips do not all expand into cards |
| **Directory** view, search `GUL` | Only nodes that mention GUL-014 remain |
| Footer | "computed from main @" and a commit id |

## 3. Regenerating the snapshot

```bash
docker compose build api
docker compose run --rm --no-deps -v "$PWD:/repo" api python /repo/scripts/export_atlas_snapshot.py "$(git rev-parse --abbrev-ref HEAD)@$(git rev-parse --short HEAD)"
docker compose up -d --build web
```

Expected output: seven state lines (baseline, A to E, BC), `invalid_ingest: 0 accepted, 6 rejected`,
and the path of the written file. The run needs no database and no network.

## 4. Docs page

Open `/app/docs`, document "Overview and setup". The README shows without the badges, recordings
and screenshots (they are for GitHub); the "How it decides" table and the "Signal Atlas" section
are there.
