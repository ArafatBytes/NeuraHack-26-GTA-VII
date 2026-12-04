import { Activity, ArrowRight, BrainCircuit, ChevronRight, DatabaseZap, FileWarning, Gauge, LoaderCircle, MessageSquareText, Pause, Play, RadioTower, RotateCcw, ScrollText, Server, Timer, TriangleAlert, Truck, Waves, Wrench, type LucideIcon } from 'lucide-react'
import { motion } from 'motion/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { EASE, Link, tone, useQueryParam } from '../shared'
import { ago, fmtNum, useApi, type DbState } from './api'
import { AnimatedNumber, Badge, Button, EmptyState, ErrorNote, PageHeader, Panel, Skeleton, StatTile, toast } from './ui'

/* ---------- types (endpoints: /api/health, /api/queue, /api/admin/chaos, /api/events, /api/metrics/summary, /api/loadtest/latest) ---------- */

type Status = 'ok' | 'degraded' | 'down'
type RoleHealth = { role: string; title: string; version: string; status: Status; error: string | null; latency_ms: number | null; dmas: number }
type HealthFull = {
  status: 'ok' | 'degraded'
  version: string
  phase: number
  uptime_s: number
  db: DbState
  ingest: { accepted: number; rejected_rows: number; state_version: number; loaded_from: string }
  global_ingest_status?: unknown
  roles: RoleHealth[]
}
type QueueMeta = { ranker: string; policy_version: string; computed_ms: number; degraded: { active: boolean; roles_down: string[]; notes: string[] } }
type Chaos = { db_down: boolean; db_configured: boolean; db: DbState; roles_disabled: string[] }
type Ev = { ts: string; level: string; event: string; [k: string]: unknown }
type Latency = { p50: number | null; p95: number | null; p99: number | null; max: number | null }
type Metrics = {
  uptime_s: number
  window_s: number
  requests: { total: number; errors_5xx: number; client_errors_4xx: number; error_rate: number; per_minute: number[] }
  latency_ms: Latency
  routes: ({ route: string; count: number; errors: number } & Latency)[]
  ingest: { batches: number; accepted: number; rejected: number }
  roles: Record<string, { runs: number; failed: number; last_ms: number | null; last_status: string | null }>
  fusion: { recomputes: number; last_ms: number | null; ranker: string | null; policy_version: string | null }
}
type LoadTest =
  | { available: false; error?: string }
  | {
      available: true
      finished_at: string
      base_url: string
      smoke?: boolean
      method: string
      duration_s: number
      vus_max: number
      requests: number
      rps: number
      error_rate: number
      latency_ms: { p50: number; p90: number; p95: number; p99: number; max: number }
      per_endpoint: Record<string, { p50: number; p95: number; p99: number }>
      thresholds: { metric: string; rule: string; passed: boolean }[]
      passed: boolean
    }
type Result = { tone: string; text: string; to?: string; link?: string }

const STATUS_TONE: Record<string, string> = { ok: 'ok', connected: 'ok', degraded: 'warn', down: 'crit', unreachable: 'crit', schema_missing: 'warn', disabled: 'warn', unknown: 'ink' }
const LEVEL_TONE: Record<string, string> = { info: 'accent', warning: 'warn', error: 'crit' }
const EVENT_TYPES = ['ingest', 'role', 'fusion', 'db', 'state', 'scenario', 'case', 'chaos']
// one colour per role, the same as on the Intelligence page: temporal = flow, hydraulic = pressure, reports = voice, impact = ops
const ROLE_LOOK: Record<string, { icon: LucideIcon; tone: string }> = {
  temporal: { icon: Activity, tone: 'flow' },
  hydraulic: { icon: Waves, tone: 'pressure' },
  reports: { icon: MessageSquareText, tone: 'voice' },
  impact: { icon: Truck, tone: 'ops' },
}
const DB_SHORT: Record<string, string> = { connected: 'Connected', schema_missing: 'Schema missing', unreachable: 'Unreachable', disabled: 'Not configured', unknown: 'Checking' }
const SECTIONS = [
  ['services', 'Services'],
  ['roles', 'Roles'],
  ['switches', 'Failure switches'],
  ['events', 'Event feed'],
  ['metrics', 'Request metrics'],
  ['loadtest', 'Load test'],
]

