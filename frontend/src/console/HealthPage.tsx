import { Activity, AlertTriangle, DatabaseZap, FileWarning, Gauge, Power, RadioTower, ScrollText, Server, Timer, Wrench, type LucideIcon } from 'lucide-react'
import { useCallback, useState, type ReactNode } from 'react'
import { tone } from '../shared'
import { ago, fmtNum, useApi, type DbState } from './api'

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

const STATUS_TONE: Record<string, string> = { ok: 'ok', connected: 'ok', degraded: 'warn', down: 'crit', unreachable: 'crit', schema_missing: 'warn', disabled: 'warn', unknown: 'ink' }
const LEVEL_TONE: Record<string, string> = { info: 'accent', warning: 'warn', error: 'crit' }
const EVENT_TYPES = ['', 'ingest', 'role', 'fusion', 'db', 'state', 'scenario', 'case', 'chaos']
const DB_TEXT: Record<string, string> = {
  connected: 'Supabase connected',
  schema_missing: 'Supabase reachable, schema missing',
  unreachable: 'Supabase unreachable: running from memory',
  disabled: 'No Supabase configured: memory only',
  unknown: 'Checking',
}

const dot = (t: string) => <span className="size-2.5 shrink-0 rounded-full" style={{ background: `var(--color-${t})` }} />
const fmtUptime = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)

async function call<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
  if (!r.ok) throw new Error(`${r.status}: ${(await r.text()).slice(0, 200)}`)
  return r.json()
}

/* ---------- layout pieces ---------- */

