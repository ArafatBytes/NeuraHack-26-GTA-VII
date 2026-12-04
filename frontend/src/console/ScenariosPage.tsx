import {
  ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, CheckCircle2, ClipboardCheck, FileText, FlaskConical, Gauge, Layers, Play, Radio, RotateCcw, Users, WifiOff,
} from 'lucide-react'
import { motion } from 'motion/react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { EASE, Link, tone } from '../shared'
import { fmtStamp, useApi } from './api'
import { BAND_COLOR, BAND_LABEL, shortId, type Band } from './queue'
import { AnimatedNumber, Badge, Button, EmptyState, ErrorNote, Panel, PageHeader, Segmented, Skeleton, StatTile, toast } from './ui'

/* ---------- types: backend/app/scenarios.py + routes_scenarios.py ---------- */

type Applied = { id: string; applied_at: string; platform_clock: string | null; accepted: number; rejected: number }
type Scenario = {
  id: string; title: string; condition: string; expected: string; files: string[]; files_present: string[]; folder: string; demo_pick: boolean; applied: Applied | null
}
type Catalog = { scenarios: Scenario[]; applied: string[]; demo_picks: string[]; clock: { now: string | null; local: string | null } }
type Sensor = { sensor_id: string; dma_id: string; feed_status: 'live' | 'stale' | 'offline'; last_live_at: string | null; source: string; silent_minutes: number | null }
type AuditEntry = {
  wo_id: string; at: string; wall_time: string; changes: Record<string, { old: unknown; new: unknown }>; closed_at: string | null; resolution_code: string | null
  notes: string | null; assignee_role: string | null; source: string; cases_closed?: string[]
}
type ScState = { clock: { now: string | null; local: string | null }; applied: string[]; global_ingest_status: 'ok' | 'degraded' | 'down'; sensors: Sensor[]; work_order_audit: AuditEntry[] }
type BatchRes = { batch_id: string; entity: string; filename: string; accepted: number; rejected: number; error: string | null; warnings: { message: string }[] }
type ReplayRes = { id: string; title: string; ok: boolean; accepted: number; rejected: number; errors: string[]; notes: string[]; batches: BatchRes[] }
type Replay = { replayed: string[]; results: ReplayRes[]; clock: { now: string | null; local: string | null } }

/** One DMA as the before / after list needs it, from /api/queue or (when that is missing) from the role scores. */
type Row = {
  dma_id: string; name: string; rank: number; priority: number | null; confidence: number | null; review: boolean | null
  rules: { id: string; name: string }[]; frozen: boolean; frozenReason: string | null; reasons: string[]; crew: string | null
}
type Snap = { source: 'queue' | 'roles'; rows: Row[]; clock: string | null; degraded: string[] }
type Result = { ids: string[]; wasApplied: boolean; before: Snap | null; after: Snap | null; res: Replay; n: number }

/* ---------- snapshots ---------- */

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const r = await fetch(path)
    return r.ok ? ((await r.json()) as T) : null
  } catch {
    return null
  }
}

async function takeSnap(): Promise<Snap | null> {
  const q = await getJson<any>('/api/queue')
  if (q?.items) {
    return {
      source: 'queue',
      clock: q.clock?.now ?? null,
      degraded: q.degraded?.active ? (q.degraded.notes ?? []) : [],
      rows: q.items.map((i: any) => ({
        dma_id: i.dma_id, name: i.name, rank: i.rank, priority: i.priority, confidence: i.confidence, review: i.review_required,
        rules: (i.rules_fired ?? []).map((r: any) => ({ id: r.id, name: r.name })), frozen: !!i.frozen?.is_frozen, frozenReason: i.frozen?.reason ?? null,
        reasons: i.review_reasons ?? [], crew: i.crew_suggestion?.crew_name ?? null,
      })),
    }
  }
  const intel = await getJson<any>('/api/intelligence')
  const dmas = await getJson<{ dma_id: string; name: string }[]>('/api/dmas')
  if (!intel) return null
  const roles = Object.values<any>(intel.roles).filter((r) => r.status !== 'down')
  const rows = Object.keys(roles[0]?.dmas ?? {}).map((id) => {
    const env = roles.map((r) => r.dmas[id]).filter(Boolean)
    const mean = (f: (e: any) => number) => env.reduce((a, e) => a + f(e), 0) / Math.max(1, env.length)
    return {
      dma_id: id, name: dmas?.find((d) => d.dma_id === id)?.name ?? id, rank: 0, priority: mean((e) => e.score), confidence: mean((e) => e.confidence), review: null,
      rules: [], frozen: false, frozenReason: null, reasons: [], crew: null,
    } as Row
  })
  rows.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)).forEach((r, i) => (r.rank = i + 1))
  return { source: 'roles', rows, clock: intel.clock?.now ?? null, degraded: [] }
}

