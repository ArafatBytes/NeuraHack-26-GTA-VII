import {
  AlertTriangle, ArrowDown, ArrowRight, ArrowUp, CheckCircle2, ClipboardCheck, FileText, FlaskConical, Layers, Minus, Play, Radio, RotateCcw, Sparkles, Star, WifiOff, type LucideIcon,
} from 'lucide-react'
import { useCallback, useState, type CSSProperties, type ReactNode } from 'react'
import { tone } from '../shared'
import { fmtNum, fmtStamp, useApi } from './api'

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

/** One DMA as the before/after table needs it, from /api/queue or (until that exists) from the role scores. */
type Row = {
  dma_id: string; name: string; rank: number; priority: number | null; confidence: number | null; review: boolean | null
  rules: { id: string; name: string }[]; frozen: boolean; reasons: string[]; pattern: string | null
}
type Snap = { source: 'queue' | 'roles'; rows: Row[]; clock: string | null; degraded: string[] }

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
      degraded: q.degraded?.active ? q.degraded.notes ?? [] : [],
      rows: q.items.map((i: any) => ({
        dma_id: i.dma_id, name: i.name, rank: i.rank, priority: i.priority, confidence: i.confidence, review: i.review_required,
        rules: (i.rules_fired ?? []).map((r: any) => ({ id: r.id, name: r.name })), frozen: !!i.frozen?.is_frozen, reasons: i.review_reasons ?? [], pattern: i.pattern_label ?? null,
      })),
    }
  }
  const intel = await getJson<any>('/api/intelligence')
  const dmas = await getJson<{ dma_id: string; name: string }[]>('/api/dmas')
  if (!intel) return null
  const roles = Object.values<any>(intel.roles).filter((r) => r.status !== 'down')
  const ids = Object.keys(roles[0]?.dmas ?? {})
  const rows = ids.map((id) => {
    const env = roles.map((r) => r.dmas[id]).filter(Boolean)
    const mean = (f: (e: any) => number) => env.reduce((a, e) => a + f(e), 0) / Math.max(1, env.length)
    return {
      dma_id: id, name: dmas?.find((d) => d.dma_id === id)?.name ?? id, rank: 0, priority: mean((e) => e.score), confidence: mean((e) => e.confidence), review: null,
      rules: [], frozen: false, reasons: [], pattern: roles[0]?.dmas[id]?.finding ?? null,
    } as Row
  })
  rows.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0)).forEach((r, i) => (r.rank = i + 1))
  return { source: 'roles', rows, clock: intel.clock?.now ?? null, degraded: [] }
}

/* ---------- small pieces ---------- */

