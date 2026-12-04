# Phase 6 walkthrough: grounded briefs in English and বাংলা

What was built:
- **An operator brief in English and a Bangla alert per DMA** (`backend/app/explain.py`). They
  are written by a free OpenRouter model from that DMA's queue item only.
- **Grounding check:** every number and ID in the model's text must appear in the evidence.
- **Wording check:** no "confirmed leak", "theft" or similar.
- **Fallback:** if a check fails or the model is unavailable, the deterministic template brief
  is shown, labelled as such. Ranking never depends on the LLM.
- **The "Brief in English and বাংলা" panel** in the Command Center drawer.

The walkthrough takes about 10 minutes.

**You need:** at least one `.env` variable whose name contains `openrouter`. The keys are never
shown; `/api/explain/status` reports only how many there are.

## 1. Status

Open http://localhost:8080/api/explain/status → `llm_enabled: true` (it reads false when `PROBAHO_LLM=off` or no key is found), `keys_available` ≥ 1, and
the model list. ☐

## 2. Generate a brief

Command center → DMA-GUL-014 → drawer → **Brief in English and বাংলা** → **Generate brief**.

| Expect | |
|---|---|
| Either an **AI brief** (badge names the model) or a **Template brief** with the reason (for example rate-limited free models or the time limit) | ☐ |
| English names DMA-GUL-014, +18% night flow, PE-4401 142 kPa, 3 reports (1.3 independent), ~37 kL/day and "verify before excavation" | ☐ |
| Bangla alert reads naturally; the template uses Bangla digits | ☐ |
| "Numbers checked" lists each number found in the evidence; rejected numbers (if any) are crossed out | ☐ |
| Press Generate again → instant, marked cached | ☐ |
| **Regenerate** skips the cache | ☐ |

The free models are often slow or rate-limited. For a demo, start the API with
`PROBAHO_LLM_TIMEOUT_S=90` in `.env`. Then click Generate once per DMA you will show, so the AI
brief is cached and instant. Cached briefs live in memory.

## 3. A normal DMA

Select DMA-UTT-011 → Generate. The brief says nothing unusual and never calls it a loss. ☐

## 4. LLM off

Set `PROBAHO_LLM=off` in `.env` and run `docker compose up -d api`. The panel shows the template
brief, "switched off for this run", and the ranking is unchanged. ☐

Tests (no network): `pytest -q tests/test_explain.py` → all pass. ☐