/* ---------- small pieces ---------- */

const pct = (x: number | null | undefined) => (x == null ? 'not available' : `${Math.round(x * 100)}%`)
const bandOf = (c: number): Band => (c >= 0.75 ? 'high' : c >= 0.5 ? 'medium' : 'low')
const TONE: Record<string, string> = { A: 'ops', B: 'voice', C: 'pressure', D: 'flow', E: 'ok' }
const COMMAND_LINK = 'bg-brand inline-flex h-11 items-center gap-2 rounded-xl px-4 text-[14px] font-semibold shadow-[0_10px_24px_-12px_var(--color-accent)] transition duration-200 hover:-translate-y-0.5'

function ScenarioCard({ s, busy, onReplay, big }: { s: Scenario; busy: string | null; onReplay: (ids: string[]) => void; big?: boolean }) {
  const mine = busy === s.id
  return (
    <article className="flex min-w-0 flex-col rounded-2xl border border-ink/10 bg-surface p-5" style={tone(TONE[s.id] ?? 'flow')} data-testid={`scenario-${s.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="chip-icon size-11 shrink-0 font-display text-[20px] font-bold">{s.id}</span>
          <div className="min-w-0">
            <h3 className={`leading-tight font-semibold tracking-[-0.02em] ${big ? 'text-[19px]' : 'text-[17px]'}`}>{s.title}</h3>
            <p className="mt-0.5 font-mono text-[12px] break-all text-ink/55">{s.folder.replace('scenarios/', '')}</p>
          </div>
        </div>
        {s.applied ? <Badge tone="ok" icon={CheckCircle2}>Applied</Badge> : <Badge>Not applied</Badge>}
      </div>
      <dl className="mt-4 space-y-3 text-[14px] leading-relaxed">
        <div>
          <dt className="label">Condition</dt>
          <dd className="mt-1 text-ink/75">{s.condition}</dd>
        </div>
        <div className="rounded-xl p-3" style={{ background: 'color-mix(in srgb, var(--tone) 8%, transparent)' }}>
          <dt className="label">Expected behaviour</dt>
          <dd className="mt-1 text-ink/80">{s.expected}</dd>
        </div>
      </dl>
      <ul className="mt-4 flex flex-wrap gap-1.5" aria-label="Files in this scenario">
        {s.files.map((f) => {
          const here = s.files_present.includes(f)
          return (
            <li key={f} className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[12px] ${here ? 'border-ink/12 text-ink/70' : 'border-crit/50 text-crit'}`}>
              <FileText className="size-3" />
              {f}
              {!here && ' (missing)'}
            </li>
          )
        })}
      </ul>
      <div className="mt-5 flex flex-1 flex-wrap items-end gap-x-4 gap-y-3">
        <span data-tip={busy && !mine ? 'Wait for the running replay to finish' : undefined} className="inline-flex">
          <Button variant={s.applied ? 'secondary' : big ? 'primary' : 'secondary'} icon={Play} busy={mine} disabled={!!busy && !mine} onClick={() => onReplay([s.id])}>
            {s.applied ? `Replay ${s.id} again` : `Replay ${s.id}`}
          </Button>
        </span>
        {s.applied && (
          <p className="min-w-0 flex-1 basis-48 text-[13px] leading-snug text-ink/60">
            Applied{s.applied.platform_clock ? ` at platform clock ${fmtStamp(s.applied.platform_clock)}` : ''}, {s.applied.accepted} {s.applied.accepted === 1 ? 'row' : 'rows'} accepted. Replaying it again leaves the queue as it is.
          </p>
        )}
      </div>
    </article>
  )
}