const pct = (x: number | null) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`)

function Chip({ toneName, children, icon: Icon, title }: { toneName: string; children: ReactNode; icon?: LucideIcon; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11.5px] font-semibold"
      style={{ color: `var(--color-${toneName})`, background: `color-mix(in srgb, var(--color-${toneName}) 13%, transparent)` }}
    >
      {Icon && <Icon className="size-3.5" />}
      {children}
    </span>
  )
}

function Btn({ onClick, busy, icon: Icon, children, primary, disabled, big }: { onClick: () => void; busy?: boolean; icon: LucideIcon; children: ReactNode; primary?: boolean; disabled?: boolean; big?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy || disabled}
      className={`flex items-center gap-2 rounded-xl font-semibold transition duration-200 disabled:cursor-not-allowed disabled:opacity-55 ${big ? 'h-12 px-6 text-[15px]' : 'h-10 px-4 text-[13.5px]'} ${
        primary ? 'bg-brand shadow-[0_10px_24px_-12px_var(--color-accent)] hover:-translate-y-0.5' : 'border border-ink/12 bg-surface text-ink/85 hover:border-ink/25 hover:text-ink'
      }`}
    >
      <Icon className={`size-4 ${busy ? 'animate-spin' : ''}`} />
      {children}
    </button>
  )
}

const TONE: Record<string, string> = { A: 'ops', B: 'voice', C: 'pressure', D: 'flow', E: 'ok' }

function ScenarioCard({ s, busy, onReplay, big }: { s: Scenario; busy: string | null; onReplay: (ids: string[]) => void; big?: boolean }) {
  const t = TONE[s.id] ?? 'flow'
  return (
    <article className="card card-lift flex min-w-0 flex-col rounded-3xl p-5 md:p-6" style={tone(t)} data-testid={`scenario-${s.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="chip-icon size-12 shrink-0 font-display text-[22px] font-bold">{s.id}</span>
          <div>
            <h3 className={`font-semibold tracking-[-0.02em] ${big ? 'text-[21px]' : 'text-[18px]'}`}>{s.title}</h3>
            <p className="font-mono text-[11.5px] text-ink/50">{s.folder.replace('scenarios/', '')}</p>
          </div>
        </div>
        {s.applied ? (
          <Chip toneName="ok" icon={CheckCircle2} title={s.applied.platform_clock ? `Applied; platform clock then ${s.applied.platform_clock}` : undefined}>Applied</Chip>
        ) : (
          <Chip toneName="ink">Not applied</Chip>
        )}
      </div>
      <div className="mt-4 space-y-3 text-[13.5px] leading-relaxed">
        <p>
          <span className="label">Condition</span>
          <br />
          <span className="text-ink/80">{s.condition}</span>
        </p>
        <p>
          <span className="label">Expected behaviour</span>
          <br />
          <span className="text-ink/80">{s.expected}</span>
        </p>
      </div>
      <div className="mt-4 flex flex-wrap gap-1.5">
        {s.files.map((f) => (
          <span key={f} className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[11.5px] ${s.files_present.includes(f) ? 'border-ink/12 text-ink/70' : 'border-crit/50 text-crit'}`}>
            <FileText className="size-3" />
            {f}
          </span>
        ))}
      </div>
      <div className="mt-5 flex flex-1 items-end">
        <Btn onClick={() => onReplay([s.id])} busy={busy === s.id} disabled={!!busy} icon={Play} primary={big}>
          Replay {s.id}
        </Btn>
      </div>
    </article>
  )
}

/* ---------- before / after ---------- */

function Delta({ a, b, fmt = pct }: { a: number | null; b: number | null; fmt?: (x: number | null) => string }) {
  const changed = a != null && b != null && Math.abs(a - b) >= 0.005
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-[12.5px] tabular-nums">
      <span className="text-ink/50">{fmt(a)}</span>
      <ArrowRight className="size-3 text-ink/30" />
      <span className={changed ? 'font-bold text-ink' : 'text-ink/70'}>{fmt(b)}</span>
      {changed && (
        <span className="rounded px-1 text-[11px] font-semibold" style={{ color: 'var(--color-accent)' }}>
          {b! > a! ? '+' : '-'}
          {Math.round(Math.abs(b! - a!) * 100)}
        </span>
      )}
    </span>
  )
}

function RankMove({ a, b }: { a: number | undefined; b: number | undefined }) {
  if (a == null || b == null) return <span className="text-ink/40">n/a</span>
  const d = a - b // positive: moved up (more urgent)
  const Icon = d > 0 ? ArrowUp : d < 0 ? ArrowDown : Minus
  const color = d === 0 ? 'var(--color-ink)' : d > 0 ? 'var(--color-accent)' : 'var(--color-warn)'
  return (
    <span className="inline-flex items-center gap-1.5 font-mono tabular-nums" style={{ color }}>
      <span className="text-ink/50">#{a}</span>
      <ArrowRight className="size-3 text-ink/30" />
      <span className="font-bold text-ink">#{b}</span>
      <span className="inline-flex items-center gap-0.5 text-[12px] font-semibold" aria-label={d === 0 ? 'rank unchanged' : d > 0 ? `up ${d}` : `down ${-d}`}>
        <Icon className="size-3.5" />
        {d !== 0 && Math.abs(d)}
      </span>
    </span>
  )
}

function BeforeAfter({ before, after, label }: { before: Snap | null; after: Snap | null; label: string }) {
  if (!before || !after) return <p className="text-[13.5px] text-ink/60">The queue could not be read before or after this replay.</p>
  const byId = new Map(before.rows.map((r) => [r.dma_id, r]))
  const rows = [...after.rows].sort((a, b) => a.rank - b.rank)
  const moved = rows.filter((r) => byId.get(r.dma_id)?.rank !== r.rank).length
  return (
    <div>
      {after.source === 'roles' && (
        <p className="mb-3 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-[13px] text-ink/80">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />
          The fused queue (/api/queue) is not available on this server yet. This table compares the four role scores instead: priority is the mean role score, confidence the mean role confidence, and the order is only indicative. Review and rules need the queue.
        </p>
      )}
      {after.degraded.length > 0 && (
        <p className="mb-3 flex items-start gap-2 rounded-xl border border-crit/40 bg-crit/10 px-3 py-2 text-[13px] text-ink/85">
          <WifiOff className="mt-0.5 size-4 shrink-0 text-crit" />
          <span>Degraded mode after {label}: {after.degraded.join(' ')}</span>
        </p>
      )}
      <p className="mb-2 text-[13px] text-ink/60">
        {moved === 0 ? 'No DMA changed rank.' : `${moved} of ${rows.length} DMAs changed rank.`} Platform clock {before.clock ? fmtStamp(before.clock) : 'n/a'} <ArrowRight className="inline size-3" /> {after.clock ? fmtStamp(after.clock) : 'n/a'}.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-left text-[13px]" data-testid="before-after">
          <thead>
            <tr className="label border-b border-ink/10">
              <th className="py-2 pr-3 font-semibold">DMA</th>
              <th className="px-2 py-2 font-semibold">Rank</th>
              <th className="px-2 py-2 font-semibold">Priority</th>
              <th className="px-2 py-2 font-semibold">Confidence</th>
              <th className="px-2 py-2 font-semibold">Review required</th>
              <th className="px-2 py-2 font-semibold">Rules that changed</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const b = byId.get(r.dma_id)
              const was = new Set((b?.rules ?? []).map((x) => x.id))
              const now = new Set(r.rules.map((x) => x.id))
              const added = r.rules.filter((x) => !was.has(x.id))
              const removed = (b?.rules ?? []).filter((x) => !now.has(x.id))
              const changed = b?.rank !== r.rank || b?.review !== r.review || added.length > 0 || removed.length > 0 || b?.frozen !== r.frozen || Math.abs((b?.confidence ?? 0) - (r.confidence ?? 0)) >= 0.005
              return (
                <tr key={r.dma_id} className={`border-b border-ink/[0.06] align-top ${changed ? 'bg-accent/[0.06]' : ''}`}>
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold">{r.name}</div>
                    <div className="font-mono text-[11.5px] text-ink/50">{r.dma_id}</div>
                  </td>
                  <td className="px-2 py-2.5">
                    <RankMove a={b?.rank} b={r.rank} />
                    {r.frozen && !b?.frozen && <div className="mt-1"><Chip toneName="warn" icon={Radio}>rank frozen</Chip></div>}
                  </td>
                  <td className="px-2 py-2.5"><Delta a={b?.priority ?? null} b={r.priority} /></td>
                  <td className="px-2 py-2.5"><Delta a={b?.confidence ?? null} b={r.confidence} /></td>
                  <td className="px-2 py-2.5">
                    {r.review == null ? (
                      <span className="text-ink/40">n/a</span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <Chip toneName={b?.review ? 'warn' : 'ink'}>{b?.review ? 'yes' : 'no'}</Chip>
                        <ArrowRight className="size-3 text-ink/30" />
                        <Chip toneName={r.review ? 'warn' : 'ok'}>{r.review ? 'yes' : 'no'}</Chip>
                      </span>
                    )}
                    {r.review && r.reasons[0] && <div className="mt-1 max-w-[240px] text-[11.5px] text-ink/60">{r.reasons.slice(0, 2).join('; ')}</div>}
                  </td>
                  <td className="px-2 py-2.5">
                    {added.length + removed.length === 0 ? (
                      <span className="text-ink/40">{r.rules.length ? `${r.rules.length} unchanged` : 'none'}</span>
                    ) : (
                      <span className="flex flex-wrap gap-1.5">
                        {added.map((x) => (
                          <Chip key={`+${x.id}`} toneName="ok" title={x.name}>+ {x.id}</Chip>
                        ))}
                        {removed.map((x) => (
                          <Chip key={`-${x.id}`} toneName="crit" title={x.name}>- {x.id}</Chip>
                        ))}
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ---------- scenario-owned state ---------- */

const FEED_TONE: Record<string, string> = { live: 'ok', stale: 'warn', offline: 'crit' }
const silence = (m: number | null) => (m == null ? 'n/a' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`)

function SensorTable({ s }: { s: ScState }) {
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="label">Global ingest</span>
        <Chip toneName={s.global_ingest_status === 'ok' ? 'ok' : s.global_ingest_status === 'degraded' ? 'warn' : 'crit'} icon={s.global_ingest_status === 'ok' ? CheckCircle2 : AlertTriangle}>
          {s.global_ingest_status}
        </Chip>
        <span className="text-[12.5px] text-ink/55">Silence is measured at the platform clock {s.clock.now ? fmtStamp(s.clock.now) : 'n/a'}.</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-[13px]" data-testid="sensor-table">
          <thead>
            <tr className="label border-b border-ink/10">
              <th className="py-2 pr-3 font-semibold">Sensor</th>
              <th className="px-2 py-2 font-semibold">DMA</th>
              <th className="px-2 py-2 font-semibold">Feed status</th>
              <th className="px-2 py-2 font-semibold">Last live</th>
              <th className="px-2 py-2 font-semibold">Silent for</th>
              <th className="px-2 py-2 font-semibold">From</th>
            </tr>
          </thead>
          <tbody>
            {s.sensors.map((x) => (
              <tr key={x.sensor_id} className="border-b border-ink/[0.06]">
                <td className="py-2.5 pr-3 font-mono font-semibold">{x.sensor_id}</td>
                <td className="px-2 py-2.5 font-mono text-[12px]">{x.dma_id}</td>
                <td className="px-2 py-2.5"><Chip toneName={FEED_TONE[x.feed_status]}>{x.feed_status}</Chip></td>
                <td className="px-2 py-2.5 font-mono text-[12.5px]">{x.last_live_at ? fmtStamp(x.last_live_at) : 'no live reading recorded'}</td>
                <td className="px-2 py-2.5 font-mono text-[12.5px] tabular-nums">{x.feed_status === 'live' && x.silent_minutes === 0 ? 'live now' : silence(x.silent_minutes)}</td>
                <td className="px-2 py-2.5 text-[12px] text-ink/55">{x.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

const show = (v: unknown) => (v == null || v === '' ? 'empty' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? fmtStamp(v) : String(v))

function AuditCard({ a }: { a: AuditEntry }) {
  return (
    <div className="rounded-2xl border border-ink/10 bg-surface/60 p-4" data-testid="audit-entry">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="font-mono text-[15px] font-bold">{a.wo_id}</span>
        <Chip toneName="ok" icon={ClipboardCheck}>closed {a.closed_at ? fmtStamp(a.closed_at) : ''}</Chip>
        {!('assignee_role' in a.changes) && <Chip toneName="flow">assignee kept: {a.assignee_role ?? 'none'}</Chip>}
        {a.cases_closed && (a.cases_closed.length > 0 ? (
          <Chip toneName="ok" icon={CheckCircle2}>case {a.cases_closed.join(', ')} resolved</Chip>
        ) : (
          <Chip toneName="ink">no open case was linked to {a.wo_id}</Chip>
        ))}
        <span className="ml-auto text-[12px] text-ink/55">recorded at platform clock {fmtStamp(a.at)} · {a.source}</span>
      </div>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
        {Object.entries(a.changes).filter(([f]) => f !== 'notes').map(([f, c]) => (
          <div key={f} className="flex items-baseline gap-2">
            <dt className="w-32 shrink-0 font-mono text-[12px] text-ink/55">{f}</dt>
            <dd className="min-w-0">
              <span className="text-ink/50 line-through">{show(c.old)}</span> <ArrowRight className="inline size-3 text-ink/30" /> <span className="font-semibold">{show(c.new)}</span>
            </dd>
          </div>
        ))}
      </dl>
      {a.notes && <p className="mt-3 text-[13px] text-ink/75"><span className="label">Crew notes (from the update file) </span>{a.notes}</p>}
    </div>
  )
}

function Panel({ icon: Icon, toneName, title, sub, children, right, id }: { icon: LucideIcon; toneName: string; title: string; sub?: ReactNode; children: ReactNode; right?: ReactNode; id?: string }) {
  return (
    <section id={id} className="card min-w-0 rounded-3xl p-5 md:p-7" style={tone(toneName)}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3.5">
          <span className="chip-icon size-10 shrink-0"><Icon className="size-[18px]" /></span>
          <div>
            <h2 className="text-[19px] font-semibold tracking-[-0.02em]">{title}</h2>
            {sub && <p className="mt-0.5 text-[13.5px] text-ink/60">{sub}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </section>
  )
}

/* ---------- page ---------- */

export default function ScenariosPage() {
  const [rev, setRev] = useState(0)
  const cat = useApi<Catalog>('/api/scenarios', rev)
  const st = useApi<ScState>('/api/scenarios/state', rev)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [last, setLast] = useState<{ ids: string[]; before: Snap | null; after: Snap | null; res: Replay } | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const replay = useCallback(async (ids: string[]) => {
    setBusy(ids.join('+'))
    setErr(null)
    setNote(null)
    try {
      const before = await takeSnap()
      const r = await fetch('/api/scenarios/replay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
      if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`)
      const res = (await r.json()) as Replay
      const after = await takeSnap()
      setLast({ ids, before, after, res })
      setRev((x) => x + 1)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }, [])

  const reset = useCallback(async () => {
    setBusy('reset')
    setErr(null)
    try {
      const r = await fetch('/api/admin/reset', { method: 'POST' })
      if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 300)}`)
      setLast(null)
      setNote('Back to the Data_Pack baseline: scenario rows, sensors and the work-order audit are cleared.')
      setRev((x) => x + 1)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(null)
    }
  }, [])

  const scenarios = cat.data?.scenarios ?? []
  const picks = scenarios.filter((s) => s.demo_pick)
  const others = scenarios.filter((s) => !s.demo_pick)
  const label = last ? last.ids.join(' + ') : ''
  const showSensors = !!st.data && st.data.sensors.some((s) => s.source === 'scenario_c')
  const showAudit = !!st.data && st.data.work_order_audit.length > 0
  const heading: CSSProperties = { fontFamily: 'var(--font-display)' }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label">Scenario replay</p>
          <h1 className="text-[30px] font-bold tracking-[-0.03em] md:text-[38px]" style={heading}>
            Replay the organizers&rsquo; scenarios
          </h1>
          <p className="mt-1 max-w-3xl text-[14.5px] text-ink/65">
            Each scenario is applied through the same validation as any upload. Replays are idempotent and compose on one baseline, so B and C can run together in either order. Nothing is dispatched; the platform only re-ranks and flags.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {st.data && (
            <>
              <Chip toneName={st.data.global_ingest_status === 'ok' ? 'ok' : 'warn'} icon={st.data.global_ingest_status === 'ok' ? CheckCircle2 : AlertTriangle}>ingest {st.data.global_ingest_status}</Chip>
              <span className="font-mono text-[12px] text-ink/55">clock {st.data.clock.local ?? 'n/a'}</span>
            </>
          )}
          <Btn onClick={reset} busy={busy === 'reset'} disabled={!!busy} icon={RotateCcw}>Reset to baseline</Btn>
        </div>
      </header>

      {(err || cat.error || st.error) && (
        <p role="alert" className="rounded-xl border border-crit/40 bg-crit/10 px-4 py-3 text-[13.5px] text-ink/85">{err ?? cat.error ?? st.error}</p>
      )}
      {note && <p className="rounded-xl border border-ok/40 bg-ok/10 px-4 py-3 text-[13.5px] text-ink/85">{note}</p>}

      <section className="relative overflow-hidden rounded-[2rem] border border-accent/25 p-5 md:p-7" style={{ background: 'color-mix(in srgb, var(--color-accent) 6%, var(--color-surface))' }} aria-label="Live demo picks">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="chip-icon size-11" style={tone('accent')}><Star className="size-5" /></span>
            <div>
              <h2 className="text-[22px] font-semibold tracking-[-0.02em]">Live demo picks</h2>
              <p className="text-[13.5px] text-ink/60">Scenario B (report flood) and C (stale pressure feed), alone or together on the same baseline.</p>
            </div>
          </div>
          <Btn big primary onClick={() => replay(['B', 'C'])} busy={busy === 'B+C'} disabled={!!busy || !cat.data} icon={Layers}>
            Replay B + C together
          </Btn>
        </div>
        <div className="grid gap-5 lg:grid-cols-2">
          {picks.map((s) => (
            <ScenarioCard key={s.id} s={s} busy={busy} onReplay={replay} big />
          ))}
        </div>
      </section>

      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {others.map((s) => (
          <ScenarioCard key={s.id} s={s} busy={busy} onReplay={replay} />
        ))}
      </div>
      {!cat.data && !cat.error && <p className="text-[13.5px] text-ink/55">Loading scenarios...</p>}

      {last && (
        <Panel
          id="result"
          icon={Sparkles}
          toneName="accent"
          title={`Queue before and after ${label}`}
          sub={`Read from ${last.after?.source === 'roles' ? '/api/intelligence' : '/api/queue'} immediately before and after the replay.`}
          right={
            <div className="flex flex-wrap gap-2">
              {last.res.results.map((r) => (
                <Chip key={r.id} toneName={r.ok ? 'ok' : 'crit'} icon={r.ok ? CheckCircle2 : AlertTriangle}>{r.id}: {r.ok ? `${r.accepted} rows applied` : 'rejected'}</Chip>
              ))}
            </div>
          }
        >
          <div className="mb-5 grid gap-3 md:grid-cols-2">
            {last.res.results.flatMap((r) => r.batches.map((b) => ({ r, b }))).map(({ r, b }) => (
              <div key={`${r.id}-${b.batch_id}`} className={`rounded-xl border px-3 py-2 text-[12.5px] ${b.error ? 'border-crit/50 bg-crit/10' : 'border-ink/10 bg-surface/60'}`}>
                <span className="font-mono font-semibold">{r.id} · {b.filename}</span> <span className="text-ink/55">→ {b.entity}</span>
                <div className="text-ink/70">
                  {b.error ? `Rejected and logged: ${b.error}` : `${b.accepted} accepted, ${b.rejected} rejected`}
                  {b.warnings.length > 0 && ` · ${b.warnings.length} warning${b.warnings.length > 1 ? 's' : ''}`}
                </div>
              </div>
            ))}
          </div>
          {last.res.results.flatMap((r) => r.notes).map((n) => (
            <p key={n} className="mb-2 text-[13px] text-ink/65">{n}</p>
          ))}
          <BeforeAfter before={last.before} after={last.after} label={label} />
        </Panel>
      )}

      {showSensors && st.data && (
        <Panel icon={WifiOff} toneName="pressure" title="Pressure sensors after scenario C" sub="Feed status and last live reading per sensor; last metric values keep their original observation time, with the flags applied on top.">
          <SensorTable s={st.data} />
        </Panel>
      )}

      {showAudit && st.data && (
        <Panel icon={ClipboardCheck} toneName="ok" title="Work-order audit after scenario E" sub="The update was merged by work-order id; fields it did not carry (owner, priority hint) are kept.">
          <div className="space-y-3">
            {st.data.work_order_audit.map((a, i) => (
              <AuditCard key={`${a.wo_id}-${i}`} a={a} />
            ))}
          </div>
        </Panel>
      )}

      {cat.data && cat.data.applied.length === 0 && !last && (
        <p className="flex items-center gap-2 text-[13px] text-ink/55">
          <FlaskConical className="size-4" />
          Baseline state: no scenario applied. {fmtNum(scenarios.length, 0)} scenarios are ready in the Data_Pack.
        </p>
      )}
    </div>
  )
}
