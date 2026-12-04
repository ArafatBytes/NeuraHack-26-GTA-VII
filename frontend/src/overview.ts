import { useEffect, useState } from 'react'

/* Per-DMA facts from GET /api/overview: rows of the Data_Pack and direct computations on them. */

export type OverviewDma = {
  dma_id: string
  name: string
  centroid_lat: number
  centroid_lon: number
  population_est: number | null
  pipe_km_est: number | null
  latest: { ts: string; night_flow_kl_h: number; baseline_night_flow_kl_h: number | null; night_flow_uplift_pct: number | null; flags: string[] } | null
  apparent_loss_recent: { from: string | null; to: string | null; min_kl_day: number | null; max_kl_day: number | null } | null
  flagged_rows: { ts: string; flags: string[] }[]
  reports: {
    window_h: number
    in_window: number
    explicit_duplicates_in_window: number
    total: number
    items: { report_id: string; ts: string; channel: string; text: string; language: string; duplicate_of: string | null }[]
  }
  open_work_orders: { wo_id: string; type: string; status: string; opened_at: string; sla_hours_remaining: number | null; age_days: number | null }[]
  pressure: { event_id: string; ts_start: string; ts_end: string | null; severity: string; pressure_kpa: number; sensor_id: string | null; feed_status: string | null } | null
  critical_sites: { site_id: string; name: string; site_type: string; distance_m: number }[]
}

export type Overview = {
  clock: { now: string | null; local: string | null; basis: string | null }
  dmas: OverviewDma[]
  crews_available: { crew_id: string; crew_name: string; crew_type: string; max_jobs_per_shift: number | null }[]
  pressure_events: { event_id: string; dma_id: string; ts_start: string; ts_end: string | null; severity: string; pressure_kpa: number; feed_status: string | null }[]
  work_orders: { wo_id: string; dma_id: string; type: string; status: string; opened_at: string; sla_hours_remaining: number | null }[]
}

export type MetricRow = { ts: string; night_flow_kl_h: number | null; inflow_kl?: number | null; metered_consumption_kl: number | null; source: string; data_quality_flags: string[] }

/** Fetch once, and again whenever the platform's data changes (`version`). */
export function useJson<T>(path: string, version: unknown) {
  const [data, setData] = useState<T | null>(null)
  useEffect(() => {
    let alive = true
    fetch(path)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: T) => alive && setData(d))
      .catch(() => undefined) // keep the last good data; the page shows API status elsewhere
    return () => {
      alive = false
    }
  }, [path, version])
  return data
}

/** Display classification of a measured value (night flow against the DMA's own baseline), not a verdict. */
export const upliftLevel = (pct: number | null | undefined) => (pct == null ? 0 : pct >= 40 ? 1 : pct >= 10 ? 0.7 : 0)

const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
export const fmtDayShort = (iso: string) => dayFmt.format(new Date(iso))
export const signed = (n: number) => `${n > 0 ? '+' : ''}${Math.round(n)}%`

/** One line per DMA for the hero tags, built only from its own data. */
export function noteFor(d: OverviewDma) {
  const up = d.latest?.night_flow_uplift_pct
  if (up != null && up >= 10) return `night flow ${signed(up)} vs own baseline`
  const flag = d.flagged_rows[d.flagged_rows.length - 1]
  if (flag) return `${flag.flags.join(', ')} flag on ${fmtDayShort(flag.ts)}`
  const leak = d.open_work_orders.find((w) => w.type === 'suspected_leak')
  if (leak) return `suspected-leak work order ${leak.wo_id} open`
  const facts = [d.population_est != null && `${d.population_est.toLocaleString('en-US')} people`, d.pipe_km_est != null && `${d.pipe_km_est} km of pipe`].filter(Boolean)
  return facts.length ? facts.join(' · ') : 'population and pipe length not available'
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯'
export const bn = (n: number | string) => String(n).replace(/\d/g, (c) => BN_DIGITS[Number(c)])