/* ---------- before / after ---------- */

function diff(b: Row | undefined, r: Row) {
  const was = new Set((b?.rules ?? []).map((x) => x.id))
  const now = new Set(r.rules.map((x) => x.id))
  const added = r.rules.filter((x) => !was.has(x.id))
  const removed = (b?.rules ?? []).filter((x) => !now.has(x.id))
  const moved = b ? b.rank - r.rank : 0 // positive: moved up the queue
  const review = b && b.review != null && r.review != null && b.review !== r.review ? (r.review ? 'new' : 'cleared') : null
  const frozenNew = r.frozen && !b?.frozen
  const frozenOff = !r.frozen && !!b?.frozen
  const crewOut = b?.crew && !r.crew ? b.crew : null
  const crewIn = !b?.crew && r.crew ? r.crew : null
  const confDelta = b?.confidence != null && r.confidence != null ? r.confidence - b.confidence : 0
  const prioDelta = b?.priority != null && r.priority != null ? r.priority - b.priority : 0
  const changed = moved !== 0 || !!review || frozenNew || frozenOff || !!crewOut || !!crewIn || added.length + removed.length > 0 || Math.abs(confDelta) >= 0.005 || Math.abs(prioDelta) >= 0.005
  return { r, b, added, removed, moved, review, frozenNew, frozenOff, crewOut, crewIn, confDelta, prioDelta, changed }
}
type D = ReturnType<typeof diff>

function Change({ label, a, z }: { label: string; a: number | null | undefined; z: number | null }) {
  const d = a != null && z != null ? Math.round(z * 100) - Math.round(a * 100) : 0
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-ink/60">{label}</span>
      <span className="inline-flex items-baseline gap-1.5 font-mono tabular-nums">
        <span className="text-ink/60">{pct(a)}</span>
        <ArrowRight className="size-3 self-center text-ink/45" />
        <span className={d !== 0 ? 'font-bold' : ''}>{pct(z)}</span>
        {d !== 0 && <span className="text-[12px] font-semibold" style={{ color: 'var(--color-accent)' }}>{d > 0 ? `+${d}` : d}</span>}
      </span>
    </div>
  )
}

