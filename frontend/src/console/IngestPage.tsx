import {
  AlertTriangle, Ban, CheckCircle2, ChartLine, ClipboardList, Clock3, Database, FileCheck2, FileWarning, FlaskConical, Gauge, HardHat, Hospital,
  Languages, Layers, Map as MapIcon, MapPinned, MessagesSquare, RefreshCw, RotateCcw, ShieldCheck, Table2, Upload, type LucideIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from 'react'
import { tone, type Health } from '../shared'
import {
  ago, fmtDayYear, fmtNum, fmtStamp, post, PROV_COLOR, PROV_LABEL, provOf, SOURCE_LABEL, useApi,
  type Batch, type Dma, type HoldoutResult, type Metric, type Prov, type Rejection, type Summary, type UploadResult,
} from './api'
import MetricChart, { METRICS, type MetricDef } from './MetricChart'

const ENTITY_STYLE: Record<string, { icon: LucideIcon; tone: string }> = {
  dma_master: { icon: MapPinned, tone: 'flow' },
  dma_metrics: { icon: ChartLine, tone: 'flow' },
  citizen_reports: { icon: MessagesSquare, tone: 'voice' },
  work_orders: { icon: ClipboardList, tone: 'ops' },
  pressure_events: { icon: Gauge, tone: 'pressure' },
  critical_sites: { icon: Hospital, tone: 'ops' },
  crews: { icon: HardHat, tone: 'ops' },
  landmark_gazetteer: { icon: Languages, tone: 'voice' },
  dma_boundaries: { icon: MapIcon, tone: 'pressure' },
}

const UPLOAD_ENTITIES = ['auto', 'dma_metrics', 'citizen_reports', 'work_orders', 'pressure_events', 'critical_sites', 'crews', 'landmark_gazetteer', 'dma_master', 'dma_boundaries']

/* ---------- small pieces ---------- */

function Card({ children, className = '', style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return (
    <section className={`card min-w-0 rounded-3xl p-5 md:p-7 ${className}`} style={style}>
      {children}
    </section>
  )
}

function CardHead({ icon: Icon, toneName, title, sub, right }: { icon: LucideIcon; toneName: string; title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3" style={tone(toneName)}>
      <div className="flex items-start gap-3.5">
        <span className="chip-icon size-10 shrink-0">
          <Icon className="size-[18px]" />
        </span>
        <div>
          <h2 className="text-[19px] font-semibold tracking-[-0.02em]">{title}</h2>
          {sub && <p className="mt-0.5 text-[13.5px] text-ink/60">{sub}</p>}
        </div>
      </div>
      {right}
    </div>
  )
}

function Btn({ onClick, busy, icon: Icon, children, primary, disabled }: { onClick: () => void; busy?: boolean; icon: LucideIcon; children: ReactNode; primary?: boolean; disabled?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy || disabled}
      className={`flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold transition duration-200 disabled:cursor-not-allowed disabled:opacity-55 ${
        primary ? 'bg-brand shadow-[0_10px_24px_-12px_var(--color-accent)] hover:-translate-y-0.5' : 'border border-ink/12 bg-surface text-ink/85 hover:border-ink/25 hover:text-ink'
      }`}
    >
      <Icon className={`size-4 ${busy ? 'animate-spin' : ''}`} />
      {children}
    </button>
  )
}

/** Thin segmented bar (one whole split by source). Names and counts sit in the legend below it. */
function SourceBar({ bySource }: { bySource: Record<string, number> }) {
  const total = Object.values(bySource).reduce((a, b) => a + b, 0)
  const parts = Object.entries(bySource).sort(([a], [b]) => ['starter', 'generated', 'other'].indexOf(provOf(a)) - ['starter', 'generated', 'other'].indexOf(provOf(b)))
  return (
    <div>
      <div className="flex h-2 gap-0.5" role="img" aria-label={parts.map(([s, n]) => `${SOURCE_LABEL[s] ?? s}: ${n}`).join(', ')}>
        {parts.map(([s, n]) => (
          <span key={s} className="rounded-full" style={{ width: `${(n / total) * 100}%`, minWidth: 6, background: PROV_COLOR[provOf(s)] }} title={`${SOURCE_LABEL[s] ?? s}: ${n}`} />
        ))}
      </div>
      <ul className="mt-2.5 space-y-1 text-[12px] text-ink/65">
        {parts.map(([s, n]) => (
          <li key={s} className="flex items-center gap-2">
            <span className="size-2 rounded-full" style={{ background: PROV_COLOR[provOf(s)] }} />
            <span className="flex-1">{SOURCE_LABEL[s] ?? s}</span>
            <span className="font-mono tabular-nums text-ink/80">{n}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Stat({ label, value, sub, toneName, icon: Icon }: { label: string; value: ReactNode; sub?: ReactNode; toneName: string; icon: LucideIcon }) {
  return (
    <div className="card rounded-2xl p-4.5" style={tone(toneName)}>
      <div className="flex items-center justify-between">
        <p className="text-[12.5px] font-medium text-ink/60">{label}</p>
        <Icon className="size-4" style={{ color: 'var(--tone)' }} />
      </div>
      <p className="mt-2 font-display text-[28px] leading-none font-bold tracking-[-0.03em]">{value}</p>
      {sub && <p className="mt-1.5 text-[12px] leading-snug text-ink/55">{sub}</p>}
    </div>
  )
}

const SYNC_STYLE: Record<string, string> = { synced: 'ok', memory_only: 'warn', failed: 'crit', deferred: 'warn', pending: 'ink' }
const SYNC_TEXT: Record<string, string> = { synced: 'in Supabase', memory_only: 'memory only', failed: 'write failed', deferred: 'memory only', pending: 'pending' }

/* ---------- database banner ---------- */

function DbBanner({ db, onReconnect, busy }: { db: Summary['db']; onReconnect: () => void; busy: boolean }) {
  if (db.status === 'connected' && !db.pending_sync) return null
  const tone_ = db.status === 'unreachable' ? 'crit' : 'warn'
  const text: Record<string, ReactNode> = {
    connected: <>Supabase is back. Some rows exist only in memory; they sync on the next check or when you press Sync now.</>,
    schema_missing: (
      <>
        Supabase answers, but its tables are not installed, so the platform is running from memory: everything works, and a restart reloads the Data_Pack. To persist data, run{' '}
        <code className="font-mono text-[12.5px]">supabase/schema.sql</code> once in the Supabase SQL editor, then press Reconnect.
      </>
    ),
    unreachable: <>Supabase cannot be reached ({db.detail}). The platform keeps serving from memory and retries every 30 seconds.</>,
    disabled: <>No Supabase credentials are configured, so data lives in memory only. Set them in .env to persist.</>,
    unknown: <>Checking the database…</>,
  }
  return (
    <div className="mt-6 flex flex-wrap items-center gap-4 rounded-2xl border px-5 py-4" style={{ borderColor: `color-mix(in srgb, var(--color-${tone_}) 35%, transparent)`, background: `color-mix(in srgb, var(--color-${tone_}) 7%, transparent)` }}>
      <AlertTriangle className="size-5 shrink-0" style={{ color: `var(--color-${tone_})` }} />
      <p className="min-w-60 flex-1 text-[14px] leading-relaxed text-ink/80">{text[db.status]}</p>
      {db.status !== 'disabled' && (
        <Btn onClick={onReconnect} busy={busy} icon={RefreshCw}>
          {db.status === 'connected' ? 'Sync now' : 'Reconnect'}
        </Btn>
      )}
    </div>
  )
}

/* ---------- data explorer ---------- */

function Explorer({ dmas, version }: { dmas: Dma[]; version: number }) {
  const [dma, setDma] = useState('DMA-GUL-014')
  const [metric, setMetric] = useState<MetricDef>(METRICS[0])
  const [table, setTable] = useState(false)
  const { data: rows, error: rowsError } = useApi<Metric[]>(`/api/dmas/${dma}/metrics`, version)
  const sel = dmas.find((d) => d.dma_id === dma)

  return (
    <Card>
      <CardHead
        icon={ChartLine}
        toneName="flow"
        title="History explorer"
        sub={sel ? `Every metric row of ${sel.dma_id}: ${sel.metric_rows.generated} generated days anchor the baseline, then the organizer’s own ${sel.metric_rows.starter} row${sel.metric_rows.starter === 1 ? '' : 's'}, untouched.` : 'Every metric row of one DMA.'}
        right={
          <button type="button" onClick={() => setTable(!table)} aria-pressed={table} className="flex h-9 items-center gap-2 rounded-lg border border-ink/12 px-3 text-[13px] font-medium text-ink/75 hover:text-ink">
            <Table2 className="size-4" />
            {table ? 'Show chart' : 'Show table'}
          </button>
        }
      />
      {/* filters: one row above everything they scope */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {dmas.map((d) => (
          <button
            key={d.dma_id}
            type="button"
            onClick={() => setDma(d.dma_id)}
            aria-pressed={d.dma_id === dma}
            className={`rounded-lg border px-3 py-1.5 text-left transition-colors duration-200 ${d.dma_id === dma ? 'border-accent/50 bg-accent/10' : 'border-ink/10 hover:border-ink/25'}`}
          >
            <span className="block font-mono text-[11.5px] font-semibold">{d.dma_id}</span>
            <span className="block text-[11.5px] text-ink/55">{d.name}</span>
          </button>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-1 rounded-xl border border-ink/10 bg-ink/[0.03] p-1" role="group" aria-label="Metric">
        {METRICS.map((m) => (
          <button key={m.key} type="button" onClick={() => setMetric(m)} aria-pressed={m === metric}
            className={`rounded-lg px-3.5 py-1.5 text-[13px] font-medium transition-colors duration-200 ${m === metric ? 'bg-surface text-ink shadow-sm' : 'text-ink/60 hover:text-ink'}`}>
            {m.label}
          </button>
        ))}
        {sel && (
          <span className="ml-auto pr-2 font-mono text-[11.5px] text-ink/55">
            {sel.metric_rows.starter} organizer · {sel.metric_rows.generated} generated{sel.metric_rows.other ? ` · ${sel.metric_rows.other} other` : ''}
          </span>
        )}
      </div>
      {!rows ? (
        <p className="py-16 text-center text-[14px] text-ink/55">{rowsError ? `Could not load rows: ${rowsError}` : 'Loading rows…'}</p>
      ) : table ? (
        <div className="max-h-[340px] overflow-auto rounded-xl border border-ink/10">
          <table className="w-full text-left text-[13px]">
            <thead className="sticky top-0 bg-surface text-[11.5px] tracking-wide text-ink/55 uppercase">
              <tr>
                {['Date', 'Night flow kL/h', 'Inflow kL', 'Metered kL', 'Apparent loss kL', 'Flags', 'Source'].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...rows].reverse().map((m) => {
                const loss = METRICS[3].get(m)
                return (
                  <tr key={m.ts + m.obs_kind} className="border-t border-ink/[0.06]">
                    <td className="px-3 py-1.5 whitespace-nowrap">{fmtStamp(m.ts)}</td>
                    <td className="px-3 py-1.5">{m.night_flow_kl_h ?? '—'}</td>
                    <td className="px-3 py-1.5">{m.inflow_kl ?? '—'}</td>
                    <td className="px-3 py-1.5">{m.metered_consumption_kl ?? '—'}</td>
                    <td className="px-3 py-1.5">{loss == null ? '—' : fmtNum(loss, 2)}</td>
                    <td className="px-3 py-1.5 font-mono text-[12px]">{m.data_quality_flags.join(' | ')}</td>
                    <td className="px-3 py-1.5">
                      <span className="flex items-center gap-2">
                        <span className="size-2 rounded-full" style={{ background: PROV_COLOR[provOf(m.source)] }} />
                        {SOURCE_LABEL[m.source] ?? m.source}
                      </span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <MetricChart rows={rows} metric={metric} />
      )}
    </Card>
  )
}

/* ---------- geometry ---------- */

function Footprint({ d }: { d: Dma }) {
  if (!d.boundary) return null
  const ring = d.boundary.geometry.coordinates[0]
  const lons = ring.map((p) => p[0])
  const lats = ring.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)]
  const k = Math.cos((d.centroid_lat * Math.PI) / 180) // metres per degree of longitude shrink with latitude
  const S = 100
  const pad = 10
  const sx = (lon: number) => pad + ((lon - x0) / (x1 - x0)) * (S - 2 * pad)
  const sy = (lat: number) => pad + ((y1 - lat) / (y1 - y0)) * (S - 2 * pad) * ((y1 - y0) / ((x1 - x0) * k))
  const gen = d.boundary.generated
  const siteColor: Record<string, string> = { hospital: 'var(--color-crit)', clinic: 'var(--color-ops)', school: 'var(--color-voice)', other: 'var(--color-ink)' }
  return (
    <svg viewBox={`0 0 ${S} ${S}`} className="size-full" role="img" aria-label={`${d.dma_id} boundary, ${gen ? 'generated square' : 'supplied by the organizers'}, ${d.critical_sites.length} critical sites`}>
      <path
        d={'M' + ring.map((p) => `${sx(p[0]).toFixed(1)},${sy(p[1]).toFixed(1)}`).join('L') + 'Z'}
        fill={gen ? 'transparent' : 'color-mix(in srgb, var(--prov-starter) 14%, transparent)'}
        stroke={gen ? 'var(--prov-generated)' : 'var(--prov-starter)'}
        strokeWidth="1.6"
        strokeDasharray={gen ? '4 3' : undefined}
      />
      <circle cx={sx(d.centroid_lon)} cy={sy(d.centroid_lat)} r="2" className="fill-ink/50" />
      {d.critical_sites.map((s) => (
        <g key={s.site_id}>
          <title>{`${s.name} (${s.site_type})`}</title>
          <circle cx={sx(s.lon)} cy={sy(s.lat)} r="4.5" fill={siteColor[s.site_type] ?? siteColor.other} stroke="var(--color-surface)" strokeWidth="2" />
        </g>
      ))}
    </svg>
  )
}

function Geometry({ dmas }: { dmas: Dma[] }) {
  const supplied = dmas.filter((d) => d.boundary && !d.boundary.generated).length
  const types = [...new Set(dmas.flatMap((d) => d.critical_sites.map((s) => s.site_type)))]
  const siteColor: Record<string, string> = { hospital: 'var(--color-crit)', clinic: 'var(--color-ops)', school: 'var(--color-voice)', other: 'var(--color-ink)' }
  return (
    <Card>
      <CardHead
        icon={MapIcon}
        toneName="pressure"
        title="DMA geometry"
        sub={`${supplied} of ${dmas.length} polygons came with the Data_Pack. The other ${dmas.length - supplied} are squares of the same size around each centroid, labelled generated.`}
      />
      <div className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[12.5px] text-ink/70">
        <span className="flex items-center gap-2">
          <span className="h-3 w-5 rounded-sm border-[1.6px]" style={{ borderColor: 'var(--prov-starter)', background: 'color-mix(in srgb, var(--prov-starter) 14%, transparent)' }} />
          Supplied polygon
        </span>
        <span className="flex items-center gap-2">
          <span className="h-3 w-5 rounded-sm border-[1.6px] border-dashed" style={{ borderColor: 'var(--prov-generated)' }} />
          Generated square
        </span>
        {types.map((t) => (
          <span key={t} className="flex items-center gap-2 capitalize">
            <span className="size-2.5 rounded-full" style={{ background: siteColor[t] ?? siteColor.other }} />
            {t}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {dmas.map((d) => (
          <div key={d.dma_id} className="rounded-2xl border border-ink/10 p-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="font-mono text-[11px] font-semibold">{d.dma_id}</p>
              <p className="text-[10.5px] text-ink/50">{d.boundary?.generated ? 'generated' : 'supplied'}</p>
            </div>
            <div className="mx-auto my-1 aspect-square max-w-[120px]">
              <Footprint d={d} />
            </div>
            <p className="truncate text-[12px] font-medium" title={d.name}>{d.name}</p>
            <p className="text-[11.5px] text-ink/55">
              {d.population_est?.toLocaleString('en-US') ?? '—'} people · {d.critical_sites.length} critical site{d.critical_sites.length === 1 ? '' : 's'}
            </p>
          </div>
        ))}
      </div>
    </Card>
  )
}

/* ---------- upload ---------- */

function UploadPanel({ onDone }: { onDone: () => void }) {
  const [entity, setEntity] = useState('auto')
  const [file, setFile] = useState<File | null>(null)
  const [drag, setDrag] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<UploadResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const send = async () => {
    if (!file) return
    setBusy(true)
    setError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('entity', entity)
    try {
      setResult(await post<UploadResult>('/api/ingest/upload', fd))
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    if (e.dataTransfer.files[0]) setFile(e.dataTransfer.files[0])
  }

  return (
    <Card>
      <CardHead icon={Upload} toneName="voice" title="Ingest a file" sub="CSV, JSON or GeoJSON up to 2 MB. Same validation as the baseline load." />
      <div
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        role="button"
        tabIndex={0}
        aria-label="Choose a file to ingest"
        className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-7 text-center transition-colors duration-200 ${drag ? 'border-accent bg-accent/5' : 'border-ink/15 hover:border-ink/30'}`}
      >
        <Upload className="size-6 text-accent" />
        <p className="mt-2 text-[14px] font-medium">{file ? file.name : 'Drop a file here, or click to choose'}</p>
        <p className="mt-0.5 text-[12px] text-ink/55">{file ? `${(file.size / 1024).toFixed(1)} KB` : 'for example Data_Pack/samples/invalid_ingest.csv'}</p>
        <input ref={input} type="file" accept=".csv,.json,.geojson" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[13px] text-ink/70">
          Entity
          <select value={entity} onChange={(e) => setEntity(e.target.value)} className="h-10 rounded-xl border border-ink/12 bg-surface px-3 font-mono text-[12.5px] text-ink">
            {UPLOAD_ENTITIES.map((e) => (
              <option key={e} value={e}>
                {e === 'auto' ? 'auto-detect from columns' : e}
              </option>
            ))}
          </select>
        </label>
        <Btn onClick={send} busy={busy} disabled={!file} icon={FileCheck2} primary>
          Validate & ingest
        </Btn>
      </div>
      {error && <p className="mt-4 text-[13px] text-crit">{error}</p>}
      {result && (
        <div className="mt-5 rounded-2xl border border-ink/10 p-4">
          <p className="text-[13.5px]">
            <span className="font-mono font-semibold">{result.filename}</span> → <span className="font-mono">{result.entity}</span>
          </p>
          {result.error ? (
            <p className="mt-2 text-[13.5px] text-crit">{result.error}</p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2 text-[12.5px] font-semibold">
              <span className="rounded-lg bg-ok/12 px-2.5 py-1 text-ok">{result.accepted} accepted</span>
              <span className="rounded-lg bg-crit/12 px-2.5 py-1 text-crit">{result.rejected} rejected</span>
              <span className="rounded-lg bg-warn/12 px-2.5 py-1 text-warn">{result.warnings.length} warnings</span>
            </div>
          )}
          {result.warnings.slice(0, 5).map((w, i) => (
            <p key={i} className="mt-2 text-[12.5px] text-ink/70">
              <span className="font-mono text-warn">{w.code}</span> {w.row_number ? `row ${w.row_number}: ` : ''}
              {w.message}
            </p>
          ))}
        </div>
      )}
    </Card>
  )
}

/* ---------- holdout self-test ---------- */

function HoldoutPanel({ onDone, loaded }: { onDone: () => void; loaded: number }) {
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<HoldoutResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setRes(await post<HoldoutResult>('/api/ingest/samples/holdout'))
      onDone()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Card>
      <CardHead
        icon={FlaskConical}
        toneName="pressure"
        title="Holdout self-test"
        sub="holdout_injection.csv carries only night flow. Missing fields are filled from the DMA’s last known row and the row is flagged estimated."
        right={
          <Btn onClick={run} busy={busy} icon={FlaskConical}>
            {res ? 'Run again' : 'Run self-test'}
          </Btn>
        }
      />
      {error && <p className="text-[13px] text-crit">{error}</p>}
      {res ? (
        <div className="space-y-3">
          {res.rows.map((r) => (
            <div key={r.dma_id} className="rounded-2xl border border-ink/10 p-4">
              <p className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-mono text-[13px] font-semibold">{r.dma_id}</span>
                <span className="text-[12.5px] text-ink/55">{fmtStamp(r.ts)}</span>
              </p>
              <p className="mt-1 text-[13px] text-ink/70">
                night flow <span className="font-semibold text-ink">{r.night_flow_kl_h} kL/h</span> (from the file)
              </p>
              <ul className="mt-2 space-y-1">
                {r.imputed.map((f) => (
                  <li key={f.field} className="flex flex-wrap items-center gap-2 text-[12.5px]">
                    <span className="rounded-md bg-warn/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-warn">imputed</span>
                    <span className="font-mono">{f.field}</span> = <span className="font-semibold">{JSON.stringify(f.value)}</span>
                    <span className="text-ink/50">← {f.from}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p className="text-[12.5px] text-ink/55">
            Ingested as batch <span className="font-mono">{res.batch.batch_id}</span>; the ground-truth tags in the file went to the validation-only store. Open {res.rows.map((r) => r.dma_id).join(' or ')} in the History explorer to see the new estimated rows.
          </p>
        </div>
      ) : (
        <p className="text-[13.5px] text-ink/60">
          {loaded
            ? `Already run: ${loaded} holdout row${loaded === 1 ? ' is' : 's are'} in the metrics (see Ingest batches). Run again to see the imputed fields; Reset to baseline removes them.`
            : 'Not run since the last reset. Running it adds the file’s rows to the metrics; Reset to baseline removes them.'}
        </p>
      )}
    </Card>
  )
}

/* ---------- logs ---------- */

function Rejections({ rows, total }: { rows: Rejection[]; total: number }) {
  return (
    <Card>
      <CardHead
        icon={Ban}
        toneName="crit"
        title="Rejection log"
        sub="Rows that failed schema or reference checks. Nothing from them reached the platform. Previews are PII-redacted."
        right={<span className="rounded-full bg-crit/10 px-3 py-1 font-mono text-[12px] font-semibold text-crit">{rows.length < total ? `${rows.length} of ${total}` : total} rows</span>}
      />
      {rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-ink/15 px-6 py-10 text-center">
          <ShieldCheck className="mx-auto size-7 text-ok" />
          <p className="mt-3 text-[14.5px] font-medium">No rejected rows since the last reset.</p>
          <p className="mt-1 text-[13px] text-ink/55">Replay the organizers’ invalid_ingest.csv to watch every bad row get caught.</p>
        </div>
      ) : (
        <div className="max-h-[460px] space-y-2.5 overflow-auto pr-1">
          {rows.map((r, i) => (
            <div key={`${r.batch_id}-${r.row_number}-${i}`} className="rounded-2xl border border-ink/10 p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-[13px]">
                  <span className="font-mono font-semibold">{r.filename}</span>
                  <span className="text-ink/55">{r.row_number ? ` · row ${r.row_number}` : ' · whole file'} · {r.entity}</span>
                </p>
                <p className="text-[12px] text-ink/50" title={r.received_at}>
                  {ago(r.received_at)}
                </p>
              </div>
              <ul className="mt-2 space-y-1.5">
                {r.reasons.map((x, j) => (
                  <li key={j} className="flex flex-wrap items-center gap-2 text-[13px]">
                    <span className="rounded-md bg-crit/12 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-crit">{x.code}</span>
                    <span className="text-ink/80">{x.message}</span>
                  </li>
                ))}
              </ul>
              {Object.keys(r.row_preview).length > 0 && (
                <p className="mt-2.5 overflow-x-auto rounded-lg bg-ink/[0.04] px-3 py-2 font-mono text-[11.5px] whitespace-nowrap text-ink/65">
                  {Object.entries(r.row_preview)
                    .map(([k, v]) => `${k}=${v === '' ? '∅' : v}`)
                    .join('  ')}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

function Batches({ rows, now }: { rows: Batch[]; now: number }) {
  return (
    <Card>
      <CardHead icon={Layers} toneName="flow" title="Ingest batches" sub="Every file the platform has read, newest first. Times are wall-clock." />
      <div className="max-h-[460px] overflow-auto">
        <table className="w-full text-left text-[13px]">
          <thead className="sticky top-0 bg-surface text-[11.5px] tracking-wide text-ink/55 uppercase">
            <tr>
              {['File', 'Entity', 'Accepted', 'Rejected', 'Warnings', 'Time', 'Stored', 'Received'].map((h) => (
                <th key={h} className="px-2 py-2 font-medium whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((b) => (
              <tr key={b.batch_id} className="border-t border-ink/[0.06]">
                <td className="max-w-[220px] truncate px-2 py-2 font-mono text-[12px]" title={`${b.filename} · ${b.batch_id}`}>{b.filename}</td>
                <td className="px-2 py-2 font-mono text-[12px] text-ink/70">{b.entity}</td>
                <td className="px-2 py-2 font-semibold text-ok">{b.accepted}</td>
                <td className={`px-2 py-2 font-semibold ${b.rejected ? 'text-crit' : 'text-ink/40'}`}>{b.rejected}</td>
                <td className={`px-2 py-2 ${b.warnings.length ? 'text-warn' : 'text-ink/40'}`}>{b.warnings.length}</td>
                <td className="px-2 py-2 text-ink/60 whitespace-nowrap">{b.duration_ms} ms</td>
                <td className="px-2 py-2 whitespace-nowrap">
                  <span className="flex items-center gap-1.5 text-[12px]">
                    <span className="size-1.5 rounded-full" style={{ background: `var(--color-${SYNC_STYLE[b.db_sync] ?? 'ink'})` }} />
                    {SYNC_TEXT[b.db_sync] ?? b.db_sync}
                  </span>
                </td>
                <td className="px-2 py-2 text-ink/55 whitespace-nowrap" title={b.received_at}>{ago(b.received_at, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

function Quirks({ quirks, truth }: { quirks: Record<string, number>; truth: number }) {
  const list = Object.entries(quirks)
  return (
    <Card>
      <CardHead icon={FileWarning} toneName="ops" title="Data quirks handled" sub="The Data_Pack is not pre-cleaned. These are the documented quirks the ingest corrected, counted from the rows it read." />
      <ul className="space-y-2">
        {list.map(([q, n]) => (
          <li key={q} className="flex items-start gap-3 rounded-xl border border-ink/[0.08] px-3.5 py-2.5 text-[13.5px]">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
            <span className="flex-1 text-ink/80">{q}</span>
            <span className="font-mono font-semibold tabular-nums">{n}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 rounded-xl bg-accent/[0.07] px-4 py-3 text-[13px] leading-relaxed text-ink/75">
        <span className="font-semibold text-ink">{truth} ground-truth tags</span> were split off at ingest into a validation-only store. No ranking code can read them, as section 12 of the brief requires.
      </p>
    </Card>
  )
}

/* ---------- page ---------- */

export default function IngestPage({ health }: { health: Health | null }) {
  const [rev, setRev] = useState(0)
  const bump = () => setRev((r) => r + 1)
  const version = health?.ingest.state_version ?? 0
  const { data: s } = useApi<Summary>('/api/ingest/summary', `${rev}-${version}`, 5_000)
  const { data: batches } = useApi<Batch[]>('/api/ingest/batches?limit=100', `${rev}-${version}`, 5_000)
  const { data: rejections } = useApi<Rejection[]>('/api/ingest/rejections?limit=300', `${rev}-${version}`, 5_000)
  const { data: dmas } = useApi<Dma[]>('/api/dmas', `${rev}-${version}`)
  const [busy, setBusy] = useState<string | null>(null)
  const [resets, setResets] = useState(0)
  const [flash, setFlash] = useState<{ tone: string; text: string } | null>(null)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(id)
  }, [])

  const act = async (name: string, fn: () => Promise<string>) => {
    setBusy(name)
    try {
      setFlash({ tone: 'ok', text: await fn() })
    } catch (e) {
      setFlash({ tone: 'crit', text: (e as Error).message })
    } finally {
      setBusy(null)
      bump()
    }
  }
  const replayInvalid = () =>
    act('invalid', async () => {
      const r = await post<UploadResult>('/api/ingest/samples/invalid')
      return `invalid_ingest.csv: ${r.rejected} of ${r.accepted + r.rejected} rows rejected and logged, ${r.accepted} accepted.`
    })
  const reset = () => {
    if (!window.confirm('Reset to baseline?\n\nThis clears uploads, test runs and the rejection log, then reloads the Data_Pack and the generated history.')) return
    act('reset', async () => {
      const r = await post<{ ms: number; summary: Summary }>('/api/admin/reset')
      setResets((n) => n + 1)
      const generated = r.summary.entities.reduce((a, e) => a + (e.by_source.generated_v1 ?? 0), 0)
      return `Reset in ${fmtNum(r.ms / 1000, 1)} s: ${r.summary.totals.accepted} rows reloaded — ${r.summary.totals.accepted - generated} from the Data_Pack, ${generated} generated and labelled.`
    })
  }
  const reconnect = () =>
    act('db', async () => {
      const r = await post<{ db: Summary['db']; synced: boolean; error?: string }>('/api/admin/db/reconnect')
      if (r.error) throw new Error(r.error)
      return r.synced ? 'Supabase connected; every row in memory is now stored.' : `Supabase still not usable: ${r.db.detail}.`
    })

  const generatedDays = useMemo(() => (s && dmas?.length ? Math.round(s.totals.generated_metric_rows / dmas.length) : null), [s, dmas])
  const metricsEntity = s?.entities.find((e) => e.entity === 'dma_metrics')

  return (
    <div className="pt-8">
      {/* header */}
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-2xl">
          <p className="label flex items-center gap-3">
            <span className="bg-brand rounded-full px-2.5 py-1 text-[11px] tracking-[0.1em]">PHASE 1</span>
            Data &amp; ingest
          </p>
          <h1 className="mt-4 text-[clamp(1.9rem,3.4vw,2.8rem)] leading-[1.05] font-bold tracking-[-0.035em]">Every row, checked against the organizers’ schemas.</h1>
          <p className="mt-3 text-[15.5px] leading-relaxed text-ink/65">
            {s ? `${s.entities.length} source types load` : 'Every source type loads'} through one validator. Quirks are corrected, bad rows are rejected with a reason, ground truth is quarantined, and the history is extended with labelled generated days.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Btn onClick={replayInvalid} busy={busy === 'invalid'} icon={FileWarning} primary>
            Replay invalid_ingest.csv
          </Btn>
          <Btn onClick={reset} busy={busy === 'reset'} icon={RotateCcw}>
            Reset to baseline
          </Btn>
        </div>
      </div>

      {flash && (
        <div className="mt-5 flex items-center gap-3 rounded-2xl border px-5 py-3 text-[14px]" style={{ borderColor: `color-mix(in srgb, var(--color-${flash.tone}) 35%, transparent)`, background: `color-mix(in srgb, var(--color-${flash.tone}) 7%, transparent)` }} role="status">
          {flash.tone === 'ok' ? <CheckCircle2 className="size-4 text-ok" /> : <AlertTriangle className="size-4 text-crit" />}
          <span className="flex-1">{flash.text}</span>
          <button type="button" onClick={() => setFlash(null)} className="text-[12.5px] text-ink/55 hover:text-ink">
            Dismiss
          </button>
        </div>
      )}
      {s && <DbBanner db={s.db} onReconnect={reconnect} busy={busy === 'db'} />}

      {!s ? (
        <p className="py-24 text-center text-ink/55">Loading ingest state…</p>
      ) : (
        <>
          {/* headline figures */}
          <div className="mt-7 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Rows accepted" value={s.totals.accepted.toLocaleString('en-US')} sub={`${s.totals.batches} batches read`} toneName="ok" icon={CheckCircle2} />
            <Stat label="Rows rejected" value={s.totals.rejected_rows} sub={s.totals.rejected_rows ? 'see the rejection log' : 'none since the last reset'} toneName="crit" icon={Ban} />
            <Stat label="Source types live" value={`${s.totals.source_types} / ${s.entities.length}`} sub="the brief asks for at least 2" toneName="flow" icon={Database} />
            <Stat label="Generated history" value={s.totals.generated_metric_rows} sub={generatedDays ? `${generatedDays} days × ${dmas?.length} DMAs, labelled generated_v1` : undefined} toneName="voice" icon={Layers} />
            <Stat label="Ground truth quarantined" value={s.totals.ground_truth_quarantined} sub="tags kept out of ranking" toneName="pressure" icon={ShieldCheck} />
            <Stat
              label="Platform clock"
              value={s.clock.now ? s.clock.local!.slice(11, 16) : '—'}
              sub={s.clock.now ? `BST, ${fmtDayYear(`${s.clock.local!.slice(0, 10)}T00:00:00Z`)} · from ${s.clock.basis?.split(' · ')[0]}` : 'no events yet'}
              toneName="ops"
              icon={Clock3}
            />
          </div>

          {/* every source type */}
          <h2 className="mt-12 mb-4 text-[22px] font-semibold tracking-[-0.02em]">Source types</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
            {s.entities.map((e) => {
              const st = ENTITY_STYLE[e.entity] ?? { icon: Database, tone: 'flow' }
              return (
                <div key={e.entity} className="card card-lift flex flex-col rounded-3xl p-5" style={tone(st.tone)}>
                  <div className="flex items-center justify-between">
                    <span className="chip-icon size-10">
                      <st.icon className="size-[18px]" />
                    </span>
                    {e.rejected > 0 && <span className="rounded-full bg-crit/10 px-2.5 py-1 text-[11.5px] font-semibold text-crit">{e.rejected} rejected</span>}
                  </div>
                  <h3 className="mt-4 text-[16.5px] font-semibold tracking-[-0.01em]">{e.label}</h3>
                  <p className="mt-0.5 font-mono text-[11px] text-ink/50">{e.schema}</p>
                  <p className="mt-3 font-display text-[32px] leading-none font-bold tracking-[-0.03em]">{e.rows.toLocaleString('en-US')}</p>
                  <p className="mt-1 mb-4 text-[12px] text-ink/55">rows held{e.last_batch ? ` · last read ${ago(e.last_batch, now)}` : ''}</p>
                  <div className="mt-auto">{e.rows > 0 && <SourceBar bySource={e.by_source} />}</div>
                </div>
              )
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12.5px] text-ink/60">
            {(Object.keys(PROV_LABEL) as Prov[]).map((k) => (
              <span key={k} className="flex items-center gap-2">
                <span className="size-2.5 rounded-full" style={{ background: PROV_COLOR[k] }} />
                {PROV_LABEL[k]}
              </span>
            ))}
            {metricsEntity && (
              <span className="text-ink/50">
                · metrics: {s.totals.starter_metric_rows} organizer rows, {s.totals.generated_metric_rows} generated
              </span>
            )}
          </div>

          <div className="mt-10">{dmas && <Explorer dmas={dmas} version={version + rev} />}</div>

          <div className="mt-6 grid items-start gap-6 xl:grid-cols-[1.15fr_0.85fr]">
            <Rejections rows={rejections ?? []} total={s.totals.rejected_rows} />
            <Quirks quirks={s.quirks} truth={s.totals.ground_truth_quarantined} />
          </div>

          <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
            <UploadPanel key={`u${resets}`} onDone={bump} />
            <HoldoutPanel key={`h${resets}`} onDone={bump} loaded={metricsEntity?.by_source.holdout ?? 0} />
          </div>

          <div className="mt-6">{dmas && <Geometry dmas={dmas} />}</div>
          <div className="mt-6">
            <Batches rows={batches ?? []} now={now} />
          </div>
        </>
      )}
    </div>
  )
}
