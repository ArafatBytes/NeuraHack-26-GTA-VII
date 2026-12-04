import {
  AlertTriangle, Ban, CheckCircle2, ChartLine, ClipboardList, Clock3, Database, FileCheck2, FileWarning, FlaskConical, Gauge, HardHat, Hospital,
  Languages, Layers, Map as MapIcon, MapPinned, MessagesSquare, RefreshCw, RotateCcw, ShieldCheck, Table2, Upload, X, type LucideIcon,
} from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { EASE, tone, useQueryParam, type Health } from '../shared'
import {
  ago, fmtDayYear, fmtNum, fmtStamp, post, PROV_COLOR, PROV_LABEL, provOf, SOURCE_LABEL, useApi,
  type Batch, type Dma, type HoldoutResult, type Metric, type Prov, type Rejection, type Summary, type UploadResult,
} from './api'
import MetricChart, { METRICS } from './MetricChart'
import { AnimatedNumber, Badge, Button, EmptyState, ErrorNote, PageHeader, Panel, Segmented, Skeleton, StatTile, toast } from './ui'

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
const MAX_UPLOAD = 2 * 1024 * 1024
const SYNC_TONE: Record<string, string> = { synced: 'ok', memory_only: 'warn', failed: 'crit', deferred: 'warn', pending: 'ink' }
const SYNC_TEXT: Record<string, string> = { synced: 'in Supabase', memory_only: 'memory only', failed: 'write failed', deferred: 'memory only', pending: 'pending' }
const SITE_COLOR: Record<string, string> = { hospital: 'var(--color-crit)', clinic: 'var(--color-ops)', school: 'var(--color-voice)', other: 'var(--color-ink)' }

const fmtSize = (b: number) => (b >= 1024 * 1024 ? `${fmtNum(b / 1024 / 1024, 2)} MB` : `${fmtNum(b / 1024, 1)} KB`)
const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
const grouped = (n: number) => n.toLocaleString('en-US')

const SECTIONS = [
  { id: 'sources', label: 'Sources', icon: Database },
  { id: 'explorer', label: 'History', icon: ChartLine },
  { id: 'upload', label: 'Upload', icon: Upload },
  { id: 'selftest', label: 'Self-test', icon: FlaskConical },
  { id: 'rejections', label: 'Rejections', icon: Ban },
  { id: 'geometry', label: 'Geometry', icon: MapIcon },
  { id: 'batches', label: 'Batches', icon: Layers },
]

/* ---------- sources ---------- */

