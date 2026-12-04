# Responsible-design note

Probaho helps people decide where to look first. It does not decide for them. This note lists where the
human boundary sits, what the platform will not do, how it avoids sounding more certain than it is, and
where it is known to be wrong.

## 1. What the platform never does

| Never | How this is enforced |
|---|---|
| Dispatch a crew | The crew optimizer returns **suggestions**; its response states "Suggestions only. A coordinator assigns; nothing is dispatched automatically." No endpoint sends an instruction anywhere |
| Operate valves or any physical equipment | There is no integration with SCADA control; the platform only reads |
| Change billing, meters or service | No write path exists to any billing or customer system. A billing-artifact finding recommends a **meter / billing data review by the NRW analyst**, nothing more |
| Say theft, illegal use, fraud or proof | The work-order type `illegal_connection_review` is shown as "connection review (category only)". Platform text uses *suspected loss*, *needs verification*, *unusual pattern*. A wording linter rejects any AI brief containing `theft`, `steal`, `illegal`, `fraud`, `proof`, `proven`, `confirmed leak` or their Bangla equivalents |
| Show high confidence on stale or missing data | Hard caps in the fusion policy, below |
| Hide a disagreement | Items list where roles disagree, the alternative hypotheses with their weights, and what a human still has to decide |

## 2. Confidence is capped by data freshness

Confidence is computed, then capped. A cap cannot be argued away by other signals.

| Condition | Rule | Effect |
|---|---|---|
| Sensor feed `stale`, or metric rows flagged `stale` / `estimated` | F6 STALE_FEED | confidence at most **0.60**; the hydraulic term is frozen at the last live reading, with the original observation time shown |
| Sensor feed `offline` | F7 OFFLINE_FEED | confidence at most **0.45**; `review_required` |
| An intelligence role is `down` | F8 ROLE_DOWN | remaining roles are fused, the gap is listed, confidence at most **0.60**, and every row needs review, since the missing role may have disagreed |
| Fewer than 14 clean baseline days | F9 SHORT_BASELINE | confidence reduced |
| Reports fit more than one DMA | F12 GEO_AMBIGUOUS | held for human triage, **not counted** as evidence |
| "Nothing unusual" lead | fusion | capped lower than any positive finding: a clean bill of health is only as strong as the loudest role that disagrees |
| Fallback ranker active | contract | every row `review_required`, confidence at most **0.40** (0.30 in practice) |

Bands: high at 0.75 and above, medium at 0.50 and above, low below. Rank is also damped:
`priority = raw x (0.6 + 0.4 x confidence)`, so uncertainty lowers an item without hiding it.

## 3. When a human must look first (`review_required`)

An item is marked `review_required` and **excluded from crew suggestions** when any of these holds:

- **F2** reports are high while the DMA's metrics are flat and its feed is live (report flood, Scenario B): verification first, call reporters and check the meter and SCADA history before sending anyone;
- **F7** the sensor is offline;
- **F11** confidence is below 0.50;
- **F12** reports could not be placed on a single DMA;
- the fallback ranker produced the rank (model unavailable);
- a role flagged its own output for review (for example reports without metric support).

The next step always comes from a fixed safe catalogue: remote verification, acoustic survey, pressure
survey, meter / billing review, DMA boundary review, monitor, escalate to the zone engineer. The acoustic
step reads "verify before excavation". There is no "dig" or "shut" option.

## 4. Case ownership and audit

Only a person acting as coordinator opens a case, from a queue item; an item that needs review (or has
confidence below 0.50) must be acknowledged as reviewed first, or the request is refused. Every case has a named owner and a status (open, assigned,
acknowledged, in progress, resolved, escalated, false positive). Each action is checked against the acting
role (coordinator, crew lead, NRW analyst; a forbidden action is refused and says who may do it) and written
to an append-only audit trail with actor, time and note; the trail exports as CSV or JSON. Closing a work
order (Scenario E) preserves the assignee, records status, closure time, resolution code and notes, and
resolves the linked case; it is the only transition the platform makes without a person. False positives
are a first-class outcome with a recorded reason. The role switcher is a demo convenience, not authentication.

## 5. Language-model text

The model never touches ranking. It writes an English and Bangla brief from a fixed evidence payload after
the queue is computed.

- **Grounding validator:** every number in the text (Latin and Bangla digits) must exist in the evidence payload, or the text is discarded and the deterministic template is shown, labelled "template".
- **Wording linter** on all generated text, as above.
- **Labelled:** the screen says whether a brief is model-written (and validated) or template.
- **Cached** by evidence hash, so the same evidence gives the same text, and an outage degrades to templates.
- **Switchable:** `PROBAHO_LLM=off`, or no key, gives templates only; ranking is identical either way.
- No API key is ever sent to the browser.

## 6. Personal data

All identities are synthetic. Even so: report text and uploaded rows are redacted before they reach logs
or the rejection preview (Bangladeshi phone numbers in Latin and Bangla digits, e-mail addresses, long digit
runs). Row previews in the UI are redacted too. The browser talks only to our API; the Supabase service-role
key stays on the server and row-level security is on with no policies, so the public key reads nothing.

## 7. Data used for ranking and data kept apart

The organizers' `ground_truth_tag` is stripped at ingest into a validation-only store. No role or fusion
code can read it; only the validation endpoint does, after the roles have run, to score them. Labels used to
train the pattern model are our own, from an offline synthetic corpus that is never loaded into the platform.

## 8. Known false positives and weaknesses

| Situation | Why it can look like a loss | What the platform does | Residual risk |
|---|---|---|---|
| **Billing spike** (DHN-003 on 30 Nov in the starter data; Scenario A adds one on JTR-002, 2 Dec) | Metered consumption jumps while inflow is flat, so apparent loss turns negative and the numbers move | Detected from the signature, with the `billing_batch` flag only as corroboration; classified as a data artifact (F3), loss estimate frozen at the last clean day, next step is a data review, no crew | An artifact that does not carry the exact signature could still be read as unusual |
| **Demand surge** (heat, MDP-007 29 Nov) | Inflow and consumption rise together | Night flow flat and loss unchanged: classified as demand surge (F4), monitor | A surge on top of a real leak (Scenario D) needs the two-cause reading (F5) and a human check of the split |
| **Viral report flood** (Scenario B) | Ten reports in an evening, many copies of one post | Effective independent reports are counted by cluster and channel credibility; with stable metrics the item goes verification-first, moderate rank, no crew (F2) | A real leak that only citizens notice is ranked cautiously until someone verifies it, which is the intended trade-off |
| Reports with no landmark, or "Mirpur" alone | Several DMAs match | Held for triage, not guessed (F12) | Genuine reports can wait for a human |
| Long-running leak | Becomes the baseline | Suspected-loss days are kept out of the baseline, which then freezes | A permanent, legitimate change in loss keeps raising a flag until reviewed |
| Wrong language labels in the data | Banglish labelled `en` | We detect the language ourselves and show the mismatch | Very short texts remain ambiguous |

## 9. Limitations that matter for use

- It is a prototype on **synthetic, daily** data. Nothing here is validated against a real network, and the five organizer-tagged rows are far too few to claim accuracy.
- There is no hydraulic model, so "pressure supports loss" is a consistency rule, not a physical proof.
- Pressure has no nominal value in the data, so pressure is evidence, never a scored deviation.
- Mutating endpoints (reset, upload, samples, scenario replay, case actions, chaos switches) have no authentication in the demo build; roles in the UI are a switcher, not security. Limit access before any public deployment.
- The platform clock is the latest ingested event, not the wall clock; staleness is measured against it.
