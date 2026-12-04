# Phase 0 walkthrough — foundation and landing page

> **Superseded in part by Phase 1.** Since Phase 1 every figure on the landing page is live from
> the API, the queue-item card became a live evidence card without a confidence label, and the
> API reports `phase: 1`. Use `PHASE_1_WALKTHROUGH.md` section 0 for the landing page; the theme,
> layout and phone checks here still apply.

What was built: the project skeleton, the one-command Docker launch, a health endpoint, and
the landing page. Follow the steps in order and tick each expected result. About 12 minutes.

Revision 3 (current): new typefaces, a 3D Dhaka city in the hero, and redesigned sections with
charts drawn from the data pack. Revision 2 added the light theme with a dark toggle (step 4)
and the fix for hero text sliding under the navbar on short windows (step 9). If you tested the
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
| Bold headline "Find the water before it's *lost.*" — "lost." is an italic serif in a blue-to-cyan gradient | ☐ |
| The small line above the headline ("NSUCEC NEURAHACK 2026 · NRW COMMAND PLATFORM") is fully visible below the navbar, not under it | ☐ |
| On the right, a 3D city: apartment blocks in different pastel colours with small black/blue water tanks on the roofs, a cluster of taller blue glass towers, green trees (a few red ones) | ☐ |
| Grey streets with small coloured vehicles moving along them (red/green/blue buses, green CNGs, small bright rickshaws) | ☐ |
| A blue river along the far edge with a tree-lined embankment and small brown boats drifting; one white mosque with a green dome; two water towers on legs; one small round lake | ☐ |
| Bright blue water mains running along the streets with white dots flowing through them | ☐ |
| Two tall beacons with pulsing rings and a small fountain of blue droplets: an amber one tagged `DMA-GUL-014 · night flow +18% vs baseline` and a red one tagged `DMA-MDP-007 · night flow 15.0 → 23.4 kL/h` | ☐ |
| Both tags sit below the navbar, never hidden behind it | ☐ |
| Moving the mouse left/right gently turns the city | ☐ |
| Hovering one of the six smaller blue beacons shows a tag with that DMA's ID, name and a fact (for example `DMA-DHN-003` → "billing batch on 30 Nov: artifact, not a leak"; `DMA-UTT-011` → "38,000 people · 15.1 km of pipe") | ☐ |
| Top-right pill shows a pulsing green dot and "API online", with a moon button beside it | ☐ |
| Four coloured figures along the bottom: `8`, `4 + 1`, `5`, `BN · EN` | ☐ |
| Just below the first screen, a band of large words scrolls sideways: "Build. Fuse. Prioritize. Deploy. Observe." | ☐ |

## 4. Theme toggle

| Do | Expect | |
|---|---|---|
| Click the moon button in the navbar | Whole page turns dark navy with light text; the 3D city becomes a night scene with lit yellow windows and glowing cyan mains; the button now shows a sun | ☐ |
| Scroll through all sections in dark | Every card, panel and label is readable; nothing stays light-on-light or dark-on-dark | ☐ |
| Reload the page (F5) | It opens dark straight away, with no light flash: the choice is remembered | ☐ |
| Click the sun button | Back to the light theme | ☐ |
| Reload again | Opens light | ☐ |

## 5. Landing page — sections

Click **See how it decides**, then keep scrolling to the bottom. Cards lift slightly on hover.

| Section | Expect | |
|---|---|---|
| Navigation | The four links (Signals, Intelligence, Scenarios, Status) scroll smoothly to their sections | ☐ |
| 01 The night shift | Four cards, each a different colour with a small chart: **Night-flow drift** (blue, "+18%", a rising line over a dashed baseline), **Pressure events** (teal, "128 kPa", three bars tagged HIGH / MEDIUM / LOW), **Ageing work orders** (orange, "13 days", four bars for WO-8831, WO-9155, WO-9012, WO-9100), **Citizen reports** (violet, "3 → 2", two Bangla and one English message, the third marked as a duplicate of RPT-1001) | ☐ |
| 02 Intelligence and fusion | Four role cards with a coloured top edge (Temporal / NRW anomaly, Hydraulic stress, Citizen-report NLP, Impact ranker). On a wide screen, four dotted coloured lines flow from the cards down into a "Fusion policy layer" panel with a gradient border, rules F2, F3, F6, and five "Emits per DMA" chips | ☐ |
| 03 Explainable by default | A queue-item card for `DMA-GUL-014` with Pattern, Evidence, Impact, Next step, Caveat, and a three-segment confidence meter | ☐ |
| 04 Scenario replay | Five cards. B and C are the two large ones on top and carry a "LIVE DEMO PICK" badge; A, D, E are below. Each shows its file name | ☐ |
| 05 Case workflow | Three role cards (coordinator, crew lead, NRW analyst), a numbered seven-step line from Detect to Resolve / escalate (steps 1–3 filled), and four red "Never …" guardrail cards | ☐ |
| 06 Deploy and observe | A dark terminal window showing `docker compose up --build` and a live JSON health response | ☐ |

Spot-check that the figures are real: open `Data_Pack/Data_Pack/samples/` and confirm
`dma_metrics.csv` has DMA-GUL-014 night flow 18.2 → 21.5, `pressure_events.csv` has 128 / 142 /
155 kPa, `work_orders.csv` has SLA hours 36 / 48 / 72 / 120. ☐

## 6. The interactive queue-item preview (section 03)

| Do | Expect | |
|---|---|---|
| Look at the card as loaded | Confidence reads **High** (blue in light theme, cyan in dark) with all three meter segments filled; Caveat reads "None. All feeds live." | ☐ |
| Click **Feed stale** | Confidence changes to **Medium · review required** (amber) with two segments filled; Caveat changes to "Pressure feed stale since 14:32 UTC — confidence capped, rank frozen" | ☐ |
| Click **বাংলা** | The card body becomes a Bangla alert; with the feed stale it includes the amber sentence about the sensor delay | ☐ |
| Click **Feed live** | The amber sentence disappears from the Bangla text; confidence returns to High | ☐ |
| Click **বাংলা** again | The English evidence rows return | ☐ |

## 7. The status panel is live, not a picture (section 06)

| Do | Expect | |
|---|---|---|
| Read the terminal | Top-right of the terminal says "API online"; the JSON shows `"status": "ok"`, `"version": "0.1.0"`, `"phase": 0`, an `uptime_s` number and `"dmas": 8, "scenarios": 5, "schemas": 10` | ☐ |
| Wait 10–20 seconds | `uptime_s` increases by itself | ☐ |
| Run `docker compose stop api`, wait up to 10 seconds | Terminal header and the navbar pill switch to red "API unreachable"; the rest of the page keeps working | ☐ |
| Run `docker compose start api`, wait up to 20 seconds | Both return to green "API online" and the uptime restarts near zero | ☐ |

## 8. Small screens

Open the browser dev tools (F12), switch to device mode, choose a phone size (390 × 844).

| Expect | |
|---|---|
| No horizontal scrolling anywhere on the page | ☐ |
| The 3D city sits in a band above the headline; headline, paragraph and buttons are on a clean background and fully readable | ☐ |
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