function DmaRow({ d, pos, view }: { d: D; pos: number; view: 'before' | 'after' }) {
  const { r, b } = d
  const shown = view === 'before' ? (b?.confidence ?? null) : r.confidence
  return (
    <motion.li
      layout="position"
      transition={{ duration: 0.45, ease: EASE }}
      className={`grid gap-x-6 gap-y-3 rounded-2xl border p-4 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.2fr)] ${d.changed ? 'border-accent/30 bg-accent/[0.05]' : 'border-ink/10'}`}
      data-testid="before-after-row"
    >
      <div className="flex min-w-0 items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-ink/[0.06] font-mono text-[14px] font-bold" aria-label={`Position ${pos}`}>
          <AnimatedNumber value={pos} />
        </span>
        <div className="min-w-0">
          <p className="font-semibold">{r.name}</p>
          <p className="font-mono text-[12px] text-ink/55">{r.dma_id}</p>
          <p className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-mono text-ink/60">
              {d.moved === 0 && b ? <b className="text-ink">#{r.rank}</b> : <>{b ? `#${b.rank}` : 'new'} <ArrowRight className="inline size-3 text-ink/45" /> <b className="text-ink">#{r.rank}</b></>}
            </span>
            {d.moved > 0 && <Badge tone="accent" icon={ArrowUp}>Up {d.moved}</Badge>}
            {d.moved < 0 && <Badge icon={ArrowDown}>Down {-d.moved}</Badge>}
            {d.moved === 0 && b && <span className="text-ink/55">same rank</span>}
          </p>
        </div>
      </div>
      <div className="space-y-2 text-[13px]">
        <Change label="Priority" a={b?.priority} z={r.priority} />
        <Change label="Confidence" a={b?.confidence} z={r.confidence} />
        {shown != null && (
          <div className="relative h-1.5 rounded-full bg-ink/10" role="img" aria-label={`Confidence ${pct(shown)}, ${BAND_LABEL[bandOf(shown)]} band`}>
            <motion.div className="h-full w-full origin-left rounded-full" style={{ background: BAND_COLOR[bandOf(shown)] }} animate={{ scaleX: Math.max(0.02, shown) }} initial={false} transition={{ duration: 0.45, ease: EASE }} />
            {b?.confidence != null && <span className="absolute -top-0.5 h-2.5 w-0.5 rounded-full bg-ink/50" style={{ left: `${b.confidence * 100}%` }} aria-hidden="true" />}
          </div>
        )}
      </div>
      <div className="min-w-0 text-[13px]">
        <div className="flex flex-wrap gap-1.5">
          {d.review === 'new' && <Badge tone="warn">Now review required</Badge>}
          {d.review === 'cleared' && <Badge tone="ok">Review cleared</Badge>}
          {d.review == null && r.review && <Badge tone="warn">Review required</Badge>}
          {d.frozenNew && <Badge tone="warn" icon={Radio} tip={r.frozenReason ?? undefined}>Rank now frozen</Badge>}
          {r.frozen && !d.frozenNew && <Badge tone="warn" icon={Radio} tip={r.frozenReason ?? undefined}>Rank frozen</Badge>}
          {d.frozenOff && <Badge tone="ok" icon={Radio}>Rank unfrozen</Badge>}
          {d.crewOut && <Badge tone="ops" icon={Users} tip={d.crewOut}>Crew suggestion withdrawn</Badge>}
          {d.crewIn && <Badge tone="ops" icon={Users}>Crew suggested: {d.crewIn}</Badge>}
          {d.added.map((x) => <Badge key={`+${x.id}`} tone="accent" tip={x.name}>Rule {x.id} added</Badge>)}
          {d.removed.map((x) => <Badge key={`-${x.id}`} tip={x.name}>Rule {x.id} removed</Badge>)}
        </div>
        {r.review && r.reasons[0] && <p className="mt-2 leading-snug text-ink/65">{r.reasons.slice(0, 2).join('; ')}</p>}
        {!r.review && !r.frozen && !d.changed && <p className="text-ink/55">No change</p>}
      </div>
    </motion.li>
  )
}

function BeforeAfter({ before, after, label, wasApplied }: { before: Snap; after: Snap; label: string; wasApplied: boolean }) {
  const byId = new Map(before.rows.map((r) => [r.dma_id, r]))
  const info = after.rows.map((r) => diff(byId.get(r.dma_id), r))
  const moved = info.filter((d) => d.moved !== 0).length
  const anyChange = info.some((d) => d.changed)
  // rows first sit in their old order, then glide into the new one so the move is visible
  const [view, setView] = useState<'before' | 'after'>(anyChange ? 'before' : 'after')
  useEffect(() => {
    if (!anyChange) return
    const t = setTimeout(() => setView('after'), 700)
    return () => clearTimeout(t)
  }, [anyChange])
  const order = [...info].sort((a, b) => (view === 'before' ? (a.b?.rank ?? 99) - (b.b?.rank ?? 99) : a.r.rank - b.r.rank))

  const rb = before.rows.filter((r) => r.review).length
  const ra = after.rows.filter((r) => r.review).length
  const frozen = info.filter((d) => d.frozenNew)
  const out = info.filter((d) => d.crewOut)
  const crewIn = info.filter((d) => d.crewIn)
  const lower = info.filter((d) => d.confDelta <= -0.005).sort((a, b) => a.confDelta - b.confDelta)
  const higher = info.filter((d) => d.confDelta >= 0.005)
  const names = (l: D[]) => l.slice(0, 2).map((d) => shortId(d.r.dma_id)).join(', ') + (l.length > 2 ? ` and ${l.length - 2} more` : '')

  return (
    <div>
      {after.source === 'roles' && (
        <p className="mb-4 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[13px] text-ink/80">
          The fused queue is not available on this server. This list compares the mean of the four role scores instead, so the order is only indicative and review and rules are not shown.
        </p>
      )}
      {after.degraded.length > 0 && (
        <div className="mb-4 rounded-2xl border border-crit/35 bg-crit/[0.06] p-4" role="status">
          <p className="flex items-center gap-2 text-[14px] font-semibold"><WifiOff className="size-4 text-crit" />Degraded mode after {label}</p>
          <ul className="mt-2 space-y-1 text-[13px] leading-snug text-ink/75">
            {after.degraded.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </div>
      )}
      {wasApplied && (
        <p className="mb-4 text-[13.5px] text-ink/70">{label} was already applied, so this replay added nothing new.</p>
      )}

      {anyChange ? (
        <div className="mb-5 grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))]">
          {moved > 0 && <StatTile icon={ArrowUpDown} tone="accent" label="DMAs changed rank" value={moved} sub={`of ${info.length}`} />}
          {ra !== rb && <StatTile icon={ClipboardCheck} tone="warn" label="Review required" value={ra} sub={`was ${rb}`} />}
          {frozen.length > 0 && <StatTile icon={Radio} tone="warn" label="Ranks frozen" value={frozen.length} sub={names(frozen)} />}
          {out.length > 0 && <StatTile icon={Users} tone="ops" label="Crew suggestions withdrawn" value={out.length} sub={names(out)} />}
          {crewIn.length > 0 && <StatTile icon={Users} tone="ops" label="Crew suggestions added" value={crewIn.length} sub={names(crewIn)} />}
          {lower.length > 0 && <StatTile icon={Gauge} tone="flow" label="DMAs with lower confidence" value={lower.length} sub={`largest drop ${shortId(lower[0].r.dma_id)}, ${pct(lower[0].b?.confidence)} to ${pct(lower[0].r.confidence)}`} />}
          {higher.length > 0 && <StatTile icon={Gauge} tone="flow" label="DMAs with higher confidence" value={higher.length} sub={names(higher)} />}
        </div>
      ) : (
        !wasApplied && <p className="mb-4 text-[13.5px] text-ink/70">The queue did not change: no rank, confidence, review flag, freeze or crew suggestion moved.</p>
      )}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-[13px] text-ink/60">
          {moved === 0 ? 'No DMA changed rank.' : `${moved} of ${info.length} DMAs changed rank.`} Platform clock {before.clock ? fmtStamp(before.clock) : 'not available'} to {after.clock ? fmtStamp(after.clock) : 'not available'}.
        </p>
        {anyChange && (
          <Segmented
            label="Queue order shown"
            value={view}
            onChange={setView}
            options={[
              { value: 'before', label: 'Before' },
              { value: 'after', label: 'After' },
            ]}
          />
        )}
      </div>
      <ol className="space-y-2.5" aria-live="polite">
        {order.map((d, i) => (
          <DmaRow key={d.r.dma_id} d={d} pos={i + 1} view={view} />
        ))}
      </ol>
    </div>
  )
}

/* ---------- scenario-owned state ---------- */

const FEED_TONE: Record<string, string> = { live: 'ok', stale: 'warn', offline: 'crit' }
const silence = (m: number | null) => (m == null ? 'not available' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`)

function SensorList({ s }: { s: ScState }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="sensor-table">
      {s.sensors.map((x) => (
        <li key={x.sensor_id} className="rounded-2xl border border-ink/10 p-4">
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[14px] font-bold">{x.sensor_id}</span>
            <Badge tone={FEED_TONE[x.feed_status]} dot>{x.feed_status}</Badge>
          </div>
          <dl className="mt-3 grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
            <dt className="text-ink/60">DMA</dt>
            <dd className="font-mono">{x.dma_id}</dd>
            <dt className="text-ink/60">Last live</dt>
            <dd className="font-mono">{x.last_live_at ? fmtStamp(x.last_live_at) : 'no live reading recorded'}</dd>
            <dt className="text-ink/60">Silent for</dt>
            <dd className="font-mono tabular-nums">{x.feed_status === 'live' && x.silent_minutes === 0 ? 'live now' : silence(x.silent_minutes)}</dd>
            <dt className="text-ink/60">From</dt>
            <dd className="font-mono text-ink/70">{x.source}</dd>
          </dl>
        </li>
      ))}
    </ul>
  )
}

const show = (v: unknown) => (v == null || v === '' ? 'empty' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtStamp(v) : String(v))

function AuditCard({ a }: { a: AuditEntry }) {
  return (
    <div className="rounded-2xl border border-ink/10 p-4" data-testid="audit-entry">
      <div className="flex flex-wrap items-center gap-2.5">
        <h3 className="font-mono text-[15px] font-bold">{a.wo_id}</h3>
        <Badge tone="ok" icon={ClipboardCheck}>Closed {a.closed_at ? fmtStamp(a.closed_at) : ''}</Badge>
        {!('assignee_role' in a.changes) && <Badge tone="flow">Assignee kept: {a.assignee_role ?? 'none'}</Badge>}
        {a.cases_closed && (a.cases_closed.length > 0 ? <Badge tone="ok" icon={CheckCircle2}>Case {a.cases_closed.join(', ')} resolved</Badge> : <Badge>No open case was linked to {a.wo_id}</Badge>)}
      </div>
      <p className="mt-2 text-[12.5px] text-ink/60">Recorded at platform clock {fmtStamp(a.at)}, source {a.source}</p>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
        {Object.entries(a.changes).filter(([f]) => f !== 'notes').map(([f, c]) => (
          <div key={f} className="flex items-baseline gap-2">
            <dt className="w-32 shrink-0 font-mono text-[12px] text-ink/60">{f}</dt>
            <dd className="min-w-0 break-words">
              <span className="text-ink/60 line-through">{show(c.old)}</span> <ArrowRight className="inline size-3 text-ink/45" /> <span className="font-semibold">{show(c.new)}</span>
            </dd>
          </div>
        ))}
      </dl>
      {a.notes && <p className="mt-3 text-[13px] text-ink/75"><span className="label">Crew notes from the update file </span>{a.notes}</p>}
    </div>
  )
}

/* ---------- page ---------- */

export default function ScenariosPage() {
  const [rev, setRev] = useState(0)
  const cat = useApi<Catalog>('/api/scenarios', rev)
  const st = useApi<ScState>('/api/scenarios/state', rev)
  const [busy, setBusy] = useState<string | null>(null)
  const [fail, setFail] = useState<{ title: string; detail: string } | null>(null)
  const [last, setLast] = useState<Result | null>(null)
  const [confirming, setConfirming] = useState(false)
  const applied = useMemo(() => cat.data?.applied ?? [], [cat.data])

  const replay = useCallback(
    async (ids: string[]) => {
      const label = ids.join(' + ')
      setBusy(ids.join('+'))
      setFail(null)
      const wasApplied = ids.every((id) => applied.includes(id))
      try {
        const before = await takeSnap()
        const r = await fetch('/api/scenarios/replay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
        if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`)
        const res = (await r.json()) as Replay
        const after = await takeSnap()
        setLast((p) => ({ ids, wasApplied, before, after, res, n: (p?.n ?? 0) + 1 }))
        setRev((x) => x + 1)
        const rows = res.results.reduce((a, x) => a + x.accepted, 0)
        const rejected = res.results.filter((x) => !x.ok).map((x) => x.id)
        const moved = before && after ? after.rows.filter((a) => before.rows.find((b) => b.dma_id === a.dma_id)?.rank !== a.rank).length : null
        if (rejected.length) toast(`${label} replayed, but ${rejected.join(', ')} was rejected. Open the file list in the result for the reason.`, 'warn')
        else toast(wasApplied ? `${label} was already applied. The queue is unchanged.` : `${label} replayed: ${rows} ${rows === 1 ? 'row' : 'rows'} applied${moved == null ? '' : `, ${moved} of ${after!.rows.length} DMAs changed rank`}.`)
      } catch (e) {
        const m = (e as Error).message
        setFail({ title: `Replay ${label} failed`, detail: m })
        toast(`Replay ${label} failed. Check the message on the page, then try again.`, 'crit')
      } finally {
        setBusy(null)
      }
    },
    [applied],
  )

  const reset = useCallback(async () => {
    setConfirming(false)
    setBusy('reset')
    setFail(null)
    try {
      const r = await fetch('/api/admin/reset', { method: 'POST' })
      if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`)
      setLast(null)
      setRev((x) => x + 1)
      toast('Back to the baseline. Scenario rows, sensors and the work-order audit are cleared.')
    } catch (e) {
      setFail({ title: 'Reset failed', detail: (e as Error).message })
      toast('Reset failed. Check the message on the page, then try again.', 'crit')
    } finally {
      setBusy(null)
    }
  }, [])

  // bring the comparison into view once it has rendered
  const n = last?.n
  useEffect(() => {
    if (n) setTimeout(() => document.getElementById('result')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
  }, [n])

  const scenarios = cat.data?.scenarios ?? []
  const picks = scenarios.filter((s) => s.demo_pick)
  const others = scenarios.filter((s) => !s.demo_pick)
  const label = last ? last.ids.join(' + ') : ''
  const showSensors = !!st.data && st.data.sensors.some((s) => s.source === 'scenario_c')
  const showAudit = !!st.data && st.data.work_order_audit.length > 0
  const ingest = st.data?.global_ingest_status

  return (
    <div className="space-y-6">
      <PageHeader
        label="Scenario replay"
        title="Scenario"
        accent="replay"
        meta={
          <>
            {ingest && <Badge tone={ingest === 'ok' ? 'ok' : ingest === 'degraded' ? 'warn' : 'crit'} dot>Ingest {ingest}</Badge>}
            {cat.data && <Badge tone={applied.length ? 'accent' : 'ink'}>{applied.length ? `Applied: ${applied.join(', ')}` : 'No scenario applied'}</Badge>}
            {st.data && <Badge tip="Silence and age are measured at this time, not at today's date">Platform clock {st.data.clock.local ?? 'not available'}</Badge>}
            {confirming && <p role="alert" className="w-full text-[13.5px] text-crit">Reset clears scenario rows, sensors, the work-order audit, uploads and every case, then reloads the Data_Pack and the generated history.</p>}
          </>
        }
        actions={
          confirming ? (
            <>
              <Button variant="danger" icon={RotateCcw} onClick={reset}>
                Confirm reset
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button icon={RotateCcw} busy={busy === 'reset'} disabled={!!busy && busy !== 'reset'} onClick={() => setConfirming(true)} data-tip="Clears scenario rows, sensors, the work-order audit and cases">
              Reset to baseline
            </Button>
          )
        }
      >
        Replay the organizers&rsquo; bundles A to E on the baseline, alone or stacked, and compare the ranked queue before and after. Each bundle goes through the same validation as an upload. Nothing is dispatched; the platform only re-ranks and flags.
      </PageHeader>

      {fail && <ErrorNote title={fail.title} detail={fail.detail}>The baseline is unchanged unless the message says otherwise. Try again, or use Reset to baseline.</ErrorNote>}
      {(cat.error || st.error) && <ErrorNote title="Could not load the scenarios" detail={cat.error ?? st.error}>The page tries again after the next action. Check that the API is running.</ErrorNote>}

      <Panel
        icon={FlaskConical}
        tone="voice"
        title="Live demo scenarios"
        sub="B (citizen report flood) and C (stale pressure feed). Run them alone, or together on the same baseline."
        right={
          <span data-tip={busy && busy !== 'B+C' ? 'Wait for the running replay to finish' : undefined} className="inline-flex">
            <Button variant="primary" icon={Layers} busy={busy === 'B+C'} disabled={(!!busy && busy !== 'B+C') || !cat.data} onClick={() => replay(['B', 'C'])}>
              Replay B + C together
            </Button>
          </span>
        }
      >
        {cat.data ? (
          <div className="grid gap-4 lg:grid-cols-2">
            {picks.map((s) => <ScenarioCard key={s.id} s={s} busy={busy} onReplay={replay} big />)}
          </div>
        ) : (
          !cat.error && (
            <div className="grid gap-4 lg:grid-cols-2">
              <Skeleton className="h-80" />
              <Skeleton className="h-80" />
            </div>
          )
        )}
      </Panel>

      {last && (
        <motion.div key={last.n} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
          <Panel
            id="result"
            icon={ArrowUpDown}
            tone="accent"
            title={`Queue before and after ${label}`}
            sub="Read from the ranked queue immediately before and after the replay."
            right={
              <Link to="/app/command" className={COMMAND_LINK}>
                Open in Command center
                <ArrowRight className="size-4" />
              </Link>
            }
          >
            <div className="mb-5 flex flex-wrap gap-2">
              {last.res.results.map((r) => (
                <Badge key={r.id} tone={r.ok ? 'ok' : 'crit'} icon={r.ok ? CheckCircle2 : WifiOff}>{r.id}: {r.ok ? `${r.accepted} ${r.accepted === 1 ? 'row' : 'rows'} applied` : 'rejected'}</Badge>
              ))}
            </div>
            {last.before && last.after ? (
              <BeforeAfter before={last.before} after={last.after} label={label} wasApplied={last.wasApplied} />
            ) : (
              <ErrorNote title="The queue could not be read">The replay went through, but the queue was not available before or after it. Open the Command center to see the current order.</ErrorNote>
            )}
            {last.res.results.flatMap((r) => r.notes).map((n) => <p key={n} className="mt-4 text-[13px] text-ink/65">{n}</p>)}
            <details className="mt-5 rounded-2xl border border-ink/10 p-4">
              <summary className="cursor-pointer text-[13.5px] font-semibold">Files applied ({last.res.results.reduce((a, r) => a + r.batches.length, 0)})</summary>
              <div className="mt-3 grid gap-2.5 md:grid-cols-2">
                {last.res.results.flatMap((r) => r.batches.map((b) => ({ r, b }))).map(({ r, b }) => (
                  <div key={`${r.id}-${b.batch_id}`} className={`rounded-xl border px-3 py-2 text-[13px] ${b.error ? 'border-crit/50 bg-crit/10' : 'border-ink/10'}`}>
                    <span className="font-mono font-semibold">{r.id} · {b.filename}</span> <span className="text-ink/60">into {b.entity}</span>
                    <div className="text-ink/70">
                      {b.error ? `Rejected and logged: ${b.error}` : `${b.accepted} accepted, ${b.rejected} rejected`}
                      {b.warnings.length > 0 && ` · ${b.warnings.length} warning${b.warnings.length > 1 ? 's' : ''}`}
                    </div>
                  </div>
                ))}
              </div>
            </details>
          </Panel>
        </motion.div>
      )}

      {showSensors && st.data && (
        <Panel
          icon={WifiOff}
          tone="pressure"
          title="Pressure sensors"
          sub={`Feed status and last live reading per sensor, with silence measured at the platform clock ${st.data.clock.now ? fmtStamp(st.data.clock.now) : 'not available'}. Last values keep their original observation time, with the flags applied on top.`}
          right={st.data && <Badge tone={ingest === 'ok' ? 'ok' : ingest === 'degraded' ? 'warn' : 'crit'} dot>Global ingest {ingest}</Badge>}
        >
          <SensorList s={st.data} />
        </Panel>
      )}

      {showAudit && st.data && (
        <Panel icon={ClipboardCheck} tone="ok" title="Work-order audit" sub="The update was merged by work-order id. Fields it did not carry, such as owner and priority hint, are kept.">
          <div className="space-y-3">
            {st.data.work_order_audit.map((a, i) => <AuditCard key={`${a.wo_id}-${i}`} a={a} />)}
          </div>
        </Panel>
      )}

      <Panel icon={FlaskConical} tone="flow" title="Other scenarios" sub="A (billing spike), D (combined stress) and E (case closure). Each runs on its own.">
        {cat.data ? (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {others.map((s) => <ScenarioCard key={s.id} s={s} busy={busy} onReplay={replay} />)}
          </div>
        ) : (
          !cat.error && (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              <Skeleton className="h-72" />
              <Skeleton className="h-72" />
              <Skeleton className="h-72" />
            </div>
          )
        )}
        {cat.data && others.length === 0 && <EmptyState icon={FlaskConical} title="No other scenarios found">The Data_Pack has no scenario folders besides the demo picks.</EmptyState>}
      </Panel>
    </div>
  )
}