/** One whole split by source: a bar that fills in, names and counts in the legend below it. */
function SourceBar({ bySource }: { bySource: Record<string, number> }) {
  const total = Object.values(bySource).reduce((a, b) => a + b, 0)
  const order = ['starter', 'generated', 'other']
  const parts = Object.entries(bySource).sort(([a], [b]) => order.indexOf(provOf(a)) - order.indexOf(provOf(b)))
  return (
    <div>
      <div className="flex h-2 gap-0.5" role="img" aria-label={parts.map(([s, n]) => `${SOURCE_LABEL[s] ?? s}: ${n}`).join(', ')}>
        {parts.map(([s, n]) => (
          <motion.span key={s} initial={{ scaleX: 0 }} animate={{ scaleX: 1 }} transition={{ duration: 0.45, ease: EASE }} className="origin-left rounded-full" style={{ width: `${(n / total) * 100}%`, minWidth: 6, background: PROV_COLOR[provOf(s)] }} />
        ))}
      </div>
      <ul className="mt-2.5 space-y-1 text-[12.5px] text-ink/65">
        {parts.map(([s, n]) => (
          <li key={s} className="flex items-center gap-2">
            <span className="size-2 shrink-0 rounded-full" style={{ background: PROV_COLOR[provOf(s)] }} />
            <span className="min-w-0 flex-1 truncate">{SOURCE_LABEL[s] ?? s}</span>
            <span className="font-mono tabular-nums text-ink/80">{n}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Sources({ s, dmaCount, now }: { s: Summary; dmaCount: number; now: number }) {
  const [all, setAll] = useState(false) // phones show the first three; wider screens show every card
  return (
    <Panel
      id="sources"
      icon={Database}
      tone="flow"
      title="Sources"
      sub={`${s.entities.length} source types go through the same validator. ${s.totals.starter_metric_rows} organizer metric rows are stored as supplied; ${s.totals.generated_metric_rows} generated rows${dmaCount ? ` (${Math.round(s.totals.generated_metric_rows / dmaCount)} days for each of ${dmaCount} DMAs)` : ''} extend the history and stay labelled generated_v1.`}
    >
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {s.entities.map((e, i) => {
          const st = ENTITY_STYLE[e.entity] ?? { icon: Database, tone: 'flow' }
          return (
            <div key={e.entity} className={`flex-col rounded-2xl border border-ink/10 p-4 ${i < 3 || all ? 'flex' : 'hidden sm:flex'}`} style={tone(st.tone)}>
              <div className="flex items-start gap-3">
                <span className="chip-icon size-10 shrink-0">
                  <st.icon className="size-[18px]" />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-[15.5px] leading-tight font-semibold tracking-[-0.01em]">{e.label}</h3>
                  <p className="mt-0.5 truncate font-mono text-[11.5px] text-ink/60" title={e.schema}>{e.schema}</p>
                </div>
                {e.rejected > 0 && <Badge tone="crit">{e.rejected} rejected</Badge>}
              </div>
              <p className="mt-3.5 flex items-baseline gap-2">
                <span className="font-display text-[30px] leading-none font-semibold tracking-[-0.03em]">
                  <AnimatedNumber value={e.rows} format={(n) => grouped(Math.round(n))} />
                </span>
                <span className="text-[13px] text-ink/60">rows held{e.last_batch ? `, last read ${ago(e.last_batch, now)}` : ''}</span>
              </p>
              <div className="mt-3.5">{e.rows > 0 ? <SourceBar bySource={e.by_source} /> : <p className="text-[12.5px] text-ink/60">No rows from any source.</p>}</div>
            </div>
          )
        })}
      </div>
      <Button className="mt-3 sm:hidden" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? 'Show fewer' : `Show all ${s.entities.length}`}
      </Button>
      <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink/65">
        {(Object.keys(PROV_LABEL) as Prov[]).map((k) => (
          <span key={k} className="flex items-center gap-2">
            <span className="size-2.5 rounded-full" style={{ background: PROV_COLOR[k] }} />
            {PROV_LABEL[k]}
          </span>
        ))}
      </div>
    </Panel>
  )
}

/* ---------- database banner ---------- */

function DbBanner({ db, onReconnect, busy }: { db: Summary['db']; onReconnect: () => void; busy: boolean }) {
  if (db.status === 'connected' && !db.pending_sync) return null
  const t = db.status === 'unreachable' ? 'crit' : 'warn'
  const text: Record<string, ReactNode> = {
    connected: <>Supabase is back. Some rows exist only in memory; they sync on the next check or when you press Sync now.</>,
    schema_missing: (
      <>
        Supabase answers, but its tables are not installed, so the platform is running from memory: everything works, and a restart reloads the Data_Pack. To persist data, run{' '}
        <code className="font-mono text-[13px]">supabase/schema.sql</code> once in the Supabase SQL editor, then press Reconnect.
      </>
    ),
    unreachable: <>Supabase cannot be reached ({db.detail}). The platform keeps serving from memory and retries every 30 seconds.</>,
    disabled: <>No Supabase credentials are configured, so data lives in memory only. Set them in .env to persist.</>,
    unknown: <>Checking the database.</>,
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border px-5 py-4" style={{ borderColor: `color-mix(in srgb, var(--color-${t}) 35%, transparent)`, background: `color-mix(in srgb, var(--color-${t}) 7%, transparent)` }}>
      <AlertTriangle className="size-5 shrink-0" style={{ color: `var(--color-${t})` }} />
      <p className="min-w-56 flex-1 text-[14px] leading-relaxed text-ink/80">{text[db.status]}</p>
      {db.status !== 'disabled' && (
        <Button size="sm" icon={RefreshCw} busy={busy} onClick={onReconnect}>
          {db.status === 'connected' ? 'Sync now' : 'Reconnect'}
        </Button>
      )}
    </div>
  )
}

/* ---------- history explorer ---------- */

function Explorer({ dmas, version }: { dmas: Dma[]; version: number }) {
  const [dmaQ, setDmaQ] = useQueryParam('dma')
  const [metricQ, setMetricQ] = useQueryParam('metric')
  const [view, setView] = useQueryParam('view')
  const sel = dmas.find((d) => d.dma_id === dmaQ) ?? dmas.reduce((a, d) => (d.metric_rows.starter > a.metric_rows.starter ? d : a), dmas[0])
  const metric = METRICS.find((m) => m.key === metricQ) ?? METRICS[0]
  const table = view === 'table'
  const { data: rows, error } = useApi<Metric[]>(`/api/dmas/${sel.dma_id}/metrics`, version)
  const mr = sel.metric_rows

  return (
    <Panel
      id="explorer"
      icon={ChartLine}
      tone="flow"
      title="History explorer"
      sub={`${sel.name}: ${mr.generated} generated days anchor the baseline, then ${mr.starter} organizer row${mr.starter === 1 ? '' : 's'} as supplied${mr.other ? `, then ${mr.other} test or upload row${mr.other === 1 ? '' : 's'}` : ''}.`}
      right={
        <Segmented
          label="View"
          value={table ? 'table' : 'chart'}
          onChange={(v) => setView(v === 'table' ? 'table' : null)}
          options={[
            { value: 'chart', label: 'Chart', icon: ChartLine },
            { value: 'table', label: 'Table', icon: Table2 },
          ]}
        />
      }
    >
      <div role="group" aria-label="DMA" className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 scroll-thin md:flex-wrap">
        {dmas.map((d) => {
          const on = d.dma_id === sel.dma_id
          return (
            <button
              key={d.dma_id}
              type="button"
              aria-pressed={on}
              onClick={() => setDmaQ(d.dma_id)}
              className={`h-12 shrink-0 rounded-xl border px-3 text-left transition-colors duration-200 ${on ? 'border-accent/55 bg-accent/10' : 'border-ink/10 hover:border-accent/40 hover:bg-ink/[0.03]'}`}
            >
              <span className="block font-mono text-[12px] leading-tight font-semibold">{d.dma_id}</span>
              <span className="block text-[12px] leading-tight text-ink/65">{d.name}</span>
            </button>
          )
        })}
      </div>
      <div className="mt-3 mb-4 overflow-x-auto scroll-thin">
        <Segmented className="w-max max-w-none!" label="Metric" value={metric.key} onChange={(k) => setMetricQ(k === METRICS[0].key ? null : k)} options={METRICS.map((m) => ({ value: m.key, label: m.label }))} />
      </div>
      {error && !rows ? (
        <ErrorNote title="Could not load the rows for this DMA" detail={error}>The explorer retries when you pick a DMA again.</ErrorNote>
      ) : !rows ? (
        <Skeleton className="h-[340px]" />
      ) : table ? (
        <div className="scroll-thin max-h-[380px] overflow-auto rounded-xl border border-ink/10" tabIndex={0} aria-label={`Metric rows for ${sel.dma_id}, newest first`}>
          <table className="w-full min-w-[720px] text-left text-[13px]">
            <thead className="sticky top-0 bg-surface text-[12px] tracking-wide text-ink/60 uppercase">
              <tr>
                {['Date', 'Night flow kL/h', 'Inflow kL', 'Metered kL', 'Apparent loss kL', 'Flags', 'Source'].map((h) => (
                  <th key={h} className="px-3 py-2.5 font-medium whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {[...rows].reverse().map((m) => {
                const loss = METRICS[3].get(m)
                return (
                  <tr key={m.ts + m.obs_kind} className="border-t border-ink/[0.06]">
                    <td className="px-3 py-2 whitespace-nowrap">{fmtStamp(m.ts)}</td>
                    <td className="px-3 py-2">{m.night_flow_kl_h ?? 'none'}</td>
                    <td className="px-3 py-2">{m.inflow_kl ?? 'none'}</td>
                    <td className="px-3 py-2">{m.metered_consumption_kl ?? 'none'}</td>
                    <td className="px-3 py-2">{loss == null ? 'none' : fmtNum(loss, 2)}</td>
                    <td className="px-3 py-2 font-mono text-[12px]">{m.data_quality_flags.join(' | ')}</td>
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-2 whitespace-nowrap">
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
    </Panel>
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
  const tooBig = !!file && file.size > MAX_UPLOAD

  const choose = (f: File | null) => {
    setFile(f)
    setError(null)
  }
  const send = async () => {
    if (!file) return
    setBusy(true)
    setError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('entity', entity)
    try {
      const r = await post<UploadResult>('/api/ingest/upload', fd)
      setResult(r)
      if (r.error) toast(`${r.filename} was not ingested: ${r.error}`, 'crit')
      else toast(`${r.filename}: ${r.accepted} accepted, ${r.rejected} rejected, ${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}`, r.rejected ? 'warn' : 'ok')
      onDone()
    } catch (e) {
      setError((e as Error).message)
      toast(`Upload failed: ${(e as Error).message}`, 'crit')
    } finally {
      setBusy(false)
    }
  }
  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    if (e.dataTransfer.files[0]) choose(e.dataTransfer.files[0])
  }

  return (
    <Panel id="upload" icon={Upload} tone="voice" title="Upload a file" sub="CSV, JSON or GeoJSON up to 2 MB. The same validation as the baseline load.">
      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => (e.preventDefault(), setDrag(true))}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
        className={`flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-7 text-center transition duration-200 ${drag ? 'scale-[1.01] border-accent bg-accent/10' : file ? 'border-ok/50 bg-ok/[0.05]' : 'border-ink/20 hover:border-accent/50 hover:bg-ink/[0.02]'}`}
      >
        <span className="chip-icon pointer-events-none size-11" style={tone(file && !drag ? 'ok' : 'voice')}>
          {file && !drag ? <FileCheck2 className="size-5" /> : <Upload className="size-5" />}
        </span>
        {drag ? (
          <span className="pointer-events-none mt-3 text-[14.5px] font-semibold">Release to use this file</span>
        ) : file ? (
          <>
            <span className="pointer-events-none mt-3 max-w-full truncate font-mono text-[14px] font-semibold">{file.name}</span>
            <span className="pointer-events-none mt-0.5 text-[13px] text-ink/65">{fmtSize(file.size)} · click to choose another file</span>
          </>
        ) : (
          <>
            <span className="pointer-events-none mt-3 text-[14.5px] font-semibold">Drop a file here, or click to choose</span>
            <span className="pointer-events-none mt-0.5 text-[13px] text-ink/65">.csv, .json or .geojson, 2 MB at most</span>
          </>
        )}
      </button>
      <input ref={input} type="file" accept=".csv,.json,.geojson" className="hidden" aria-label="File to ingest" onChange={(e) => choose(e.target.files?.[0] ?? null)} />

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2.5 text-[13.5px] text-ink/70">
          Entity
          <select value={entity} onChange={(e) => setEntity(e.target.value)} className="h-11 rounded-xl border border-ink/12 bg-surface px-3 font-mono text-[13px] text-ink">
            {UPLOAD_ENTITIES.map((e) => (
              <option key={e} value={e}>
                {e === 'auto' ? 'auto-detect from columns' : e}
              </option>
            ))}
          </select>
        </label>
        <Button variant="primary" icon={FileCheck2} busy={busy} disabled={!file || tooBig} onClick={send}>
          {busy ? 'Validating' : 'Validate and ingest'}
        </Button>
        {file && !busy && (
          <Button variant="ghost" size="sm" icon={X} onClick={() => (choose(null), setResult(null))}>
            Clear file
          </Button>
        )}
      </div>
      {!file && <p className="mt-2.5 text-[13px] text-ink/60">Choose a file to enable ingest.</p>}
      {tooBig && <p className="mt-2.5 text-[13px] text-crit">This file is {fmtSize(file!.size)}. The limit is 2 MB, so split it or trim it.</p>}
      {error && <ErrorNote title="Upload failed" detail={error}>Check the file type and size, then try again.</ErrorNote>}

      <div aria-live="polite">
        {result && (
          <div className="mt-5 rounded-2xl border border-ink/10 p-4">
            <p className="flex flex-wrap items-center gap-x-2 text-[13.5px] text-ink/70">
              <span className="font-mono font-semibold text-ink">{result.filename}</span> read as <span className="font-mono">{result.entity}</span> in {fmtNum(result.duration_ms, 1)} ms
            </p>
            {result.error ? (
              <p className="mt-2.5 text-[13.5px] text-crit">{result.error}</p>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Badge tone="ok" icon={CheckCircle2}>{result.accepted} accepted</Badge>
                <Badge tone={result.rejected ? 'crit' : 'ink'} icon={Ban}>{result.rejected} rejected</Badge>
                <Badge tone={result.warnings.length ? 'warn' : 'ink'} icon={AlertTriangle}>{result.warnings.length} warning{result.warnings.length === 1 ? '' : 's'}</Badge>
                {result.rejected > 0 && (
                  <Button variant="ghost" size="sm" onClick={() => go('rejections')}>
                    See rejection log
                  </Button>
                )}
              </div>
            )}
            {result.warnings.length > 0 && (
              <ul className="scroll-thin mt-3 max-h-40 space-y-1.5 overflow-y-auto">
                {result.warnings.map((w, i) => (
                  <li key={i} className="text-[13px] text-ink/70">
                    <span className="font-mono text-[12px] font-semibold text-warn">{w.code}</span> {w.row_number ? `row ${w.row_number}: ` : ''}
                    {w.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Panel>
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
      const r = await post<HoldoutResult>('/api/ingest/samples/holdout')
      setRes(r)
      toast(`Self-test ran: ${r.rows.length} row${r.rows.length === 1 ? '' : 's'} added as batch ${r.batch.batch_id}`)
      onDone()
    } catch (e) {
      setError((e as Error).message)
      toast(`Self-test failed: ${(e as Error).message}`, 'crit')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Panel
      id="selftest"
      icon={FlaskConical}
      tone="pressure"
      title="Holdout self-test"
      sub="holdout_injection.csv carries only night flow. Missing fields are filled from the DMA's last known row and the row is flagged estimated."
      right={
        <Button variant={res ? 'secondary' : 'primary'} icon={FlaskConical} busy={busy} onClick={run}>
          {busy ? 'Running' : res ? 'Run again' : 'Run self-test'}
        </Button>
      }
    >
      {error && <ErrorNote title="Self-test failed" detail={error}>Check that the API is running, then run it again.</ErrorNote>}
      <div aria-live="polite">
        {res ? (
          <div className="space-y-3">
            {res.rows.map((r) => (
              <motion.div key={r.dma_id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} className="rounded-2xl border border-ink/10 p-4">
                <p className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono text-[13.5px] font-semibold">{r.dma_id}</span>
                  <span className="text-[13px] text-ink/60">{fmtStamp(r.ts)}</span>
                </p>
                <p className="mt-1 text-[13.5px] text-ink/70">
                  Night flow <span className="font-mono font-semibold text-ink">{r.night_flow_kl_h} kL/h</span>, taken from the file
                </p>
                <ul className="mt-2.5 space-y-1.5">
                  {r.imputed.map((f) => (
                    <li key={f.field} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
                      <Badge tone="warn">imputed</Badge>
                      <span className="font-mono">{f.field}</span> = <span className="font-mono font-semibold">{JSON.stringify(f.value)}</span>
                      <span className="text-ink/60">from {f.from}</span>
                    </li>
                  ))}
                </ul>
              </motion.div>
            ))}
            <p className="text-[13px] leading-relaxed text-ink/65">
              Ingested as batch <span className="font-mono">{res.batch.batch_id}</span>. The ground-truth tags in the file went to the validation-only store. Open {res.rows.map((r) => r.dma_id).join(' or ')} in the history explorer to see the new estimated rows.
            </p>
          </div>
        ) : (
          <p className="text-[14px] leading-relaxed text-ink/65">
            {loaded
              ? `Already run: ${loaded} holdout row${loaded === 1 ? ' is' : 's are'} in the metrics (see the batch log). Run it again to see the imputed fields. Reset to baseline removes them.`
              : 'Not run since the last reset. Running it adds the file’s rows to the metrics; Reset to baseline removes them.'}
          </p>
        )}
      </div>
    </Panel>
  )
}

/* ---------- rejections and quirks ---------- */

function Rejections({ rows, total, onReplay, busy }: { rows: Rejection[]; total: number; onReplay: () => void; busy: boolean }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, 4)
  return (
    <Panel
      id="rejections"
      icon={Ban}
      tone="crit"
      title="Rejection log"
      sub="Rows that failed schema or reference checks. Nothing from them reached the platform. Previews are redacted."
      right={total > 0 ? <Badge tone="crit">{rows.length < total ? `${rows.length} of ${total}` : total} rows</Badge> : undefined}
    >
      {rows.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          tone="ok"
          title="No rejected rows since the last reset"
          action={
            <Button variant="primary" icon={FileWarning} busy={busy} onClick={onReplay}>
              Replay invalid_ingest.csv
            </Button>
          }
        >
          Replay the organizers&rsquo; invalid file to see every bad row caught and logged with its reason, or upload your own file above.
        </EmptyState>
      ) : (
        <>
          <ul className="space-y-2.5">
            {shown.map((r, i) => (
              <motion.li key={`${r.batch_id}-${r.row_number}-${i}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} className="rounded-2xl border border-ink/10 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 text-[13.5px]">
                    <span className="font-mono font-semibold break-all">{r.filename}</span>
                    <span className="text-ink/65">, {r.row_number ? `row ${r.row_number}` : 'whole file'} ({r.entity})</span>
                  </p>
                  <p className="text-[12.5px] text-ink/60" title={r.received_at}>
                    {ago(r.received_at)}
                  </p>
                </div>
                <ul className="mt-2.5 space-y-2">
                  {r.reasons.map((x, j) => (
                    <li key={j} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px]">
                      <Badge tone="crit">{x.code}</Badge>
                      {x.field && <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-ink/75">{x.field}</span>}
                      <span className="min-w-0 flex-1 text-ink/80">{x.message}</span>
                    </li>
                  ))}
                </ul>
                {Object.keys(r.row_preview).length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5" aria-label="Redacted row preview">
                    {Object.entries(r.row_preview).map(([k, v]) => (
                      <span key={k} className="rounded-md bg-ink/[0.05] px-2 py-1 font-mono text-[12px] break-all">
                        <span className="text-ink/60">{k}</span> {v === '' ? 'empty' : v}
                      </span>
                    ))}
                  </div>
                )}
              </motion.li>
            ))}
          </ul>
          {rows.length > 4 && (
            <Button className="mt-3" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show all ${rows.length}`}
            </Button>
          )}
        </>
      )}
    </Panel>
  )
}

function Quirks({ quirks, truth }: { quirks: Record<string, number>; truth: number }) {
  return (
    <Panel id="quirks" icon={FileWarning} tone="ops" title="Data quirks handled" sub="The Data_Pack is not pre-cleaned. These documented quirks were corrected at ingest, counted from the rows read.">
      <ul className="grid gap-2 md:grid-cols-2">
        {Object.entries(quirks).map(([q, n]) => (
          <li key={q} className="flex items-start gap-3 rounded-xl border border-ink/[0.08] px-3.5 py-2.5 text-[13.5px]">
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" />
            <span className="min-w-0 flex-1 text-ink/80">{q}</span>
            <span className="font-mono font-semibold tabular-nums">{n}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 rounded-xl bg-accent/[0.07] px-4 py-3 text-[13.5px] leading-relaxed text-ink/75">
        <span className="font-semibold text-ink">{truth} ground-truth tags</span> were split off at ingest into a validation-only store. No ranking code can read them (brief, section 12).
      </p>
    </Panel>
  )
}

/* ---------- geometry ---------- */

function Footprint({ d }: { d: Dma }) {
  if (!d.boundary) return null
  const ring = d.boundary.geometry.coordinates[0]
  const lons = ring.map((p) => p[0])
  const lats = ring.map((p) => p[1])
  const [x0, x1, y0, y1] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)]
  const k = Math.cos((d.centroid_lat * Math.PI) / 180) // a degree of longitude shrinks with latitude
  const S = 100
  const pad = 10
  const sx = (lon: number) => pad + ((lon - x0) / (x1 - x0)) * (S - 2 * pad)
  const sy = (lat: number) => pad + ((y1 - lat) / (y1 - y0)) * (S - 2 * pad) * ((y1 - y0) / ((x1 - x0) * k))
  const gen = d.boundary.generated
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
          <circle cx={sx(s.lon)} cy={sy(s.lat)} r="4.5" fill={SITE_COLOR[s.site_type] ?? SITE_COLOR.other} stroke="var(--color-surface)" strokeWidth="2" />
        </g>
      ))}
    </svg>
  )
}

function Geometry({ dmas }: { dmas: Dma[] }) {
  const supplied = dmas.filter((d) => d.boundary && !d.boundary.generated).length
  const types = [...new Set(dmas.flatMap((d) => d.critical_sites.map((s) => s.site_type)))]
  return (
    <Panel
      id="geometry"
      icon={MapIcon}
      tone="pressure"
      title="DMA geometry"
      sub={`${supplied} of ${dmas.length} polygons came with the Data_Pack. The other ${dmas.length - supplied} are squares of the same size around each centroid, labelled generated.`}
    >
      <div className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-ink/70">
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
            <span className="size-2.5 rounded-full" style={{ background: SITE_COLOR[t] ?? SITE_COLOR.other }} />
            {t}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {dmas.map((d) => (
          <div key={d.dma_id} className="rounded-2xl border border-ink/10 p-3">
            <div className="flex items-baseline justify-between gap-2">
              <p className="font-mono text-[12px] font-semibold">{d.dma_id}</p>
              <p className="text-[11.5px] text-ink/60">{d.boundary?.generated ? 'generated' : 'supplied'}</p>
            </div>
            <div className="mx-auto my-1.5 aspect-square max-w-[112px]">
              <Footprint d={d} />
            </div>
            <p className="truncate text-[13px] font-medium" title={d.name}>{d.name}</p>
            <p className="text-[12.5px] text-ink/65">
              {d.population_est?.toLocaleString('en-US') ?? 'not available'} people, {d.critical_sites.length} critical site{d.critical_sites.length === 1 ? '' : 's'}
            </p>
          </div>
        ))}
      </div>
    </Panel>
  )
}

/* ---------- batch log ---------- */

function Batches({ rows, now }: { rows: Batch[]; now: number }) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, 6)
  return (
    <Panel id="batches" icon={Layers} tone="flow" title="Ingest batches" sub="Every file the platform has read, newest first. Times are wall-clock.">
      <div className="scroll-thin overflow-x-auto rounded-xl border border-ink/10" tabIndex={0} aria-label="Ingest batches">
        <table className="w-full min-w-[760px] text-left text-[13px]">
          <thead className="bg-ink/[0.03] text-[12px] tracking-wide text-ink/60 uppercase">
            <tr>
              {['File', 'Entity', 'Accepted', 'Rejected', 'Warnings', 'Time', 'Stored', 'Received'].map((h) => (
                <th key={h} className="px-3 py-2.5 font-medium whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {shown.map((b) => (
              <tr key={b.batch_id} className="border-t border-ink/[0.06]">
                <td className="max-w-[240px] truncate px-3 py-2.5 font-mono text-[12.5px]" title={`${b.filename} (${b.batch_id})`}>{b.filename}</td>
                <td className="px-3 py-2.5 font-mono text-[12.5px] text-ink/70">{b.entity}</td>
                <td className="px-3 py-2.5 font-semibold text-ok">{b.accepted}</td>
                <td className={`px-3 py-2.5 ${b.rejected ? 'font-semibold text-crit' : 'text-ink/60'}`}>{b.rejected}</td>
                <td className={`px-3 py-2.5 ${b.warnings.length ? 'font-semibold text-warn' : 'text-ink/60'}`}>{b.warnings.length}</td>
                <td className="px-3 py-2.5 whitespace-nowrap text-ink/65">{b.duration_ms} ms</td>
                <td className="px-3 py-2.5 whitespace-nowrap">
                  <span className="flex items-center gap-1.5 text-[12.5px]">
                    <span className="size-1.5 rounded-full" style={{ background: `var(--color-${SYNC_TONE[b.db_sync] ?? 'ink'})` }} />
                    {SYNC_TEXT[b.db_sync] ?? b.db_sync}
                  </span>
                </td>
                <td className="px-3 py-2.5 whitespace-nowrap text-ink/65" title={b.received_at}>{ago(b.received_at, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[13px] text-ink/60 md:hidden">Scroll sideways to see every column.</p>
      {rows.length > 6 && (
        <Button className="mt-3" size="sm" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${rows.length}`}
        </Button>
      )}
    </Panel>
  )
}

/* ---------- page ---------- */

export default function IngestPage({ health }: { health: Health | null }) {
  const [rev, setRev] = useState(0)
  const bump = () => setRev((r) => r + 1)
  const version = health?.ingest.state_version ?? 0
  const { data: s, error: sError } = useApi<Summary>('/api/ingest/summary', `${rev}-${version}`, 5_000)
  const { data: batches } = useApi<Batch[]>('/api/ingest/batches?limit=100', `${rev}-${version}`, 5_000)
  const { data: rejections } = useApi<Rejection[]>('/api/ingest/rejections?limit=300', `${rev}-${version}`, 5_000)
  const { data: dmas } = useApi<Dma[]>('/api/dmas', `${rev}-${version}`)
  const [busy, setBusy] = useState<string | null>(null)
  const [resets, setResets] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(id)
  }, [])
  useEffect(() => {
    if (!confirming) return
    const id = setTimeout(() => setConfirming(false), 8_000)
    return () => clearTimeout(id)
  }, [confirming])

  const act = async (name: string, fn: () => Promise<string>) => {
    setBusy(name)
    try {
      toast(await fn())
    } catch (e) {
      toast((e as Error).message, 'crit')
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
    setConfirming(false)
    return act('reset', async () => {
      const r = await post<{ ms: number; summary: Summary }>('/api/admin/reset')
      setResets((n) => n + 1)
      const generated = r.summary.entities.reduce((a, e) => a + (e.by_source.generated_v1 ?? 0), 0)
      return `Reset in ${fmtNum(r.ms / 1000, 1)} s: ${r.summary.totals.accepted} rows reloaded, ${r.summary.totals.accepted - generated} from the Data_Pack and ${generated} generated and labelled.`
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
  const rejectedCount = s?.totals.rejected_rows ?? 0

  return (
    <div>
      <PageHeader
        label="Data & ingest"
        title="Data &"
        accent="ingest"
        meta={confirming && <p role="alert" className="text-[13.5px] text-crit">Reset clears uploads, test runs, the rejection log and every case, then reloads the Data_Pack and the generated history.</p>}
        actions={
          <>
            <Button variant="primary" icon={FileWarning} busy={busy === 'invalid'} onClick={replayInvalid}>
              Replay invalid_ingest.csv
            </Button>
            {confirming ? (
              <>
                <Button variant="danger" icon={RotateCcw} onClick={reset}>
                  Confirm reset
                </Button>
                <Button variant="ghost" onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button icon={RotateCcw} busy={busy === 'reset'} onClick={() => setConfirming(true)}>
                Reset to baseline
              </Button>
            )}
          </>
        }
      >
        What was loaded, from which files, what was rejected and why. Replay the organizers&rsquo; invalid file, upload your own, or run the holdout self-test and watch the counts change.
      </PageHeader>

      {sError && !s ? (
        <ErrorNote title="Could not load the ingest state" detail={sError}>The page retries every 5 seconds. Check that the API is running.</ErrorNote>
      ) : (
        <div className="space-y-6 pb-4">
          {s && <DbBanner db={s.db} onReconnect={reconnect} busy={busy === 'db'} />}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {!s ? (
              Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[88px]" />)
            ) : (
              <>
                <StatTile icon={CheckCircle2} tone="ok" label="Rows accepted" value={<AnimatedNumber value={s.totals.accepted} format={(n) => grouped(Math.round(n))} />} sub={`${s.totals.batches} batches read`} />
                <StatTile icon={Ban} tone={rejectedCount ? 'crit' : 'ink'} label="Rows rejected" value={<AnimatedNumber value={rejectedCount} />} sub={rejectedCount ? 'listed in the rejection log' : 'none since the last reset'} />
                <StatTile icon={Database} tone="flow" label="Source types live" value={`${s.totals.source_types} / ${s.entities.length}`} sub="the brief asks for at least 2" />
                <StatTile icon={Layers} tone="voice" label="Generated history" value={<AnimatedNumber value={s.totals.generated_metric_rows} />} sub={generatedDays ? `${generatedDays} days × ${dmas?.length} DMAs, labelled generated_v1` : undefined} />
                <StatTile icon={ShieldCheck} tone="pressure" label="Ground truth quarantined" value={<AnimatedNumber value={s.totals.ground_truth_quarantined} />} sub="tags kept out of ranking" />
                <StatTile
                  icon={Clock3}
                  tone="ops"
                  label="Platform clock"
                  value={s.clock.now ? s.clock.local!.slice(11, 16) : 'not available'}
                  sub={s.clock.now ? `BST, ${fmtDayYear(`${s.clock.local!.slice(0, 10)}T00:00:00Z`)}, from ${s.clock.basis?.split(' · ')[0]}` : 'no events loaded'}
                />
              </>
            )}
          </div>

          <nav aria-label="Sections on this page" className="scroll-thin -mx-1 flex gap-2 overflow-x-auto px-1 py-1">
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <button key={id} type="button" onClick={() => go(id)} className="flex h-10 shrink-0 items-center gap-2 rounded-full border border-ink/10 bg-surface px-4 text-[13.5px] font-medium text-ink/75 transition-colors duration-200 hover:border-accent/45 hover:text-ink">
                <Icon className="size-4" />
                {label}
                {id === 'rejections' && rejectedCount > 0 && <span className="rounded-full bg-crit/15 px-1.5 font-mono text-[11.5px] font-semibold text-crit">{rejectedCount}</span>}
              </button>
            ))}
          </nav>

          {!s || !dmas ? (
            <>
              <Skeleton className="h-[520px] rounded-3xl" />
              <Skeleton className="h-[480px] rounded-3xl" />
            </>
          ) : (
            <>
              <Sources s={s} dmaCount={dmas.length} now={now} />
              <Explorer dmas={dmas} version={version + rev} />
              <div className="grid gap-6 xl:grid-cols-2">
                <UploadPanel key={`u${resets}`} onDone={bump} />
                <HoldoutPanel key={`h${resets}`} onDone={bump} loaded={metricsEntity?.by_source.holdout ?? 0} />
              </div>
              <Rejections rows={rejections ?? []} total={rejectedCount} onReplay={replayInvalid} busy={busy === 'invalid'} />
              <Quirks quirks={s.quirks} truth={s.totals.ground_truth_quarantined} />
              <Geometry dmas={dmas} />
              <Batches rows={batches ?? []} now={now} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