const fmtUptime = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
const ms = (v: number | null | undefined) => (v == null ? 'not available' : `${fmtNum(v, v < 10 ? 1 : 0)} ms`)
const crit = 'color-mix(in srgb, var(--color-crit) 78%, var(--color-ink))'

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 200)}`)
  return r.json()
}

/** Like useApi, but `refresh()` can be awaited, so a switch stays busy until the page shows the state the server now has. */
function usePoll<T>(path: string, intervalMs: number) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(
    () =>
      fetch(path)
        .then(async (r) => (r.ok ? r.json() : Promise.reject(new Error(`${r.status} ${(await r.text()).slice(0, 200)}`))))
        .then((d: T) => (setData(d), setError(null)))
        .catch((e: Error) => setError(e.message)),
    [path],
  )
  useEffect(() => {
    void refresh()
    const id = setInterval(() => void refresh(), intervalMs)
    return () => clearInterval(id)
  }, [refresh, intervalMs])
  return { data, error, refresh }
}

/* ---------- controls ---------- */

/** On means the failure is active. Stays busy (spinner in the knob) while its request runs. */
function Switch({ on, busy, label, onChange, tip }: { on: boolean; busy: boolean; label: string; onChange: () => void; tip?: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} aria-busy={busy || undefined} disabled={busy} data-tip={tip} onClick={onChange} className="group grid h-10 w-[3.75rem] shrink-0 place-items-center rounded-full disabled:cursor-wait">
      <span className={`relative h-7 w-12 rounded-full border transition-colors duration-200 ${on ? 'border-crit bg-crit' : 'border-ink/25 bg-ink/15 group-hover:bg-ink/25'}`}>
        <motion.span className="absolute top-0.5 left-0.5 grid size-5 place-items-center rounded-full bg-white shadow-sm" animate={{ x: on ? 20 : 0 }} transition={{ duration: 0.25, ease: EASE }}>
          {busy && <LoaderCircle className="size-3 animate-spin text-ink/70" />}
        </motion.span>
      </span>
    </button>
  )
}

function Outcome({ r }: { r?: Result }) {
  return (
    <div aria-live="polite">
      {r && (
        <motion.div key={r.text} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} className="mt-3 rounded-xl px-3.5 py-3 text-[13.5px] leading-relaxed" style={{ background: `color-mix(in srgb, var(--color-${r.tone}) 10%, transparent)`, border: `1px solid color-mix(in srgb, var(--color-${r.tone}) 24%, transparent)` }}>
          <p className="flex items-start gap-2.5">
            <span className="mt-[7px] size-2 shrink-0 rounded-full" style={{ background: `var(--color-${r.tone})` }} />
            <span className="min-w-0 break-words">{r.text}</span>
          </p>
          {r.to && (
            <Link to={r.to} className="mt-2 ml-[18px] inline-flex items-center gap-1.5 font-semibold text-accent hover:underline">
              {r.link}
              <ArrowRight className="size-3.5" />
            </Link>
          )}
        </motion.div>
      )}
    </div>
  )
}

/* ---------- services ---------- */

function Services({ h, q, qErr }: { h: HealthFull; q: QueueMeta | null; qErr: string | null }) {
  const gis = h.global_ingest_status
  const gisText = gis == null ? null : typeof gis === 'string' ? gis : String((gis as Record<string, unknown>).message ?? (gis as Record<string, unknown>).status ?? JSON.stringify(gis))
  const feedOk = !gisText || !/degrad|stale|offline/i.test(gisText)
  const dbState = h.db.status === 'connected' && h.db.pending_sync ? 'degraded' : h.db.status
  return (
    <section id="services" aria-labelledby="services-h" className="scroll-mt-[calc(var(--header-h)_+_1.75rem)]">
      <h2 id="services-h" className="sr-only">
        Service state
      </h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={Server} tone={STATUS_TONE[h.status]} value={`v${h.version}`} label={`API is ${h.status}`} sub={`Up ${fmtUptime(h.uptime_s)}. State version ${h.ingest.state_version}, loaded from ${h.ingest.loaded_from}`} />
        <StatTile
          icon={DatabaseZap}
          tone={STATUS_TONE[dbState]}
          value={DB_SHORT[h.db.status] ?? h.db.status}
          label="Database"
          sub={h.db.status === 'disabled' ? 'No database is configured: everything lives in memory for this run.' : h.db.pending_sync ? 'Some rows exist only in memory and sync when the database is back.' : h.db.status === 'connected' ? `Everything is stored in the database. Checked ${h.db.checked_at ? ago(h.db.checked_at) : 'just now'}` : h.db.detail}
        />
        <StatTile
          icon={RadioTower}
          tone={feedOk ? 'ok' : 'warn'}
          to="/app/ingest"
          tip="Open Data & ingest"
          value={
            <>
              <AnimatedNumber value={h.ingest.accepted} format={(n) => fmtNum(n, 0)} /> rows
            </>
          }
          label="Ingested"
          sub={`${fmtNum(h.ingest.rejected_rows, 0)} rejected rows kept with reasons. ${gisText ? `Feeds: ${gisText}` : 'No stale or offline feed reported'}`}
        />
        {q ? (
          <StatTile
            icon={Gauge}
            tone={q.ranker === 'fusion' && !q.degraded.active ? 'ok' : 'warn'}
            to="/app/command"
            tip="Open the Command center"
            value={q.ranker === 'fusion' ? 'Fusion' : 'Fallback'}
            label="Ranker"
            sub={`Policy ${q.policy_version}, computed in ${fmtNum(q.computed_ms, 0)} ms. ${q.degraded.active ? (q.degraded.notes[0] ?? 'Degraded mode is active.') : 'All roles feed the ranking.'}`}
          />
        ) : qErr ? (
          <StatTile icon={Gauge} tone="warn" value="Not available" label="Ranker" sub={`The queue did not answer: ${qErr.slice(0, 80)}`} />
        ) : (
          <Skeleton className="h-[98px]" />
        )}
      </div>
    </section>
  )
}

function Roles({ h, m }: { h: HealthFull; m: Metrics | null }) {
  return (
    <Panel id="roles" icon={BrainCircuit} tone="flow" title="Intelligence roles" sub="Four independent roles read the data and feed one ranking. A role that is down is named here and in the queue.">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {h.roles.map((r) => {
          const look = ROLE_LOOK[r.role] ?? { icon: Server, tone: 'ink' }
          const runs = m?.roles[r.role]
          return (
            <div key={r.role} className="rounded-2xl border border-ink/10 p-4" style={tone(look.tone)}>
              <div className="flex items-start justify-between gap-2">
                <span className="chip-icon size-9 shrink-0">
                  <look.icon className="size-4" />
                </span>
                <Badge tone={STATUS_TONE[r.status]} dot>
                  {r.status}
                </Badge>
              </div>
              <h3 className="mt-3 text-[15px] leading-snug font-semibold">{r.title}</h3>
              <p className="mt-1 font-mono text-[12.5px] text-ink/65">
                v{r.version}
                {r.status === 'ok' && r.latency_ms != null && `, ${fmtNum(r.latency_ms, 0)} ms, ${r.dmas} DMAs`}
              </p>
              {runs && (
                <p className="mt-0.5 text-[13px] text-ink/60">
                  {runs.runs} {runs.runs === 1 ? 'run' : 'runs'}, {runs.failed} failed
                </p>
              )}
              {r.error && (
                <p className="mt-2 text-[13px] leading-snug" style={{ color: crit }}>
                  {r.error}
                </p>
              )}
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

/* ---------- failure switches ---------- */

function Switches({ h, chaos, refresh }: { h: HealthFull; chaos: Chaos | null; refresh: () => Promise<unknown> }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [res, setRes] = useState<Record<string, Result | undefined>>({})
  const disabled = new Set(chaos?.roles_disabled ?? [])
  const anyOn = disabled.size > 0 || !!chaos?.db_down

  const run = async (key: string, slot: string, fn: () => Promise<Result>) => {
    setBusy(key)
    try {
      const r = await fn()
      setRes((x) => ({ ...x, [slot]: r }))
      toast(r.tone === 'crit' ? r.text : r.text.split('. ')[0].replace(/\.$/, ''), r.tone === 'crit' ? 'crit' : (r.tone as 'ok' | 'warn'))
    } catch (e) {
      const text = `The request failed: ${(e as Error).message}. Check that the API is running, then try again.`
      setRes((x) => ({ ...x, [slot]: { tone: 'crit', text } }))
      toast(text, 'crit')
    } finally {
      await refresh()
      setBusy(null)
    }
  }

  const queueText = async () => {
    const q = await fetch('/api/queue').then((r) => (r.ok ? (r.json() as Promise<QueueMeta>) : null)).catch(() => null)
    return q ? ` Queue: ${q.ranker} ranker${q.degraded.active ? `, degraded mode on${q.degraded.notes[0] ? ` (${q.degraded.notes[0]})` : ''}` : ', no degraded mode'}.` : ' Queue not reachable.'
  }

  const toggleRole = (role: string, title: string) =>
    run(`role:${role}`, 'role', async () => {
      const off = !disabled.has(role)
      await call(`/api/admin/roles/${role}/${off ? 'disable' : 'enable'}`)
      const fresh = await fetch('/api/health').then((r) => r.json() as Promise<HealthFull>)
      const now = fresh.roles.find((x) => x.role === role)
      const others = fresh.roles.filter((x) => x.role !== role && x.status !== 'down').length
      const qText = await queueText()
      const link = { to: '/app/command', link: 'See the effect in the Command center' }
      return off
        ? { tone: 'warn', text: `${title} is now ${now?.status ?? 'down'}. ${others} of ${fresh.roles.length - 1} other roles still run.${qText}`, ...link }
        : { tone: 'ok', text: `${title} is back: ${now?.status ?? 'running'}${now?.latency_ms != null ? `, ${fmtNum(now.latency_ms, 0)} ms` : ''}.${qText}`, ...link }
    })

  const toggleDb = () =>
    run('db', 'db', async () => {
      const down = !chaos?.db_down
      const r = await call<Chaos & { synced: boolean; note?: string; error?: string }>('/api/admin/chaos/db', { down })
      const link = { to: '/app/command', link: 'See the database state in the Command center' }
      if (r.note) return { tone: 'warn', text: r.note, ...link }
      if (down) return { tone: 'warn', text: `Database is ${r.db.status}. The platform keeps answering from memory; new rows are accepted and marked not yet synced.`, ...link }
      return r.error ? { tone: 'crit', text: `Database restored but resync failed: ${r.error}` } : { tone: 'ok', text: `Database is ${r.db.status}${r.synced ? '; held rows were synced automatically' : r.db.pending_sync ? '; rows are still waiting to sync' : ''}.`, ...link }
    })

  const sendInvalid = () =>
    run('invalid', 'invalid', async () => {
      const r = await call<{ accepted: number; rejected: number; rejections: { row_number: number; reasons: { code: string }[] }[] }>('/api/ingest/samples/invalid')
      const codes = [...new Set(r.rejections.flatMap((x) => x.reasons.map((y) => y.code)))]
      return { tone: 'ok', text: `${r.accepted} rows accepted, ${r.rejected} rejected${codes.length ? ` (${codes.join(', ')})` : ''}. The API kept running.`, to: '/app/ingest', link: 'See each row and reason in Data & ingest' }
    })

  const restoreAll = () =>
    run('all', 'role', async () => {
      const roles = [...disabled]
      for (const r of roles) await call(`/api/admin/roles/${r}/enable`)
      if (chaos?.db_down) await call('/api/admin/chaos/db', { down: false })
      const text = `Restored ${[roles.length ? `${roles.length} ${roles.length === 1 ? 'role' : 'roles'}` : '', chaos?.db_down ? 'the database' : ''].filter(Boolean).join(' and ')}.${await queueText()}`
      setRes((x) => ({ ...x, db: undefined }))
      return { tone: 'ok', text, to: '/app/command', link: 'See the effect in the Command center' }
    })

  const block = 'rounded-2xl border border-ink/10 p-4 md:p-5'
  const expect = (t: string) => (
    <p className="mt-2.5 text-[13.5px] leading-relaxed text-ink/65">
      <span className="font-semibold text-ink/80">Expected: </span>
      {t}
    </p>
  )

  return (
    <Panel
      id="switches"
      icon={Wrench}
      tone="crit"
      title="Failure switches"
      sub="Break things on purpose to see the platform say so and keep going. Nothing here controls a valve or dispatches a crew."
      right={
        <span data-tip={anyOn ? undefined : 'Nothing is switched off'} data-tip-align="end">
          <Button variant="secondary" icon={RotateCcw} busy={busy === 'all'} disabled={!anyOn} onClick={restoreAll}>
            Restore everything
          </Button>
        </span>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <div className={block}>
          <h3 className="text-[16px] font-semibold">Take a role offline</h3>
          {expect("the role's tile turns red and says why. The other roles are still fused, the gap is shown, confidence is capped, every row needs human review and no crew is suggested until the role is back. If the temporal (model) role is down, the queue switches to the fallback ranker.")}
          <ul className="mt-4 space-y-2">
            {h.roles.map((r) => {
              const look = ROLE_LOOK[r.role] ?? { icon: Server, tone: 'ink' }
              const off = disabled.has(r.role)
              return (
                <li key={r.role} className="flex items-center gap-3 rounded-xl border border-ink/10 py-1 pr-1 pl-3 transition-colors duration-200" style={{ ...tone(look.tone), background: off ? 'color-mix(in srgb, var(--color-crit) 7%, transparent)' : undefined }}>
                  <span className="chip-icon size-8 shrink-0">
                    <look.icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] leading-tight font-semibold">{r.title}</span>
                    <span className="block text-[12.5px] text-ink/60" style={off ? { color: crit } : undefined}>
                      {off ? 'Offline, switched off here' : r.status === 'ok' ? `Running, ${ms(r.latency_ms)}` : `${r.status}: ${r.error ?? 'no detail'}`}
                    </span>
                  </span>
                  <Switch on={off} busy={busy === `role:${r.role}` || busy === 'all'} label={`${r.title} offline`} tip={off ? 'Turn back on' : 'Take offline'} onChange={() => toggleRole(r.role, r.title)} />
                </li>
              )
            })}
          </ul>
          <Outcome r={res.role} />
        </div>

        <div className="space-y-4">
          <div className={block} style={tone('pressure')}>
            <div className="flex items-start gap-3">
              <span className="chip-icon size-9 shrink-0">
                <DatabaseZap className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-[16px] font-semibold">Simulate a database outage</h3>
                <p className="text-[12.5px] text-ink/60" style={chaos?.db_down ? { color: crit } : undefined}>
                  {chaos?.db_down ? 'Outage on' : 'Database in its normal state'}
                </p>
              </div>
              <Switch on={!!chaos?.db_down} busy={busy === 'db' || busy === 'all'} label="Database outage" tip={chaos?.db_down ? 'End the outage' : 'Start an outage'} onChange={toggleDb} />
            </div>
            {expect('the top bar shows the database as unreachable and the platform keeps working from memory. New uploads are accepted but marked not yet synced. When the outage ends, the held rows are written to the database automatically.')}
            {chaos && !chaos.db_configured && <p className="mt-2 text-[13.5px] text-ink/65">No Supabase is configured on this deployment, so the switch changes nothing visible.</p>}
            <Outcome r={res.db} />
          </div>

          <div className={block} style={tone('voice')}>
            <div className="flex flex-wrap items-start gap-3">
              <span className="chip-icon size-9 shrink-0">
                <FileWarning className="size-4" />
              </span>
              <h3 className="min-w-0 flex-1 basis-40 pt-1.5 text-[16px] font-semibold">Send the organizers&rsquo; invalid file</h3>
              <Button variant="primary" icon={FileWarning} busy={busy === 'invalid'} onClick={sendInvalid}>
                Send invalid file
              </Button>
            </div>
            {expect('bad rows are rejected one by one with a reason (unknown DMA, out-of-range value, bad timestamp, wrong type, missing field), good rows are kept, and every rejection is logged. The API never crashes on a bad file.')}
            <Outcome r={res.invalid} />
          </div>
        </div>
      </div>
    </Panel>
  )
}

/* ---------- event feed ---------- */

const evKey = (e: Ev) => `${e.ts}|${e.event}|${e.dma_id ?? ''}|${e.rank ?? ''}`

function EventFeed() {
  const [typeQ, setTypeQ] = useQueryParam('events')
  const type = EVENT_TYPES.includes(typeQ ?? '') ? (typeQ as string) : ''
  const [frozen, setFrozen] = useState<{ type: string; rows: Ev[]; manual: boolean } | null>(null)
  const { data, error } = useApi<{ events: Ev[]; buffer: number }>(`/api/events?limit=80${type ? `&type=${type}` : ''}`, 0, 3000)
  const box = useRef<HTMLDivElement>(null)
  const hold = frozen && frozen.type === type ? frozen : null
  const rows = hold?.rows ?? data?.events ?? null
  const fresh = hold && data ? (() => { const i = data.events.findIndex((e) => evKey(e) === (hold.rows[0] ? evKey(hold.rows[0]) : '')); return i < 0 ? data.events.length : i })() : 0

  const resume = () => {
    setFrozen(null)
    box.current?.scrollTo({ top: 0 })
  }
  const onScroll = () => {
    const top = box.current?.scrollTop ?? 0
    // reading further down: hold the list still; back at the top: let new rows in again
    if (top > 40 && !hold && data) setFrozen({ type, rows: data.events, manual: false })
    else if (top <= 4 && hold && !hold.manual) setFrozen(null)
  }

  return (
    <Panel id="events" icon={ScrollText} tone="accent" title="Event feed" sub="Structured log events, newest first, refreshed every 3 seconds. Times are UTC. Personal data is masked before it is stored.">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter events by type" className="scroll-thin -mx-1 flex min-w-0 gap-1.5 overflow-x-auto px-1 py-1 sm:flex-wrap">
          {['', ...EVENT_TYPES].map((t) => (
            <button key={t} type="button" aria-pressed={t === type} onClick={() => (setTypeQ(t || null), setFrozen(null))} className={`h-9 shrink-0 rounded-full border px-3.5 font-mono text-[12.5px] font-semibold transition-colors duration-200 ${t === type ? 'border-accent/40 bg-accent/12 text-accent' : 'border-ink/12 text-ink/65 hover:border-ink/25 hover:text-ink'}`}>
              {t ? `${t}.*` : 'All events'}
            </button>
          ))}
        </div>
        <Button size="sm" variant="secondary" icon={hold?.manual ? Play : Pause} onClick={() => (hold ? resume() : data && setFrozen({ type, rows: data.events, manual: true }))} disabled={!data}>
          {hold?.manual ? 'Resume feed' : 'Pause feed'}
        </Button>
      </div>
      <div className="relative mt-3">
        {hold && (
          <div className="mb-2 flex items-center justify-between gap-3 rounded-xl bg-ink px-3.5 py-2 text-[13px] text-bg" role="status">
            <span>{hold.manual ? 'Feed paused.' : 'Holding the list while you read.'} {fresh > 0 ? `${fresh} new ${fresh === 1 ? 'event' : 'events'}.` : 'No new events.'}</span>
            <button type="button" onClick={resume} className="shrink-0 font-semibold underline underline-offset-2">
              Show latest
            </button>
          </div>
        )}
        <div ref={box} onScroll={onScroll} tabIndex={0} role="log" aria-live="off" aria-label="Event feed" className="scroll-thin max-h-[460px] overflow-y-auto rounded-2xl border border-ink/10">
          {!rows && (error ? <p className="p-4 text-[13.5px] text-ink/65">Could not load events: {error}. The feed tries again every 3 seconds.</p> : <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>)}
          {rows?.length === 0 && (
            <div className="p-4">
              <EmptyState icon={ScrollText} title={`No ${type ? `${type}.*` : ''} events in the buffer`}>Events appear as the API ingests data, ranks the queue or a failure switch is used.</EmptyState>
            </div>
          )}
          {rows?.map((e, i) => {
            const rest = Object.entries(e).filter(([k]) => !['ts', 'level', 'event'].includes(k))
            const t = LEVEL_TONE[e.level] ?? 'ink'
            return (
              <div key={`${evKey(e)}|${i}`} className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-b border-ink/8 px-3.5 py-2.5 last:border-0 sm:flex-nowrap" style={{ background: e.level === 'info' ? undefined : `color-mix(in srgb, var(--color-${t}) 7%, transparent)` }}>
                <span className="w-[4.5rem] shrink-0 pt-0.5 font-mono text-[12.5px] text-ink/60">{e.ts.slice(11, 19)}</span>
                <span className="w-[4.75rem] shrink-0">
                  <Badge tone={t}>{e.level}</Badge>
                </span>
                <span className="min-w-0 pt-0.5 font-mono text-[13px] font-semibold break-words sm:w-40 sm:shrink-0">{e.event}</span>
                <span className="flex min-w-0 basis-full flex-wrap gap-1 sm:basis-auto sm:flex-1">
                  {rest.map(([k, v]) => {
                    const full = typeof v === 'object' ? JSON.stringify(v) : String(v)
                    return (
                      <span key={k} title={full} className="max-w-full truncate rounded-md bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[12px] text-ink">
                        <span className="text-ink/60">{k}</span> {full.length > 64 ? `${full.slice(0, 64)}…` : full}
                      </span>
                    )
                  })}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </Panel>
  )
}

/* ---------- request metrics ---------- */

function PerMinute({ values }: { values: number[] }) {
  const top = Math.max(4, ...values)
  const ticks = [top, Math.round(top / 2), 0]
  return (
    <div role="img" aria-label={`Requests per minute, oldest to newest: ${values.join(', ')}`}>
      <div className="flex gap-2">
        <div className="flex h-40 flex-col justify-between pt-5 text-right font-mono text-[11.5px] text-ink/60" aria-hidden="true">
          {ticks.map((t, i) => (
            <span key={i} className="leading-none">
              {t}
            </span>
          ))}
        </div>
        <div className="relative mt-5 h-[8.75rem] flex-1">
          {[0, 50, 100].map((p) => (
            <span key={p} className="absolute inset-x-0 border-t border-ink/10" style={{ top: `${p}%` }} aria-hidden="true" />
          ))}
          <div className="absolute inset-0 flex items-end gap-2 px-1">
            {values.map((n, i) => (
              <div key={i} className="relative h-full flex-1">
                <motion.span initial={{ scaleY: 0 }} animate={{ scaleY: Math.max(n / top, 0.025) }} transition={{ duration: 0.45, ease: EASE }} className="absolute inset-x-0 bottom-0 h-full origin-bottom rounded-t-md bg-accent" style={{ opacity: i === values.length - 1 ? 1 : 0.72 }} />
                <span className="absolute inset-x-0 text-center font-mono text-[12px] font-semibold" style={{ bottom: `calc(${(n / top) * 100}% + 3px)` }}>
                  {n}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-1.5 flex gap-2 pl-[calc(1.5rem+0.5rem)] font-mono text-[11.5px] text-ink/60" aria-hidden="true">
        <div className="flex flex-1 gap-2 px-1">
          {values.map((_, i) => (
            <span key={i} className="flex-1 text-center">
              {i === values.length - 1 ? 'now' : `${values.length - 1 - i} min`}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

function RequestMetrics({ m, error }: { m: Metrics | null; error: string | null }) {
  const [all, setAll] = useState(false)
  if (!m)
    return (
      <Panel id="metrics" icon={Timer} tone="flow" title="Request metrics" sub="Requests and latency of the API over the last few minutes.">
        {error ? <ErrorNote title="Could not load metrics" detail={error}>This panel tries again every 4 seconds.</ErrorNote> : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[98px]" />)}</div>}
      </Panel>
    )
  const routes = all ? m.routes : m.routes.slice(0, 8)
  return (
    <Panel id="metrics" icon={Timer} tone="flow" title="Request metrics" sub={`Last ${m.window_s / 60} minutes. Polling from this page is not counted. Prometheus format at /metrics.`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile icon={Timer} tone="flow" value={fmtNum(m.requests.total, 0)} label="Requests" sub={`${m.requests.client_errors_4xx} client errors (4xx)`} />
        <StatTile icon={Timer} tone="flow" value={ms(m.latency_ms.p50)} label="Median latency (p50)" />
        <StatTile icon={Timer} tone="flow" value={ms(m.latency_ms.p95)} label="p95 latency" sub={`p99 ${ms(m.latency_ms.p99)}`} />
        <StatTile icon={TriangleAlert} tone={m.requests.errors_5xx > 0 ? 'crit' : 'ok'} value={`${(m.requests.error_rate * 100).toFixed(2)} %`} label="Server error rate" sub={`${m.requests.errors_5xx} of ${m.requests.total} requests`} />
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_1.6fr]">
        <div className="min-w-0">
          <h3 className="label mb-1">Requests per minute, minutes ago</h3>
          <PerMinute values={m.requests.per_minute} />
          <h3 className="label mt-6 mb-2">Since the API started</h3>
          <dl className="grid grid-cols-3 gap-2 text-[13px] text-ink/65">
            {[
              ['Ingest batches', fmtNum(m.ingest.batches, 0)],
              ['Rows accepted', fmtNum(m.ingest.accepted, 0)],
              ['Rows rejected', fmtNum(m.ingest.rejected, 0)],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border border-ink/10 px-3 py-2">
                <dt>{k}</dt>
                <dd className="font-display text-[19px] font-semibold text-ink tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
          {m.fusion.recomputes > 0 && (
            <p className="mt-2 text-[13px] text-ink/65">
              Queue recomputed {m.fusion.recomputes} {m.fusion.recomputes === 1 ? 'time' : 'times'}, last {ms(m.fusion.last_ms)}, {m.fusion.ranker} ranker.
            </p>
          )}
        </div>
        <div className="min-w-0">
          <h3 className="label mb-2">Routes</h3>
          {m.routes.length === 0 ? (
            <p className="rounded-2xl border border-ink/10 px-4 py-6 text-[13.5px] text-ink/65">No traffic in this window. Open another page and the routes it calls appear here.</p>
          ) : (
            <div className="scroll-thin overflow-x-auto rounded-2xl border border-ink/10" role="region" aria-label="Requests by route" tabIndex={0}>
              <table className="w-full min-w-[460px] text-left text-[13px]">
                <thead>
                  <tr className="label bg-ink/[0.03]">
                    <th className="px-3.5 py-2.5 font-medium">Route</th>
                    <th className="px-3 py-2.5 text-right font-medium">Requests</th>
                    <th className="px-3 py-2.5 text-right font-medium">p50</th>
                    <th className="px-3 py-2.5 text-right font-medium">p95</th>
                    <th className="px-3.5 py-2.5 text-right font-medium">5xx</th>
                  </tr>
                </thead>
                <tbody>
                  {routes.map((r) => (
                    <tr key={r.route} className="border-t border-ink/8">
                      <td className="px-3.5 py-2 font-mono text-[12.5px] whitespace-nowrap">{r.route}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.count}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{ms(r.p50)}</td>
                      <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{ms(r.p95)}</td>
                      <td className="px-3.5 py-2 text-right font-semibold tabular-nums" style={r.errors ? { color: crit } : undefined}>
                        {r.errors}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {m.routes.length > 8 && (
            <Button size="sm" variant="ghost" className="mt-2" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? 'Show the top 8 routes' : `Show all ${m.routes.length} routes`}
            </Button>
          )}
        </div>
      </div>
    </Panel>
  )
}

/* ---------- load test ---------- */

function LoadTestCard() {
  const { data: l, error } = useApi<LoadTest>('/api/loadtest/latest')
  return (
    <Panel id="loadtest" icon={Activity} tone="ops" title="Load test" sub="The latest k6 run against the API, with the thresholds it was held to.">
      {!l ? (
        error ? (
          <ErrorNote title="Could not load the load test result" detail={error} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[98px]" />)}</div>
        )
      ) : !l.available ? (
        <EmptyState icon={Activity} tone="ops" title="No load test result yet" action={<span className="font-mono text-[13px]">loadtest/run.sh</span>}>
          Run the script on the final build and the result appears here.{l.error ? ` (${l.error})` : ''}
        </EmptyState>
      ) : (
        <>
          <p className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] text-ink/65">
            <Badge tone={l.passed ? 'ok' : 'crit'} dot>
              {l.passed ? 'Thresholds met' : 'Threshold missed'}
            </Badge>
            {l.smoke && <Badge tone="warn">Smoke run, not a result</Badge>}
            <span>Finished {ago(l.finished_at)}</span>
          </p>
          <p className="mb-4 text-[13px] leading-relaxed break-words text-ink/60">Method: {l.method}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatTile icon={Activity} tone="ops" value={String(l.vus_max)} label="Peak users" sub={`${l.duration_s} s`} />
            <StatTile icon={Activity} tone="ops" value={fmtNum(l.requests, 0)} label="Requests" sub={`${fmtNum(l.rps, 1)} per second`} />
            <StatTile icon={Timer} tone="flow" value={`${fmtNum(l.latency_ms.p50)} / ${fmtNum(l.latency_ms.p90)}`} label="p50 / p90 (ms)" />
            <StatTile icon={Timer} tone="flow" value={`${fmtNum(l.latency_ms.p95)} / ${fmtNum(l.latency_ms.p99)}`} label="p95 / p99 (ms)" />
            <StatTile icon={TriangleAlert} tone={l.error_rate > 0 ? 'crit' : 'ok'} value={`${(l.error_rate * 100).toFixed(2)} %`} label="Error rate" />
          </div>
          <div className="scroll-thin mt-4 overflow-x-auto rounded-2xl border border-ink/10" role="region" aria-label="Latency per endpoint" tabIndex={0}>
            <table className="w-full min-w-[360px] text-left text-[13px]">
              <thead>
                <tr className="label bg-ink/[0.03]">
                  <th className="px-3.5 py-2.5 font-medium">Endpoint</th>
                  <th className="px-3 py-2.5 text-right font-medium">p50</th>
                  <th className="px-3 py-2.5 text-right font-medium">p95</th>
                  <th className="px-3.5 py-2.5 text-right font-medium">p99</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(l.per_endpoint).map(([k, v]) => (
                  <tr key={k} className="border-t border-ink/8">
                    <td className="px-3.5 py-2 font-mono text-[12.5px]">{k}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{fmtNum(v.p50)} ms</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{fmtNum(v.p95)} ms</td>
                    <td className="px-3.5 py-2 text-right whitespace-nowrap tabular-nums">{fmtNum(v.p99)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="group mt-4">
            <summary className="flex h-10 w-fit cursor-pointer items-center gap-2 rounded-xl px-1 text-[13.5px] font-semibold text-ink/70 hover:text-ink">
              <ChevronRight className="size-4 transition-transform duration-200 group-open:rotate-90" />
              Thresholds ({l.thresholds.filter((x) => x.passed).length} of {l.thresholds.length} passed)
            </summary>
            <ul className="mt-2 grid gap-2 md:grid-cols-2">
              {l.thresholds.map((t) => (
                <li key={t.metric + t.rule} className="flex items-center justify-between gap-3 rounded-xl border border-ink/10 px-3.5 py-2">
                  <span className="min-w-0 font-mono text-[12.5px] break-words">
                    {t.metric} {t.rule}
                  </span>
                  <Badge tone={t.passed ? 'ok' : 'crit'}>{t.passed ? 'Passed' : 'Missed'}</Badge>
                </li>
              ))}
            </ul>
            <p className="mt-3 font-mono text-[12.5px] break-words text-ink/60">Run against {l.base_url}</p>
          </details>
        </>
      )}
    </Panel>
  )
}

/* ---------- page ---------- */

export default function HealthPage(_props: { health?: unknown }) {
  const { data: h, error, refresh: refreshH } = usePoll<HealthFull>('/api/health', 4000)
  const { data: q, error: qErr, refresh: refreshQ } = usePoll<QueueMeta>('/api/queue', 15_000)
  const { data: chaos, refresh: refreshC } = usePoll<Chaos>('/api/admin/chaos', 4000)
  const { data: m, error: mErr } = useApi<Metrics>('/api/metrics/summary', 0, 4000)
  const refresh = useCallback(() => Promise.all([refreshH(), refreshQ(), refreshC()]), [refreshH, refreshQ, refreshC])

  const offline = (h?.roles ?? []).filter((r) => chaos?.roles_disabled.includes(r.role)).map((r) => r.title)
  const notes = [offline.length ? `${offline.join(', ')} ${offline.length === 1 ? 'is' : 'are'} switched off` : '', chaos?.db_down ? 'The database outage switch is on' : '', ...(q?.degraded.active ? q.degraded.notes.slice(0, 1) : [])].filter(Boolean)

  return (
    <div>
      <PageHeader
        label="Health & resilience"
        title="Health &"
        accent="resilience"
        meta={
          h && (
            <>
              <Badge tone={STATUS_TONE[h.status]} dot>
                {h.status === 'ok' ? 'All services ok' : 'Degraded'}
              </Badge>
              <Badge>Up {fmtUptime(h.uptime_s)}</Badge>
              <Badge>
                v{h.version}, phase {h.phase}
              </Badge>
            </>
          )
        }
      >
        Live state of the API, database and the four intelligence roles, with switches to break them on purpose, the event log, request metrics and the last load test. A person decides every action: nothing here dispatches a crew or touches a valve.
      </PageHeader>

      {!h ? (
        error ? (
          <ErrorNote title="Could not reach the API" detail={error}>
            This page tries again every few seconds. Check that the API is running.
          </ErrorNote>
        ) : (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[98px]" />)}</div>
            <Skeleton className="h-56" />
            <Skeleton className="h-96" />
          </div>
        )
      ) : (
        <div className="space-y-6">
          <nav aria-label="Sections on this page" className="scroll-thin -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {SECTIONS.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="flex h-10 shrink-0 items-center rounded-full border border-ink/12 bg-surface px-4 text-[13.5px] font-semibold text-ink/70 transition-colors duration-200 hover:border-accent/45 hover:text-ink">
                {label}
              </a>
            ))}
          </nav>
          {notes.length > 0 && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} role="status" className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-warn/35 bg-warn/[0.07] p-4 md:px-5" style={tone('warn')}>
              <div className="flex min-w-0 items-start gap-3">
                <span className="chip-icon size-10 shrink-0">
                  <TriangleAlert className="size-[18px]" />
                </span>
                <div className="min-w-0">
                  <p className="text-[15px] font-semibold">The platform is running in a reduced state</p>
                  <ul className="mt-1 space-y-0.5 text-[13.5px] leading-relaxed text-ink/70">
                    {notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <Link to="/app/command" className="flex h-11 items-center gap-2 rounded-xl border border-ink/12 bg-surface px-4 text-[14px] font-semibold transition-colors duration-200 hover:border-accent/45">
                Open the Command center
                <ArrowRight className="size-4" />
              </Link>
            </motion.div>
          )}
          <Services h={h} q={q} qErr={q ? null : qErr} />
          <Roles h={h} m={m} />
          <Switches h={h} chaos={chaos} refresh={refresh} />
          <EventFeed />
          <RequestMetrics m={m} error={mErr} />
          <LoadTestCard />
        </div>
      )}
    </div>
  )
}
