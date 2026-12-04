import { useEffect, useState } from 'react'

export type Reason = { code: string; field: string | null; message: string }
export type Warning = { row_number: number | null; code: string; message: string }

export type Batch = {
  batch_id: string
  entity: string
  filename: string
  source: string
  received_at: string
  accepted: number
  rejected: number
  warnings: Warning[]
  quirks: Record<string, number>
  duration_ms: number
  db_sync: 'synced' | 'memory_only' | 'failed' | 'deferred' | 'pending'
}

export type Rejection = {
  batch_id: string
  entity: string
  filename: string
  received_at: string
  row_number: number
  reasons: Reason[]
  row_preview: Record<string, string>
}

export type DbState = { status: 'connected' | 'schema_missing' | 'unreachable' | 'disabled' | 'unknown'; detail: string; checked_at: string | null; pending_sync: boolean }

export type Summary = {
  entities: { entity: string; label: string; schema: string; rows: number; by_source: Record<string, number>; rejected: number; last_batch: string | null }[]
  totals: { accepted: number; rejected_rows: number; batches: number; source_types: number; generated_metric_rows: number; starter_metric_rows: number; ground_truth_quarantined: number }
  quirks: Record<string, number>
  clock: { now: string | null; local: string | null; basis: string | null }
  db: DbState
  state_version: number
  loaded_from: string
}

export type Metric = {
  dma_id: string
  ts: string
  obs_kind: 'daily' | 'intraday_check' | 'flag_overlay'
  metered_consumption_kl: number | null
  night_flow_kl_h: number | null
  inflow_kl?: number | null
  data_quality_flags: string[]
  source: string
  is_generated: boolean
}

export type Dma = {
  dma_id: string
  name: string
  zone_code: string
  centroid_lat: number
  centroid_lon: number
  population_est: number | null
  pipe_km_est: number | null
  boundary: { geometry: { type: 'Polygon'; coordinates: number[][][] }; generated: boolean } | null
  critical_sites: { site_id: string; name: string; site_type: string; lat: number; lon: number }[]
  metric_rows: { starter: number; generated: number; other: number }
}

export type UploadResult = Batch & { error: string | null; rejections: Omit<Rejection, 'batch_id' | 'entity' | 'filename' | 'received_at'>[] }
export type HoldoutResult = { batch: Batch; rows: { dma_id: string; ts: string; night_flow_kl_h: number; imputed: { field: string; value: unknown; from: string }[] }[] }

/** GET a JSON endpoint; refetches when `key` changes or every `intervalMs`. Keeps the last good data while refetching. */
export function useApi<T>(path: string | null, key: unknown = 0, intervalMs = 0) {
  // data is kept with the path it came from, so switching path never shows the previous path's data
  const [state, setState] = useState<{ path: string; data: T } | null>(null)
  const [error, setError] = useState<{ path: string; message: string } | null>(null)
  useEffect(() => {
    if (!path) return
    let alive = true
    const load = () =>
      fetch(path)
        .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${(await r.text()).slice(0, 200)}`))))
        .then((d: T) => alive && (setState({ path, data: d }), setError(null)))
        .catch((e: Error) => alive && setError({ path, message: e.message }))
    load()
    const id = intervalMs ? setInterval(load, intervalMs) : undefined
    return () => {
      alive = false
      if (id) clearInterval(id)
    }
  }, [path, key, intervalMs])
  return { data: state?.path === path ? state.data : null, error: error?.path === path ? error.message : null }
}

export async function post<T>(path: string, body?: FormData): Promise<T> {
  const r = await fetch(path, { method: 'POST', body })
  if (r.status === 413) throw new Error('The file is larger than the 2 MB limit.')
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`)
  return r.json()
}

/* ---------- provenance: one colour per source family, the same everywhere ---------- */

export type Prov = 'starter' | 'generated' | 'other'
export const provOf = (source: string): Prov => (source === 'starter' ? 'starter' : source.startsWith('generated') ? 'generated' : 'other')
export const PROV_LABEL: Record<Prov, string> = { starter: 'Organizer data', generated: 'Generated history', other: 'Test & uploads' }
export const PROV_COLOR: Record<Prov, string> = { starter: 'var(--prov-starter)', generated: 'var(--prov-generated)', other: 'var(--prov-other)' }
export const SOURCE_LABEL: Record<string, string> = {
  starter: 'Organizer starter files',
  generated_v1: 'Generated (generated_v1)',
  holdout: 'Holdout self-test',
  upload: 'Uploaded',
  sample_test: 'Organizer test file',
}

/* ---------- formatting (all times shown are UTC unless they say BST) ---------- */

const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const dayYearFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC', hour12: false })
export const fmtDay = (iso: string) => dayFmt.format(new Date(iso))
export const fmtDayYear = (iso: string) => dayYearFmt.format(new Date(iso))
export const fmtTime = (iso: string) => `${timeFmt.format(new Date(iso))} UTC`
export const fmtStamp = (iso: string) => {
  const d = new Date(iso)
  return iso.endsWith('T00:00:00Z') ? dayYearFmt.format(d) : `${dayYearFmt.format(d)}, ${timeFmt.format(d)} UTC`
}
export const fmtNum = (n: number, digits = 1) => n.toLocaleString('en-US', { maximumFractionDigits: digits })

/** Wall-clock age of an ingest event, e.g. "12 s ago". */
export function ago(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${Math.round(s / 86400)} d ago`
}
