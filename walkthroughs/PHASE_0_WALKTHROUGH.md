# Phase 0 walkthrough — foundation and landing page

What was built: the project skeleton, the one-command Docker launch, a health endpoint, and
the landing page. Follow the steps in order and tick each expected result. About 12 minutes.

Revision 2 added: light theme by default with a dark toggle (step 4), new typefaces, and a
fix for the hero text sliding under the navbar on short windows (step 9). If you tested the
first version, clear the site data or use a private window so no old theme choice is stored.

**You need:** Docker Desktop running, a terminal in the repository root, a desktop browser
(Chrome or Edge).

---

## 1. Start the platform

```bash
docker compose up --build
```

| Expect | |
|---|---|
| Both images build without errors (first build takes 1–3 minutes) | ☐ |
| Log shows the `api` container becoming healthy, then `web` starting | ☐ |
| `docker compose ps` (second terminal) lists `api` as `healthy` and `web` on port `8080` | ☐ |

If port 8080 is taken: create `.env` with `WEB_PORT=8090` and use that port below.

## 2. Check the API

Open http://localhost:8080/api/health

| Expect | |
|---|---|
| JSON with `"status": "ok"`, `"service": "probaho-api"`, `"phase": 0` | ☐ |
| `"data_pack": {"found": true, "dmas": 8, "scenarios": 5, "schemas": 10}` | ☐ |
| `uptime_s` grows when you refresh | ☐ |

Open http://localhost:8080/api/docs → the Swagger page loads and lists `GET /api/health`. ☐

## 3. Landing page — first screen

Open http://localhost:8080

| Expect | |
|---|---|
| The page opens in the **light** theme: cool off-white background, dark navy text, no dark flash while loading | ☐ |
| Headline "Find the water before it's *lost.*" with "lost." in an italic serif | ☐ |
| The small line above the headline ("NSUCEC NEURAHACK 2026 · NRW COMMAND PLATFORM") is fully visible below the navbar, not under it | ☐ |
| A 3D city model on the right (pale grey buildings) with eight hexagonal DMA plates joined by blue pipes, dark dots flowing along the pipes | ☐ |
| Two tall columns with pulsing rings: an amber one tagged `DMA-GUL-014 · night flow +18% vs baseline` and a red one tagged `DMA-MDP-007 · night flow 15.0 → 23.4 kL/h` | ☐ |
| Moving the mouse left/right gently turns the model | ☐ |
| Hovering any other DMA plate shows a tag with its ID, name and note (for example `DMA-DHN-003` → "billing batch on 30 Nov: artifact, not a leak") | ☐ |
| Both tags sit below the navbar, never hidden behind it | ☐ |
| Top-right pill shows a green dot and "API online", with a moon button beside it | ☐ |
| Four figures along the bottom: `8`, `4 + 1`, `5`, `BN · EN` | ☐ |

## 4. Theme toggle

| Do | Expect | |
|---|---|---|
| Click the moon button in the navbar | Whole page turns dark navy with light text; the 3D model switches to dark buildings and glowing cyan pipes; the button now shows a sun | ☐ |
| Scroll through all sections in dark | Every card, panel and label is readable; nothing stays light-on-light or dark-on-dark | ☐ |
| Reload the page (F5) | It opens dark straight away, with no light flash: the choice is remembered | ☐ |
| Click the sun button | Back to the light theme | ☐ |
| Reload again | Opens light | ☐ |

## 5. Landing page — sections

Click **See how it decides**, then keep scrolling to the bottom.

| Section | Expect | |
|---|---|---|
| Navigation | The four links (Signals, Intelligence, Scenarios, Status) scroll smoothly to their sections | ☐ |
| 01 The night shift | Four cards: Night-flow drift, Pressure events, Ageing work orders, Citizen reports | ☐ |
| 02 Intelligence and fusion | Four role cards (Temporal / NRW anomaly, Hydraulic stress, Citizen-report NLP, Impact ranker) and a "Fusion policy layer" panel with rules F2, F3, F6 | ☐ |
| 03 Explainable by default | A queue-item card for `DMA-GUL-014` with Pattern, Evidence, Impact, Next step, Caveat | ☐ |
| 04 Scenario replay | Rows A to E; B and C carry a "LIVE DEMO PICK" tag | ☐ |
| 05 Case workflow | Seven workflow steps from Detect to Resolve / escalate, and four "Never …" guardrail cards | ☐ |
| 06 Deploy and observe | A panel showing `docker compose up --build` and live API values | ☐ |

## 6. The interactive queue-item preview (section 03)

| Do | Expect | |
|---|---|---|
| Look at the card as loaded | Confidence reads **High** (blue in light theme, cyan in dark); Caveat reads "None. All feeds live." | ☐ |
| Click **Feed stale** | Confidence changes to **Medium · review required** (amber); Caveat changes to "Pressure feed stale since 14:32 UTC — confidence capped, rank frozen" | ☐ |
| Click **বাংলা** | The card body becomes a Bangla alert; with the feed stale it includes the amber sentence about the sensor delay | ☐ |
| Click **Feed live** | The amber sentence disappears from the Bangla text; confidence returns to High | ☐ |
| Click **বাংলা** again | The English evidence rows return | ☐ |

## 7. The status panel is live, not a picture (section 06)

| Do | Expect | |
|---|---|---|
| Read the panel | API online · `v0.1.0 · build phase 0` · `8 DMAs · 5 scenarios · 10 schemas found` · an uptime | ☐ |
| Wait 10–20 seconds | Uptime increases by itself | ☐ |
| Run `docker compose stop api`, wait up to 10 seconds | Panel and top-right pill switch to a red dot and "API unreachable"; the rest of the page keeps working | ☐ |
| Run `docker compose start api`, wait up to 20 seconds | Both return to green "API online" and the uptime restarts near zero | ☐ |

## 8. Small screens

Open the browser dev tools (F12), switch to device mode, choose a phone size (390 × 844).

| Expect | |
|---|---|
| No horizontal scrolling anywhere on the page | ☐ |
| The 3D model sits in a band above the headline; headline, paragraph and buttons are on a clean background and fully readable | ☐ |
| The navigation links are hidden; logo, API pill and theme button remain | ☐ |
| The preview card's toggles still work by tap | ☐ |

## 9. Short and zoomed windows

Leave device mode. Test each of these on the first screen of the page:

| Do | Expect | |
|---|---|---|
| Browser zoom 125% (Ctrl +) on a laptop screen | The line above the headline stays clear of the navbar; headline, buttons and the four figures all fit on the first screen | ☐ |
| Browser zoom 150% | Same: nothing slides under the navbar (the page may need a little scrolling to reach the four figures) | ☐ |
| Zoom back to 100% (Ctrl 0) and make the window very short by dragging its bottom edge up | The headline shrinks with the window height; text never overlaps the navbar | ☐ |

## 10. Stop

```bash
docker compose down
```

---

## What to report back

For any unticked box: the step number, what you saw instead, a screenshot, and your browser
and screen size. Not expected to work yet (later phases): the Command Center, ingest,
scenarios, cases — the landing page only describes them.