function Card({ icon: Icon, toneName, title, sub, right, children, className = '' }: { icon: LucideIcon; toneName: string; title: string; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card min-w-0 rounded-3xl p-5 md:p-7 ${className}`}>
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
      {children}
    </section>
  )
}

function Tile({ icon: Icon, toneName, label, value, children, state }: { icon: LucideIcon; toneName: string; label: string; value: ReactNode; children?: ReactNode; state?: string }) {
  return (
    <div className="card card-lift min-w-0 rounded-2xl p-5" style={tone(toneName)}>
      <div className="flex items-center justify-between">
        <span className="chip-icon size-9">
          <Icon className="size-4" />
        </span>
        {state && (
          <span className="flex items-center gap-1.5 font-mono text-[11px] tracking-wide uppercase" style={{ color: `var(--color-${STATUS_TONE[state] ?? 'ink'})` }}>
            {dot(STATUS_TONE[state] ?? 'ink')}
            {state.replace('_', ' ')}
          </span>
        )}
      </div>
      <p className="label mt-4">{label}</p>
      <p className="mt-1 text-[21px] leading-tight font-semibold tracking-[-0.02em]">{value}</p>
      <div className="mt-2 space-y-1 text-[13px] text-ink/60">{children}</div>
    </div>
  )
}

function Result({ r }: { r: { tone: string; text: string } | null }) {
  if (!r) return <p className="mt-3 rounded-xl border border-dashed border-ink/15 px-3 py-2 font-mono text-[12px] text-ink/45">Result: nothing triggered yet.</p>
  return (
    <p className="mt-3 flex items-start gap-2 rounded-xl px-3 py-2 font-mono text-[12px]" style={{ background: `color-mix(in srgb, var(--color-${r.tone}) 11%, transparent)`, color: `var(--color-${r.tone})` }}>
      {dot(r.tone)}
      <span className="min-w-0 break-words">Result: {r.text}</span>
    </p>
  )
}

function Toggle({ on, busy, onClick, onLabel, offLabel, danger }: { on: boolean; busy?: boolean; onClick: () => void; onLabel: string; offLabel: string; danger?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      aria-pressed={on}
      className={`flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold whitespace-nowrap transition duration-200 disabled:cursor-not-allowed disabled:opacity-55 ${
        on ? 'text-white' : danger ? 'border border-crit/40 bg-surface text-crit hover:bg-crit/10' : 'border border-ink/12 bg-surface text-ink/85 hover:border-ink/25'
      }`}
      style={on ? { background: 'var(--color-crit)' } : undefined}
    >
      <Power className="size-4" />
      {busy ? 'Working…' : on ? onLabel : offLabel}
    </button>
  )
}

/* ---------- service tiles ---------- */

function Tiles({ h, q, qErr }: { h: HealthFull; q: QueueMeta | null; qErr: string | null }) {
  const gis = h.global_ingest_status
  const gisText = gis == null ? null : typeof gis === 'string' ? gis : String((gis as Record<string, unknown>).message ?? (gis as Record<string, unknown>).status ?? JSON.stringify(gis))
  const dbState = h.db.status === 'connected' && h.db.pending_sync ? 'degraded' : h.db.status
  return (
    <div className="mt-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <Tile icon={Server} toneName="flow" label="API" value={`v${h.version}`} state={h.status}>
        <p>Up for {fmtUptime(h.uptime_s)}</p>
        <p>State version {h.ingest.state_version}, loaded from {h.ingest.loaded_from}</p>
      </Tile>
      <Tile icon={DatabaseZap} toneName="pressure" label="Database" value={DB_TEXT[h.db.status] ?? h.db.status} state={dbState}>
        <p>{h.db.status === 'disabled' ? 'No database is configured: everything lives in memory for this run.' : h.db.pending_sync ? 'Some rows exist only in memory and will sync when the database is back.' : h.db.status === 'connected' ? 'Everything is stored in the database.' : h.db.detail}</p>
        {h.db.checked_at && <p>Last checked {ago(h.db.checked_at)}</p>}
      </Tile>
      <Tile icon={RadioTower} toneName="ops" label="Ingest" value={`${fmtNum(h.ingest.accepted, 0)} rows`} state={gisText ? (/degrad|stale|offline/i.test(gisText) ? 'degraded' : 'ok') : 'ok'}>
        <p>{fmtNum(h.ingest.rejected_rows, 0)} rejected rows kept with reasons</p>
        <p>{gisText ? `Feeds: ${gisText}` : 'Feeds: no stale or offline feed reported'}</p>
      </Tile>
      <Tile icon={Gauge} toneName="voice" label="Ranker" value={q ? (q.ranker === 'fusion' ? 'Fusion ranker' : 'Fallback ranker') : 'Not available'} state={q ? (q.ranker === 'fusion' && !q.degraded.active ? 'ok' : 'degraded') : undefined}>
        {q ? (
          <>
            <p>
              Policy <span className="font-mono">{q.policy_version}</span>{q.computed_ms != null && `, computed in ${fmtNum(q.computed_ms, 0)} ms`}
            </p>
            <p>{q.degraded.active ? q.degraded.notes[0] ?? 'Degraded mode is active.' : 'All roles feed the ranking.'}</p>
          </>
        ) : (
          <p>{qErr ? `The queue is not reachable: ${qErr.slice(0, 80)}` : 'Reading the queue…'}</p>
        )}
      </Tile>
      <div className="card min-w-0 rounded-2xl p-5 sm:col-span-2 xl:col-span-4" style={tone('flow')}>
        <p className="label">Intelligence roles</p>
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          {h.roles.map((r) => (
            <div key={r.role} className="rounded-xl border border-ink/10 p-3.5">
              <p className="flex items-center gap-2 text-[14px] font-semibold">
                {dot(STATUS_TONE[r.status])}
                {r.title}
              </p>
              <p className="mt-1 font-mono text-[12px] text-ink/55">
                {r.status.toUpperCase()} · v{r.version} · {r.latency_ms != null ? `${fmtNum(r.latency_ms, 0)} ms` : 'not run'}
              </p>
              {r.error && <p className="mt-1.5 text-[12.5px]" style={{ color: `var(--color-${STATUS_TONE[r.status]})` }}>{r.error}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/* ---------- chaos panel ---------- */

function ChaosPanel({ h, chaos, reload }: { h: HealthFull; chaos: Chaos | null; reload: () => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [res, setRes] = useState<Record<string, { tone: string; text: string } | null>>({})
  const set = (k: string, v: { tone: string; text: string }) => setRes((r) => ({ ...r, [k]: v }))
  const disabled = new Set(chaos?.roles_disabled ?? [])

  const run = async (key: string, fn: () => Promise<{ tone: string; text: string }>) => {
    setBusy(key)
    try {
      set(key, await fn())
    } catch (e) {
      set(key, { tone: 'crit', text: `The request failed: ${(e as Error).message}` })
    } finally {
      setBusy(null)
      reload()
    }
  }

  const toggleRole = (role: string, title: string) =>
    run(`role:${role}`, async () => {
      const off = !disabled.has(role)
      await call(`/api/admin/roles/${role}/${off ? 'disable' : 'enable'}`)
      const fresh = await fetch('/api/health').then((r) => r.json() as Promise<HealthFull>)
      const now = fresh.roles.find((x) => x.role === role)
      const others = fresh.roles.filter((x) => x.role !== role && x.status !== 'down').length
      // what the queue actually did, read back rather than assumed
      const q = await fetch('/api/queue').then((r) => (r.ok ? (r.json() as Promise<QueueMeta>) : null)).catch(() => null)
      const qText = q ? ` Queue: ${q.ranker} ranker${q.degraded.active ? `, degraded mode on${q.degraded.notes[0] ? ` (${q.degraded.notes[0]})` : ''}` : ', no degraded mode'}.` : ' Queue not reachable.'
      return off
        ? { tone: 'warn', text: `${title} is now ${now?.status ?? 'down'}; ${others} of ${fresh.roles.length - 1} other roles still run.${qText}` }
        : { tone: 'ok', text: `${title} is back: ${now?.status ?? 'running'}${now?.latency_ms != null ? `, ${fmtNum(now.latency_ms, 0)} ms` : ''}.${qText}` }
    })

  const toggleDb = () =>
    run('db', async () => {
      const down = !chaos?.db_down
      const r = await call<Chaos & { synced: boolean; note?: string; error?: string }>('/api/admin/chaos/db', { down })
      if (r.note) return { tone: 'warn', text: r.note }
      if (down) return { tone: 'warn', text: `Database is ${r.db.status}. The platform keeps answering from memory; new rows are accepted and marked not yet synced.` }
      return r.error ? { tone: 'crit', text: `Database restored but resync failed: ${r.error}` } : { tone: 'ok', text: `Database is ${r.db.status}${r.synced ? '; held rows were synced automatically' : r.db.pending_sync ? '; rows are still waiting to sync' : ''}.` }
    })

  const sendInvalid = () =>
    run('invalid', async () => {
      const r = await call<{ accepted: number; rejected: number; rejections: { row_number: number; reasons: { code: string }[] }[] }>('/api/ingest/samples/invalid')
      const codes = [...new Set(r.rejections.flatMap((x) => x.reasons.map((y) => y.code)))]
      return { tone: r.rejected > 0 ? 'warn' : 'ok', text: `${r.accepted} rows accepted, ${r.rejected} rejected${codes.length ? ` (${codes.join(', ')})` : ''}. See Data & ingest for each row and reason.` }
    })

  // called as a function, not <Row/>: a component defined during render would remount (and drop focus) on every poll
  const row = ({ icon: Icon, toneName, title, expected, children, resKey }: { icon: LucideIcon; toneName: string; title: string; expected: string; children: ReactNode; resKey: string }) => (
    <div key={resKey} className="rounded-2xl border border-ink/10 p-5" style={tone(toneName)}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex max-w-xl items-start gap-3">
          <span className="chip-icon size-9 shrink-0">
            <Icon className="size-4" />
          </span>
          <div>
            <h3 className="text-[16px] font-semibold">{title}</h3>
            <p className="mt-1 text-[13.5px] leading-relaxed text-ink/65">
              <span className="font-semibold text-ink/80">Expected: </span>
              {expected}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">{children}</div>
      </div>
      <Result r={res[resKey] ?? null} />
    </div>
  )

  return (
    <Card icon={Wrench} toneName="crit" title="Chaos panel" sub="Break things on purpose. The platform must degrade, say so, and keep a human in the loop. Nothing here controls a valve or dispatches a crew.">
      <div className="space-y-4">
        <div className="rounded-2xl border border-ink/10 p-5" style={tone('ops')}>
          <div className="flex items-start gap-3">
            <span className="chip-icon size-9 shrink-0">
              <Power className="size-4" />
            </span>
            <div>
              <h3 className="text-[16px] font-semibold">Take a role offline</h3>
              <p className="mt-1 text-[13.5px] leading-relaxed text-ink/65">
                <span className="font-semibold text-ink/80">Expected: </span>
                that role's tile turns red and says why. The remaining roles are fused, the gap is shown, confidence is capped and every affected row needs human review. If the
                temporal (model) role is down, the queue switches to the fallback ranker and every row needs manual review.
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            {h.roles.map((r) => (
              <Toggle key={r.role} on={disabled.has(r.role)} busy={busy === `role:${r.role}`} onClick={() => toggleRole(r.role, r.title)} onLabel={`${r.title}: offline (click to restore)`} offLabel={`Take ${r.title} offline`} danger />
            ))}
          </div>
          {h.roles.map((r) => res[`role:${r.role}`] && <Result key={r.role} r={res[`role:${r.role}`]} />)}
          {!Object.keys(res).some((k) => k.startsWith('role:')) && <Result r={null} />}
        </div>

        {row({
          icon: DatabaseZap,
          toneName: 'pressure',
          resKey: 'db',
          title: 'Simulate a database outage',
          expected:
            'the top bar shows the database as unreachable and the platform keeps working from memory. New uploads are accepted but marked not yet synced. When the outage ends, the held rows are written to the database automatically.',
          children: <Toggle on={!!chaos?.db_down} busy={busy === 'db'} onClick={toggleDb} onLabel="Outage on (click to restore)" offLabel="Start database outage" danger />,
        })}

        {row({
          icon: FileWarning,
          toneName: 'voice',
          resKey: 'invalid',
          title: "Send the organizers' invalid file",
          expected:
            'bad rows are rejected one by one with a reason (unknown DMA, out-of-range value, bad timestamp, wrong type, missing field), good rows are kept, and every rejection is logged. The API never crashes on a bad file.',
          children: (
            <button type="button" onClick={sendInvalid} disabled={busy === 'invalid'} className="bg-brand flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold transition hover:-translate-y-0.5 disabled:opacity-55">
              <AlertTriangle className="size-4" />
              {busy === 'invalid' ? 'Sending…' : 'Send invalid file'}
            </button>
          ),
        })}
      </div>
    </Card>
  )
}

/* ---------- event feed ---------- */

function EventFeed() {
  const [type, setType] = useState('')
  const { data, error } = useApi<{ events: Ev[]; buffer: number }>(`/api/events?limit=80${type ? `&type=${type}` : ''}`, 0, 3000)
  return (
    <Card
      icon={ScrollText}
      toneName="accent"
      title="Live event feed"
      sub="Structured log events, newest first, refreshed every 3 seconds. Personal data is masked before it is stored."
      right={
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter events by type" className="h-10 rounded-xl border border-ink/12 bg-surface px-3 text-[13.5px] font-medium">
          {EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {t ? `${t}.*` : 'All events'}
            </option>
          ))}
        </select>
      }
    >
      <div className="max-h-[420px] overflow-auto rounded-xl border border-ink/10 font-mono text-[12px]" role="log" aria-live="off">
        {!data && <p className="p-4 text-ink/50">{error ? `Could not load events: ${error}` : 'Loading…'}</p>}
        {data?.events.length === 0 && <p className="p-4 text-ink/50">No events of this type yet.</p>}
        {data?.events.map((e, i) => {
          const rest = Object.entries(e).filter(([k]) => !['ts', 'level', 'event'].includes(k))
          const t = LEVEL_TONE[e.level] ?? 'ink'
          return (
            <div key={`${e.ts}${i}`} className="flex flex-wrap gap-x-3 border-b border-ink/6 px-3 py-1.5 last:border-0 sm:flex-nowrap" style={{ background: e.level === 'info' ? undefined : `color-mix(in srgb, var(--color-${t}) 7%, transparent)` }}>
              <span className="shrink-0 text-ink/45">{e.ts.slice(11, 19)}</span>
              <span className="w-14 shrink-0 font-semibold uppercase" style={{ color: `var(--color-${t})` }}>
                {e.level}
              </span>
              <span className="w-32 shrink-0 font-semibold break-words">{e.event}</span>
              <span className="min-w-0 basis-full break-words text-ink/60 sm:basis-auto">{rest.map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join('  ').slice(0, 260)}</span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

/* ---------- request metrics ---------- */

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-ink/10 p-4">
      <p className="label">{label}</p>
      <p className="mt-1 text-[24px] font-semibold tracking-[-0.02em]">{value}</p>
      {sub && <p className="text-[12.5px] text-ink/55">{sub}</p>}
    </div>
  )
}

function RequestMetrics() {
  const { data: m, error } = useApi<Metrics>('/api/metrics/summary', 0, 4000)
  if (!m)
    return (
      <Card icon={Timer} toneName="flow" title="Request metrics">
        <p className="text-ink/55">{error ? `Could not load metrics: ${error}` : 'Loading…'}</p>
      </Card>
    )
  const max = Math.max(1, ...m.requests.per_minute)
  const ms = (v: number | null) => (v == null ? 'n/a' : `${fmtNum(v, v < 10 ? 1 : 0)} ms`)
  return (
    <Card icon={Timer} toneName="flow" title="Request metrics" sub={`Last ${m.window_s / 60} minutes. The metrics page's own polling is not counted. Prometheus format at /metrics.`}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Requests" value={fmtNum(m.requests.total, 0)} sub={`${m.requests.client_errors_4xx} client errors (4xx)`} />
        <Stat label="Median latency (p50)" value={ms(m.latency_ms.p50)} />
        <Stat label="p95 latency" value={ms(m.latency_ms.p95)} sub={`p99 ${ms(m.latency_ms.p99)}`} />
        <Stat label="Server error rate" value={`${(m.requests.error_rate * 100).toFixed(2)} %`} sub={`${m.requests.errors_5xx} of ${m.requests.total} requests`} />
      </div>
      <div className="mt-5 grid gap-6 lg:grid-cols-[1fr_1.6fr]">
        <div>
          <p className="label mb-2">Requests per minute (oldest to newest)</p>
          <div className="flex h-24 items-end gap-2" role="img" aria-label={`Requests per minute: ${m.requests.per_minute.join(', ')}`}>
            {m.requests.per_minute.map((n, i) => (
              <div key={i} className="flex flex-1 flex-col items-center justify-end gap-1">
                <span className="font-mono text-[11px] text-ink/55">{n}</span>
                <span className="w-full rounded-t-md" style={{ height: `${Math.max(3, (n / max) * 70)}px`, background: 'var(--color-flow)' }} />
              </div>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px] whitespace-nowrap">
            <thead>
              <tr className="label">
                <th className="pb-2 font-medium">Route</th>
                <th className="pb-2 text-right font-medium">Requests</th>
                <th className="pb-2 text-right font-medium">p50</th>
                <th className="pb-2 text-right font-medium">p95</th>
                <th className="pb-2 text-right font-medium">5xx</th>
              </tr>
            </thead>
            <tbody>
              {m.routes.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-3 text-ink/50">
                    No traffic in this window yet.
                  </td>
                </tr>
              )}
              {m.routes.map((r) => (
                <tr key={r.route} className="border-t border-ink/8">
                  <td className="py-1.5 font-mono text-[12px]">{r.route}</td>
                  <td className="py-1.5 text-right">{r.count}</td>
                  <td className="py-1.5 text-right">{ms(r.p50)}</td>
                  <td className="py-1.5 text-right">{ms(r.p95)}</td>
                  <td className="py-1.5 text-right" style={r.errors ? { color: 'var(--color-crit)' } : undefined}>
                    {r.errors}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="mt-4 text-[13px] text-ink/55">
        Since the API started: {fmtNum(m.ingest.batches, 0)} ingest batches, {fmtNum(m.ingest.accepted, 0)} rows accepted, {fmtNum(m.ingest.rejected, 0)} rejected
        {m.fusion.recomputes > 0 && `; queue recomputed ${m.fusion.recomputes} times (last ${ms(m.fusion.last_ms)}, ${m.fusion.ranker} ranker)`}.
      </p>
    </Card>
  )
}

/* ---------- load test ---------- */

function LoadTestCard() {
  const { data: l } = useApi<LoadTest>('/api/loadtest/latest')
  return (
    <Card icon={Activity} toneName="ops" title="Load test" sub="k6 against GET /api/queue, /api/health and /api/intelligence, ramping to 50 concurrent users. Targets: p95 under 300 ms, errors under 1 %.">
      {!l ? (
        <p className="text-ink/55">Loading…</p>
      ) : !l.available ? (
        <p className="rounded-xl border border-dashed border-ink/15 px-4 py-3 text-[14px] text-ink/60">Not run yet. Run <span className="font-mono text-[12.5px]">loadtest/run.sh</span> on the final build; the result appears here.{l.error ? ` (${l.error})` : ''}</p>
      ) : (
        <>
          <p className="mb-4 flex flex-wrap items-center gap-2 text-[13.5px] text-ink/65">
            <span className="rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold text-white" style={{ background: `var(--color-${l.passed ? 'ok' : 'crit'})` }}>
              {l.passed ? 'THRESHOLDS MET' : 'THRESHOLD MISSED'}
            </span>
            {l.smoke && <span className="font-semibold text-warn">Smoke run, not a result.</span>}
            Finished {ago(l.finished_at)} · {l.method}
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Stat label="Peak users" value={String(l.vus_max)} sub={`${l.duration_s} s`} />
            <Stat label="Requests" value={fmtNum(l.requests, 0)} sub={`${fmtNum(l.rps, 1)} per second`} />
            <Stat label="p50 / p90" value={`${fmtNum(l.latency_ms.p50)} / ${fmtNum(l.latency_ms.p90)} ms`} />
            <Stat label="p95 / p99" value={`${fmtNum(l.latency_ms.p95)} / ${fmtNum(l.latency_ms.p99)} ms`} />
            <Stat label="Error rate" value={`${(l.error_rate * 100).toFixed(2)} %`} />
          </div>
          <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 font-mono text-[12px] text-ink/60">
            {Object.entries(l.per_endpoint).map(([k, v]) => (
              <span key={k}>
                {k}: p95 {fmtNum(v.p95)} ms
              </span>
            ))}
          </div>
        </>
      )}
    </Card>
  )
}

/* ---------- page ---------- */

export default function HealthPage(_props: { health?: unknown }) {
  const [tick, setTick] = useState(0)
  const reload = useCallback(() => setTick((t) => t + 1), [])
  const { data: h, error } = useApi<HealthFull>('/api/health', tick, 4000)
  const { data: q, error: qErr } = useApi<QueueMeta>('/api/queue', tick, 15_000) // tick: re-read right after a chaos action
  const { data: chaos } = useApi<Chaos>('/api/admin/chaos', tick, 4000)

  return (
    <div className="pt-8">
      <div className="max-w-3xl">
        <p className="label flex items-center gap-3">
          Health &amp; resilience
        </p>
        <h1 className="mt-4 text-[clamp(1.9rem,3.4vw,2.8rem)] leading-[1.05] font-bold tracking-[-0.035em]">When something breaks, the platform says so and keeps going.</h1>
        <p className="mt-3 text-[15.5px] leading-relaxed text-ink/65">
          Live service health, a chaos panel to prove it, the event log behind it, request latency and errors, and the load test. A person decides every action: nothing here dispatches
          a crew or touches a valve.
        </p>
      </div>
      {chaos?.db_down && chaos.db_configured && (
        <p role="alert" className="mt-6 flex items-center gap-2.5 rounded-2xl border border-crit/40 bg-crit/10 px-4 py-3 text-[14px] font-medium text-crit">
          <DatabaseZap className="size-4 shrink-0" />
          Database outage simulation is ON. The platform is serving from memory; turn it off in the chaos panel to resync.
        </p>
      )}
      {!h ? (
        <p className="py-24 text-center text-ink/55">{error ? `Could not reach the API: ${error}` : 'Reading service health…'}</p>
      ) : (
        <>
          <Tiles h={h} q={q} qErr={q ? null : qErr} />
          <div className="mt-6 space-y-6">
            <ChaosPanel h={h} chaos={chaos} reload={reload} />
            <EventFeed />
            <RequestMetrics />
            <LoadTestCard />
          </div>
        </>
      )}
    </div>
  )
}
