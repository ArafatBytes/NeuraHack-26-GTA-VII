# Frontend polish walkthrough: console redesign

What changed:
- **One console shell.** A floating top bar in the homepage style (logo, search, a single status
  button, theme), the page names in a separate bar below it, page and DMA search on `Ctrl K`, and a
  labelled tab bar at the bottom on phones.
- **Every console page rebuilt on shared components** (`frontend/src/console/ui.tsx`): the same
  page header, panels, buttons, badges, empty states, loading skeletons and toasts everywhere.
- **Plain wording.** Page titles name the page, buttons say what they do, no dashes as
  punctuation. The API's next-step labels use a colon ("Acoustic crew: verify before excavation").
- **Homepage kept as it was**, with links from each section into the console and a closing band.

No request URL, method or payload changed. Nothing was removed; some detail moved behind tabs or
"Show all" controls.

Rebuild first, then open http://localhost:8080:

```powershell
docker compose up -d --build api web
```

The walkthrough takes about 15 minutes. Run it once in the light theme and repeat sections 1 and 2
in the dark theme and at phone width (390 px).

## 1. Shell

Open `/app/command`.

| Do | Expect | |
|---|---|---|
| Look at the top of the page | Two floating rounded bars. Top: logo, search button, status button, theme button. Below it: the seven pages with icons (full names from 1280 px, short names below), and on the right what the current page is for. Both stay in view when you scroll, and panels, the queue column and section bars stop just below them | ☐ |
| Click each page name | The highlight slides to it, the page fades in, the browser tab title changes | ☐ |
| Press `Ctrl K`, type `mdp-007`, press Enter | The Command center opens with DMA-MDP-007 selected and `?dma=DMA-MDP-007` in the address | ☐ |
| Click the status button | It reads "Live" with the platform time. The menu lists platform clock, API, database and ranking, with a link to the Health page | ☐ |
| Narrow the window below 1024 px | The page names move to a tab bar fixed at the bottom, each with its label | ☐ |
| Open `/app/nothing` | "No page at this address" with a button back to the Command center | ☐ |

## 2. Command center

| Do | Expect | |
|---|---|---|
| Read the header | Title "Command center", badges for platform clock, policy and ranker, three figures on the right | ☐ |
| Click a queue card, then press Arrow Down and Arrow Up | The selected card has a blue edge and outline. The arrows move the selection and the address keeps `?dma=` | ☐ |
| Read the evidence panel | Rank, DMA and confidence on top. Rows for pattern, evidence, impact, next step and caveat. "Who could go" beside the case box | ☐ |
| Click the tabs Ranking, Signals, Role readings, Brief | Each shows its content. The address keeps `?tab=`, and a reload returns to the same tab | ☐ |
| Hover a DMA on the map, then click it | A small card shows its name, rank, priority and confidence. The click selects it in the queue | ☐ |
| Switch Cards to Table | The same queue as a table. It scrolls inside its card on a phone | ☐ |
| Scroll to the crew plan | The crew with jobs is a full card. Off-shift and busy crews are short rows. "Held back" and "How the plan was made" open on click | ☐ |

## 3. Cases

| Do | Expect | |
|---|---|---|
| Open the page with no cases | One "No cases yet" box, then the top queue items, each with Open case | ☐ |
| Click Open case on DMA-GUL-014 | A toast confirms. The case card appears in the Open column and the count on the column goes to 1 | ☐ |
| Click the card | A panel opens with a five-step tracker, the next action, and the audit trail. The address keeps `?case=` | ☐ |
| Assign it, switch "Acting as" to Crew lead, acknowledge, start, resolve | The card moves one column each time and every step adds an audit entry | ☐ |
| As Crew lead, look at a coordinator-only step | The step is unavailable and names the role that can take it | ☐ |
| In the assign step, open the owner list | "NRW analyst" is one of the owners | ☐ |
| Try Open case on DMA-JTR-002 without ticking the review box | The button stays off and says to tick the box first | ☐ |
| Click Export audit CSV and Export audit JSON | Both files download | ☐ |

