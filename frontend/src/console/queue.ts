import { useEffect, useState } from 'react'

/* ---------- types: mirror docs/QUEUE_CONTRACT.md exactly ---------- */

export type FactorKey = 'risk' | 'impact' | 'urgency' | 'corroboration'
export type Band = 'high' | 'medium' | 'low'
export type RoleName = 'temporal' | 'hydraulic' | 'reports' | 'impact'

export type Factor = { key: FactorKey; label: string; value: number; weight: number; contribution: number; why: string }
export type Hypothesis = { key: string; label: string; weight: number }
export type NextStep = { key: string; label: string; crew_type: string | null; why: string }
export type Rule = { id: string; name: string; effect: string; detail: string }
export type RoleReading = { score: number; confidence: number; status: 'ok' | 'degraded' | 'down'; finding: string; summary: string }
export type EvidenceCard = { header: string; pattern: string; evidence: string; impact: string; next_step: string; caveat: string }
export type CrewSuggestion = { crew_id: string; crew_name: string; job_no: number; reason: string }

export type QueueItem = {
  rank: number
  dma_id: string
  name: string
  centroid: [number, number] // [lat, lon]
  priority: number
  priority_raw: number
  factors: Factor[]
  confidence: number
  confidence_band: Band
  review_required: boolean
  review_reasons: string[]
  pattern: string
  pattern_label: string
  hypotheses: Hypothesis[]
  next_step: NextStep
  rules_fired: Rule[]
  disagreements: string[]
  human_decisions: string[]
  caveats: string[]
  frozen: { is_frozen: boolean; since: string | null; reason: string | null }
  roles: Record<RoleName, RoleReading>
  evidence_card: EvidenceCard
  crew_suggestion: CrewSuggestion | null
}

export type CrewAssignment = { crew_id: string; crew_name: string; crew_type: string; dma_id: string; rank: number; job_no: number; cost: number; reason: string }
export type CrewRow = { crew_id: string; crew_name: string; crew_type: string; status: string; on_shift: boolean; shift_start: string | null; shift_end: string | null; capacity: number; assigned: number }
export type CrewPlan = {
  method: string
  assignments: CrewAssignment[]
  unassigned: { dma_id: string; rank: number; needs: string; reason: string }[]
  crews: CrewRow[]
  excluded: { dma_id: string; reason: string }[]
  note: string
}

export type Queue = {
  clock: { now: string; local: string; basis: string }
  policy_version: string
  model_versions: Record<RoleName, string>
  ranker: 'fusion' | 'fallback'
  degraded: {
    active: boolean
    roles_down: string[]
    stale_feeds: { dma_id: string; sensor_id: string; feed_status: string; last_live_at: string | null }[]
    notes: string[]
  }
  weights: Record<FactorKey, number>
  items: QueueItem[]
  crew_plan: CrewPlan
  computed_ms: number
}

/* ---------- presentation constants ---------- */

/** Factor colours: a categorical set validated with the dataviz validator on both surfaces
 *  (adjacent-pair CVD and normal-vision separation pass; light-mode contrast below 3:1 for the
 *  amber and pink steps, so every segment is also labelled by the legend, the tooltip and the table view). */
export const FACTOR_ORDER: FactorKey[] = ['risk', 'impact', 'urgency', 'corroboration']
export const FACTOR_COLOR: Record<FactorKey, string> = {
  risk: 'var(--factor-risk)',
  impact: 'var(--factor-impact)',
  urgency: 'var(--factor-urgency)',
  corroboration: 'var(--factor-corroboration)',
}

/** Band thresholds are the contract's: high >= 0.75, medium >= 0.50. Colours are a one-hue ramp: a more certain item is a deeper blue. */
export const BAND_LABEL: Record<Band, string> = { high: 'High', medium: 'Medium', low: 'Low' }
export const BAND_COLOR: Record<Band, string> = { high: 'var(--band-high)', medium: 'var(--band-medium)', low: 'var(--band-low)' }

/** Pattern → colour. Risk semantics only: a leak is red, a mixed cause amber, reports-only is the "voice" violet. */
export const PATTERN_TONE: Record<string, string> = {
  physical_loss: 'crit',
  demand_plus_loss: 'warn',
  demand_surge: 'flow',
  data_artifact: 'ops',
  report_driven_unverified: 'voice',
  normal: 'ok',
}

export const CREW_LABEL: Record<string, string> = {
  acoustic_survey: 'Acoustic survey',
  excavation_repair: 'Excavation / repair',
  pressure_survey: 'Pressure survey',
  meter_audit: 'Meter audit',
}

export const ROLE_ORDER: RoleName[] = ['temporal', 'hydraulic', 'reports', 'impact']
export const ROLE_TITLE: Record<RoleName, string> = { temporal: 'Temporal / NRW anomaly', hydraulic: 'Hydraulic stress', reports: 'Citizen reports', impact: 'Impact' }
export const ROLE_TONE: Record<RoleName, string> = { temporal: 'flow', hydraulic: 'pressure', reports: 'voice', impact: 'ops' }

/* ---------- formatting ---------- */

export const f2 = (n: number) => n.toFixed(2)
export const shortId = (dmaId: string) => dmaId.replace('DMA-', '')
export const human = (s: string) => s.replace(/_/g, ' ')

/** "2025-12-02T02:00:00Z" -> "02 Dec 02:00 UTC". Every platform time is UTC unless it says BST. */
const stampFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hour12: false })
export const utcStamp = (iso: string) => `${stampFmt.format(new Date(iso))} UTC`

/* ---------- data ---------- */

/**
 * GET /api/queue, polled every `intervalMs` and refetched when the platform's data changes (`stateVersion`).
 * The last good queue stays on screen while a refetch runs; `refreshing` turns true only when a fetch is
 * slow enough that the user would otherwise think the page is current, so a fast poll never flickers.
 */
export function useQueue(stateVersion: unknown, intervalMs = 5_000) {
  const [queue, setQueue] = useState<Queue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [lastOkAt, setLastOkAt] = useState<number | null>(null)

  useEffect(() => {
    let alive = true
    let inflight = 0
    const load = () => {
      const id = ++inflight
      const slow = setTimeout(() => alive && id === inflight && setRefreshing(true), 350)
      fetch('/api/queue')
        .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${(await r.text()).slice(0, 200)}`))))
        .then((q: Queue) => {
          if (!alive || id !== inflight) return
          setQueue(q)
          setError(null)
          setLastOkAt(Date.now())
        })
        .catch((e: Error) => alive && id === inflight && setError(e.message))
        .finally(() => {
          clearTimeout(slow)
          if (alive && id === inflight) setRefreshing(false)
        })
    }
    load()
    const timer = setInterval(load, intervalMs)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [stateVersion, intervalMs])

  return { queue, error, refreshing, lastOkAt }
}