## 4. Scenarios

| Do | Expect | |
|---|---|---|
| Click Replay B | A toast, the card turns to "Applied", and "Queue before and after B" scrolls into view | ☐ |
| Read the result | Review required goes from 1 to 2. DMA-DHN-003 drops from 70% to 41% confidence with rules F2 and F11 added. No DMA changes rank | ☐ |
| Toggle Before and After | The list shows the queue as it was and as it is | ☐ |
| Click Reset to baseline | It asks to confirm and says it also deletes every case. Confirm resets it | ☐ |
| Replay C, then B + C together | A degraded banner, frozen ranks on the stale DMAs, crew suggestions withdrawn | ☐ |

## 5. Intelligence

| Do | Expect | |
|---|---|---|
| Use the section bar under the header | It jumps to Roles, All DMAs, One DMA, Citizen reports, Validation and marks the one in view | ☐ |
| Click "How it works" on a role card | The method list opens | ☐ |
| Click a DMA row | The row is highlighted, the address keeps `?dma=`, and the page moves to that DMA's four role blocks | ☐ |
| Click "Show all" under an evidence list | The full list with its sources | ☐ |
| Click the four validation tiles | Tagged rows, pattern model, duplicates, language labels | ☐ |

## 6. Data & ingest

| Do | Expect | |
|---|---|---|
| Click Replay invalid_ingest.csv | A toast. The rejection log lists 6 rows with code, field, message and a redacted preview | ☐ |
| Choose a file from `Data_Pack/Data_Pack` in "Upload a file" and ingest it | The file name and size show first, then a result with accepted, rejected and warnings | ☐ |
| Click Run self-test | The holdout rows are added and marked estimated | ☐ |
| In the history explorer, change the DMA and the metric, then switch Chart to Table | The chart follows. The address keeps `?dma=`, `?metric=` and `?view=` | ☐ |
| Click Reset to baseline | It asks to confirm, then the figures return to the baseline | ☐ |

## 7. Health & resilience

| Do | Expect | |
|---|---|---|
| Turn on "Hydraulic stress offline" under Failure switches | A toast and a result line. The status button in the top bar turns to "Degraded" and names the role | ☐ |
| Open the Command center | A degraded banner. Every row needs review and no crew is suggested | ☐ |
| Back on Health, click Restore everything | All switches off, the status button returns to "Live" | ☐ |
| Filter the event feed and click Pause feed | Only that event type shows. The list stops moving until resumed | ☐ |
| Read the load test card | The figures and the list of thresholds come from the last k6 run | ☐ |

## 8. Docs

| Do | Expect | |
|---|---|---|
| Click a stage title in the architecture diagram | The document that explains it opens | ☐ |
| Pick documents from the list on the left | The address keeps `?doc=`. "On this page" follows the scroll position on wide screens | ☐ |
| Click Copy on a code block | A toast confirms | ☐ |

## 9. Homepage

| Do | Expect | |
|---|---|---|
| Click Open console in the navbar | It opens the Command center | ☐ |
| Scroll through the six sections | Each has a link into the matching console page | ☐ |
| Scroll to the end | A closing band with a button to the Command center and three more links | ☐ |

## Names that changed since the earlier walkthroughs

| Earlier | Now |
|---|---|
| Chaos panel | Failure switches (Health page) |
| Evidence drawer, "PRIORITY CASE" text block | Evidence panel with labelled rows and four tabs |
| Policy trace, alternatives, factor breakdown (stacked) | Ranking tab |
| Disagreements, human decisions, notes on the inputs | Signals tab |
| Seven status tiles on Cases | Counts on the board's column headers |
| "Acoustic crew — verify before excavation" | "Acoustic crew: verify before excavation" |
