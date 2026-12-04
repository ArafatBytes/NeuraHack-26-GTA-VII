import { Activity, ArrowDown, ArrowUp, CircleSlash, Clock, FlaskConical, Gauge, Languages, Layers, MapPin, MessagesSquare, Minus, Scale, Table2, TriangleAlert, type LucideIcon } from 'lucide-react'
import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import { EASE, navigate, tone, useQueryParam, type Health } from '../shared'
import { fmtNum, fmtStamp, PROV_COLOR, provOf, useApi } from './api'
import { AnimatedNumber, Badge, Button, EmptyState, ErrorNote, Panel, PageHeader, Segmented, Skeleton } from './ui'

/* ---------- types: the role contract (backend/app/roles/base.py) ---------- */

type Evidence = { label: string; value: unknown; unit: string | null; baseline: unknown; source: string | null; kind: 'support' | 'against' | 'context' }
type Envelope = {
  dma_id: string
  score: number
  confidence: number
  status: 'ok' | 'degraded' | 'down'
  finding: string
  summary: string
  evidence: Evidence[]
  caveats: string[]
  details: Record<string, any> // role-specific
}
type RoleResult = {
  role: string
  title: string
  version: string
  techniques: string[]
  status: 'ok' | 'degraded' | 'down'
  error: string | null
  latency_ms: number
  dmas: Record<string, Envelope>
  extra: Record<string, any>
}
type Intelligence = { clock: { now: string | null; local: string | null }; state_version: number; computed_ms: number; roles: Record<string, RoleResult> }
type Validation = {
  organizer_tags: { rows: { dma_id: string; ts: string; tag: string; source: string; expected: string; predicted: string | null; correct: boolean | null; conformal_set?: string[] | null; in_set?: boolean | null }[]; scored: number; correct: number; in_set?: number; note: string }
  model: Record<string, any> | null
  dedup: { explicit_links: number; recovered_by_inference: number; precision?: number; recall?: number; missed?: string[][]; note?: string } | null
  language: { reports: number; mismatches: { report_id: string; text: string; language_supplied: string; language_detected: string }[] }
  geo: { needs_review: unknown[]; by_method: Record<string, number> }
}

const ROLE_STYLE: Record<string, { icon: LucideIcon; tone: string; blurb: string }> = {
  temporal: { icon: Activity, tone: 'flow', blurb: 'Night flow and apparent loss against each DMA’s own baseline' },
  hydraulic: { icon: Gauge, tone: 'pressure', blurb: 'Pressure events, sensor health and work-order stress' },
  reports: { icon: MessagesSquare, tone: 'voice', blurb: 'Bangla, English and Banglish reports, deduplicated and placed' },
  impact: { icon: Scale, tone: 'ops', blurb: 'People, critical sites, volume at stake and urgency' },
}
const styleOf = (role: string) => ROLE_STYLE[role] ?? { icon: Activity, tone: 'flow', blurb: '' }
const STATUS_TONE: Record<string, string> = { ok: 'ok', degraded: 'warn', down: 'crit' }
const pct = (x: number) => `${Math.round(x * 100)}%`
const human = (s: string) => s.replace(/_/g, ' ')
const hasBangla = (s: string) => /[ঀ-৿]/.test(s)
const fmtVal = (v: unknown, unit: string | null) => (v == null ? 'not available' : typeof v === 'number' ? `${fmtNum(v, 2)}${unit ? ` ${unit}` : ''}` : `${String(v)}${unit ? ` ${unit}` : ''}`)

/* A table that turns into stacked cards below 1024 px: each td carries data-label, shown as a small caption on phones. */
const TABLE = 'w-full text-left text-[14px] max-lg:block'
const THEAD = 'max-lg:hidden text-[12px] tracking-wide text-ink/60 uppercase'
const TBODY = 'max-lg:block'
const TR = 'border-t border-ink/[0.08] align-top max-lg:mb-3 max-lg:grid max-lg:grid-cols-2 max-lg:gap-x-4 max-lg:gap-y-2.5 max-lg:rounded-2xl max-lg:border max-lg:p-3.5'
const TD = 'px-2.5 py-3 max-lg:block max-lg:p-0 max-lg:before:mb-0.5 max-lg:before:block max-lg:before:font-sans max-lg:before:text-[12px] max-lg:before:text-ink/55 max-lg:before:content-[attr(data-label)]'
const TD_WIDE = `${TD} max-lg:col-span-2`
const TH = 'px-2.5 py-2 font-medium'

/* ---------- small pieces ---------- */

/** Bar that scales from the left; colour from the nearest --tone. */
function Bar({ value, dim, h = 'h-2' }: { value: number; dim?: boolean; h?: string }) {
  return (
    <span className={`block ${h} overflow-hidden rounded-full bg-ink/[0.08]`}>
      <motion.span className="block h-full origin-left rounded-full" style={{ background: 'var(--tone)', opacity: dim ? 0.5 : 1 }} initial={{ scaleX: 0 }} animate={{ scaleX: Math.max(0, Math.min(1, value)) }} transition={{ duration: 0.45, ease: EASE }} />
    </span>
  )
}

function Meter({ value, label, dim }: { value: number; label: string; dim?: boolean }) {
  return (
    <div>
      <div className="flex items-baseline justify-between text-[13px] text-ink/65">
        <span>{label}</span>
        <span className="font-mono font-semibold text-ink tabular-nums">
          <AnimatedNumber value={value * 100} format={(n) => `${Math.round(n)}%`} />
        </span>
      </div>
      <div className="mt-1.5">
        <Bar value={value} dim={dim} />
      </div>
    </div>
  )
}

function Bars({ items }: { items: [string, number][] }) {
  return (
    <div className="space-y-2">
      {items.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[minmax(0,9.5rem)_1fr_2.75rem] items-center gap-3 text-[13px]">
          <span className="leading-tight text-ink/70">{human(k)}</span>
          <Bar value={v} h="h-1.5" />
          <span className="text-right font-mono text-ink/80 tabular-nums">{fmtNum(v, 2)}</span>
        </div>
      ))}
    </div>
  )
}

const KIND = {
  support: { icon: ArrowUp, word: 'supports' },
  against: { icon: ArrowDown, word: 'argues against' },
  context: { icon: Minus, word: 'context' },
} as const
const KIND_RANK = { support: 0, against: 1, context: 2 } as const
const SHOWN = 4
const FOLD = 6 // up to this many lines are shown whole; hiding one or two is not worth a control

function EvidenceList({ items }: { items: Evidence[] }) {
  const [all, setAll] = useState(false)
  if (!items.length) return null
  const sorted = [...items].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind])
  const fold = items.length > FOLD
  const list = all || !fold ? sorted : sorted.slice(0, SHOWN)
  return (
    <div className="mt-5 border-t border-ink/[0.08] pt-4">
      <h4 className="label">Evidence</h4>
      <ul className="mt-3 space-y-3">
        {list.map((e, i) => {
          const K = KIND[e.kind]
          return (
            <li key={i} className="grid grid-cols-[1.375rem_1fr] gap-2.5 text-[14px]">
              <span className="mt-0.5 grid size-[1.375rem] place-items-center rounded-full" style={{ color: e.kind === 'support' ? 'var(--tone)' : 'color-mix(in srgb, var(--color-ink) 58%, transparent)', background: e.kind === 'support' ? 'color-mix(in srgb, var(--tone) 14%, transparent)' : 'color-mix(in srgb, var(--color-ink) 7%, transparent)' }}>
                <K.icon className="size-3.5" aria-hidden="true" />
                <span className="sr-only">{K.word}</span>
              </span>
              <span className="min-w-0">
                <span className="text-ink/75">{e.label}: </span>
                <span className="font-semibold text-ink">{fmtVal(e.value, e.unit)}</span>
                {e.baseline != null && <span className="text-[13px] text-ink/60"> (baseline {fmtVal(e.baseline, e.unit)})</span>}
                {e.source && <span className="mt-0.5 block font-mono text-[11.5px] break-words text-ink/55">{e.source}</span>}
              </span>
            </li>
          )
        })}
      </ul>
      {fold && (
        <Button variant="ghost" size="sm" className="mt-3 -ml-1" aria-expanded={all} onClick={() => setAll((x) => !x)}>
          {all ? 'Show strongest 4' : `Show all ${items.length}`}
        </Button>
      )}
    </div>
  )
}

/* ---------- role-specific visuals (all values from the role's details) ---------- */

function Sparkline({ history }: { history: { ts: string; night_flow_kl_h: number | null; night_flow_ratio: number | null; source: string; flags?: string[] }[] }) {
  const pts = history.filter((h) => h.night_flow_kl_h != null)
  if (pts.length < 2) return null
  const base = pts.map((h) => (h.night_flow_ratio ? (h.night_flow_kl_h as number) / h.night_flow_ratio : null)).filter((b): b is number => b != null)
  const baseline = base.length ? base[base.length - 1] : null
  const vals = pts.map((h) => h.night_flow_kl_h as number)
  const lo = Math.min(...vals, baseline ?? Infinity)
  const hi = Math.max(...vals, baseline ?? -Infinity)
  const W = 260
  const H = 64
  const X = (i: number) => 4 + (i * (W - 8)) / (pts.length - 1)
  const Y = (v: number) => H - 6 - ((v - lo) / (hi - lo || 1)) * (H - 14)
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Night flow over the last ${pts.length} rows: ${vals[0]} to ${vals[vals.length - 1]} kL/h; baseline ${baseline ? fmtNum(baseline, 2) : 'not available'}`}>
        {baseline != null && <line x1="0" x2={W} y1={Y(baseline)} y2={Y(baseline)} stroke="currentColor" strokeOpacity="0.3" strokeDasharray="3 3" />}
        {pts.slice(1).map((p, i) => (
          <line key={i} x1={X(i)} y1={Y(vals[i])} x2={X(i + 1)} y2={Y(vals[i + 1])} stroke={PROV_COLOR[provOf(p.source)]} strokeWidth="2" strokeLinecap="round" />
        ))}
        <circle cx={X(pts.length - 1)} cy={Y(vals[vals.length - 1])} r="3.5" fill={PROV_COLOR[provOf(pts[pts.length - 1].source)]} stroke="var(--color-surface)" strokeWidth="2" />
      </svg>
      <figcaption className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-[12px] text-ink/60">
        <span>{fmtStamp(pts[0].ts)}</span>
        <span className="font-mono">night flow kL/h{baseline != null ? `, baseline ${fmtNum(baseline, 2)}` : ''}</span>
        <span>{fmtStamp(pts[pts.length - 1].ts)}</span>
      </figcaption>
    </figure>
  )
}

function RoleVisual({ role, env }: { role: string; env: Envelope }) {
  const d = env.details ?? {}
  if (role === 'temporal')
    return (
      <div className="space-y-4">
        {Array.isArray(d.history) && <Sparkline history={d.history} />}
        {d.probs && <Bars items={Object.entries(d.probs as Record<string, number>).sort((a, b) => b[1] - a[1])} />}
        {Array.isArray(d.conformal_set) && (
          <p className="text-[13px] text-ink/70">
            90% conformal set: <span className="font-semibold text-ink">{d.conformal_set.map(human).join(', ')}</span>
            {d.member_spread != null && <>. Members’ loss spread <span className="font-mono">{fmtNum(Number(d.member_spread), 3)}</span></>}
          </p>
        )}
      </div>
    )
  if ((role === 'hydraulic' || role === 'impact') && d.components) return <Bars items={Object.entries(d.components as Record<string, number>)} />
  if (role === 'reports' && Array.isArray(d.clusters) && d.clusters.length)
    return (
      <ul className="space-y-2">
        {d.clusters.map((c: any) => (
          <li key={c.cluster_id} className="rounded-xl border border-ink/10 px-3 py-2 text-[13.5px]">
            <span className="font-semibold">{human(String(c.category))}</span>
            <span className="text-ink/65">
              {' '}
              {c.report_ids?.length ?? 0} reports, {Object.entries((c.channels ?? {}) as Record<string, number>).map(([ch, n]) => `${n} ${ch.replace('_', ' ')}`).join(', ')}, effective {fmtNum(Number(c.effective ?? 0), 2)}
            </span>
          </li>
        ))}
      </ul>
    )
  return null
}

function RoleDetail({ r, env }: { r: RoleResult; env: Envelope | undefined }) {
  const st = styleOf(r.role)
  return (
    <div className="min-w-0 rounded-2xl border border-ink/10 p-5" style={tone(st.tone)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="chip-icon size-10 shrink-0">
            <st.icon className="size-[18px]" />
          </span>
          <h3 className="text-[16px] leading-tight font-semibold tracking-[-0.01em]">{r.title}</h3>
        </div>
        <Badge tone={STATUS_TONE[env?.status ?? r.status] ?? 'ink'} dot>
          {env?.status ?? r.status}
        </Badge>
      </div>
      {!env ? (
        <p className="mt-5 flex items-start gap-2 rounded-xl bg-crit/[0.07] px-3 py-2.5 text-[14px] text-ink/80">
          <CircleSlash className="mt-0.5 size-4 shrink-0 text-crit" />
          No output: {r.error ?? 'this role did not report on this DMA'}
        </p>
      ) : (
        <>
          <p className="mt-4 inline-block rounded-lg px-2.5 py-1 text-[13px] font-semibold" style={{ color: 'color-mix(in srgb, var(--tone) 75%, var(--color-ink))', background: 'color-mix(in srgb, var(--tone) 12%, transparent)' }}>
            {human(env.finding)}
          </p>
          <p className="mt-2.5 text-[14.5px] leading-relaxed text-ink/80">{env.summary}</p>
          <div className="mt-4 grid grid-cols-2 gap-5">
            <Meter value={env.score} label="Score" />
            <Meter value={env.confidence} label="Confidence" dim />
          </div>
          <div className="mt-5">
            <RoleVisual role={r.role} env={env} />
          </div>
          <EvidenceList items={env.evidence} />
          {env.caveats.length > 0 && (
            <ul className="mt-4 space-y-1.5">
              {env.caveats.map((c, i) => (
                <li key={i} className="flex gap-2 rounded-xl bg-warn/[0.09] px-3 py-2 text-[13.5px] text-ink/80">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
                  {c}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}

/* ---------- page sections ---------- */

function RoleCards({ roles }: { roles: RoleResult[] }) {
  return (
    <Panel id="roles-panel" icon={Layers} tone="accent" title="The four roles" sub="Each role reads every DMA on its own evidence and returns a score, a confidence and its caveats.">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {roles.map((r) => {
          const st = styleOf(r.role)
          const envs = Object.values(r.dmas)
          const strong = envs.filter((e) => e.score >= 0.5).length
          return (
            <div key={r.role} className="flex min-w-0 flex-col rounded-2xl border border-ink/10 p-4" style={tone(st.tone)}>
              <div className="flex items-center justify-between gap-2">
                <span className="chip-icon size-10">
                  <st.icon className="size-[18px]" />
                </span>
                <Badge tone={STATUS_TONE[r.status] ?? 'ink'} dot>
                  {r.status}
                </Badge>
              </div>
              <h3 className="mt-3.5 text-[17px] leading-tight font-semibold tracking-[-0.02em]">{r.title}</h3>
              <p className="mt-1 font-mono text-[12px] text-ink/55">v{r.version}</p>
              <p className="mt-2 text-[14px] leading-snug text-ink/70">{st.blurb}</p>
              <p className="mt-3 text-[13.5px] text-ink/70">
                {r.status === 'down' ? (
                  <span className="text-crit">{r.error}</span>
                ) : (
                  <>
                    <span className="font-semibold text-ink">{envs.length}</span> DMAs read, <span className="font-semibold text-ink">{strong}</span> scoring 50% or more
                    <span className="mt-0.5 block font-mono text-[12px] text-ink/55">computed in {fmtNum(r.latency_ms, 0)} ms</span>
                  </>
                )}
              </p>
              <details className="group mt-auto pt-3">
                <summary className="cursor-pointer rounded-lg py-1.5 text-[13.5px] font-semibold text-accent select-none hover:underline">How it works</summary>
                <ul className="mt-2 space-y-1.5 border-l-2 pl-3 text-[13px] leading-snug text-ink/70" style={{ borderColor: 'color-mix(in srgb, var(--tone) 40%, transparent)' }}>
                  {r.techniques.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </details>
            </div>
          )
        })}
      </div>
    </Panel>
  )
}

function Matrix({ roles, dmaIds, selected, onSelect }: { roles: RoleResult[]; dmaIds: string[]; selected: string; onSelect: (id: string) => void }) {
  const [sort, setSort] = useQueryParam('sort')
  const by = sort === 'id' ? 'id' : 'score'
  const avg = (id: string) => roles.reduce((a, r) => a + (r.dmas[id]?.score ?? 0), 0) / Math.max(1, roles.length)
  const rows = by === 'id' ? dmaIds : [...dmaIds].sort((a, b) => avg(b) - avg(a))
  const cols = 'md:grid-cols-[8.5rem_repeat(4,minmax(0,1fr))]'
  return (
    <Panel
      icon={Table2}
      tone="accent"
      title="Every DMA, as each role reads it"
      sub="Bar and percentage are the score, confidence follows. Roles do not rank; the fusion layer combines them. Pick a row to see its evidence."
      right={
        <Segmented
          label="Sort DMAs by"
          value={by}
          onChange={(v) => setSort(v === 'score' ? null : v)}
          options={[
            { value: 'score', label: 'Highest average score' },
            { value: 'id', label: 'DMA id' },
          ]}
        />
      }
    >
      <div className={`hidden gap-3 px-4 pb-2 text-[12px] font-medium tracking-wide text-ink/60 uppercase md:grid ${cols}`} aria-hidden="true">
        <span>DMA</span>
        {roles.map((r) => (
          <span key={r.role} className="flex items-center gap-1.5" style={tone(styleOf(r.role).tone)}>
            <span className="size-2 rounded-full" style={{ background: 'var(--tone)' }} />
            {r.title}
          </span>
        ))}
      </div>
      <ul className="space-y-2">
        {rows.map((id) => {
          const on = id === selected
          return (
            <motion.li key={id} layout transition={{ duration: 0.35, ease: EASE }}>
              <button type="button" aria-pressed={on} aria-label={`Show evidence for ${id}`} onClick={() => onSelect(id)} className={`relative grid w-full grid-cols-2 gap-x-4 gap-y-3 rounded-2xl border p-4 text-left transition-colors duration-200 ${cols} md:items-start md:gap-3 ${on ? 'border-accent/45' : 'border-ink/10 hover:border-accent/35 hover:bg-ink/[0.03]'}`}>
                {on && <motion.span layoutId="intel-row" className="absolute inset-0 rounded-2xl bg-accent/[0.08]" transition={{ duration: 0.3, ease: EASE }} />}
                {on && <span className="bg-brand absolute inset-y-3 left-0 w-1 rounded-r-full" />}
                <span className="relative col-span-2 flex items-baseline justify-between gap-2 md:col-span-1 md:block">
                  <span className="block font-mono text-[14px] font-semibold">{id}</span>
                  <span className="block text-[12.5px] text-ink/60 md:mt-1">average {pct(avg(id))}</span>
                </span>
                {roles.map((r) => {
                  const e = r.dmas[id]
                  return (
                    <span key={r.role} className="relative min-w-0" style={tone(styleOf(r.role).tone)}>
                      <span className="mb-1.5 flex items-center gap-1.5 text-[12px] text-ink/60 md:hidden">
                        <span className="size-2 rounded-full" style={{ background: 'var(--tone)' }} />
                        {r.title}
                      </span>
                      {!e ? (
                        <span className="text-[13px] text-crit">no output</span>
                      ) : (
                        <>
                          <span className="flex items-center gap-2.5">
                            <span className="min-w-0 flex-1">
                              <Bar value={e.score} />
                            </span>
                            <span className="font-mono text-[13.5px] font-semibold tabular-nums">{pct(e.score)}</span>
                          </span>
                          <span className="mt-1 block text-[12.5px] text-ink/60">
                            confidence {pct(e.confidence)}
                            {e.status !== 'ok' && <span className="font-semibold" style={{ color: `var(--color-${STATUS_TONE[e.status]})` }}>, {e.status}</span>}
                          </span>
                          <span className="mt-0.5 block text-[13px] font-medium text-ink/80 md:truncate">{human(e.finding)}</span>
                        </>
                      )}
                    </span>
                  )
                })}
              </button>
            </motion.li>
          )
        })}
      </ul>
    </Panel>
  )
}

function DmaDetail({ roles, dmaIds, selected, onSelect }: { roles: RoleResult[]; dmaIds: string[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <Panel icon={MapPin} tone="accent" title={<span className="font-mono">{selected}</span>} sub="What each role reads for this DMA. An up arrow marks evidence that supports the reading, a down arrow evidence against it, and a flat mark is context.">
      <div role="group" aria-label="Choose a DMA" className="-mx-1 mb-5 flex gap-2 overflow-x-auto px-1 pb-1">
        {dmaIds.map((id) => (
          <button key={id} type="button" aria-pressed={id === selected} onClick={() => onSelect(id)} className={`h-10 shrink-0 rounded-xl border px-3.5 font-mono text-[13px] font-semibold transition-colors duration-200 ${id === selected ? 'border-accent/50 bg-accent/10 text-ink' : 'border-ink/10 text-ink/65 hover:border-accent/40 hover:text-ink'}`}>
            {id}
          </button>
        ))}
      </div>
      <motion.div key={selected} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} className="grid gap-5 lg:grid-cols-2">
        {roles.map((r) => (
          <RoleDetail key={r.role} r={r} env={r.dmas[selected]} />
        ))}
      </motion.div>
    </Panel>
  )
}

function ReportsPanel({ r }: { r: RoleResult | undefined }) {
  const [all, setAll] = useState(false)
  const reports: any[] = r?.extra?.reports ?? []
  if (!r || !reports.length)
    return (
      <Panel icon={Languages} tone="voice" title="Citizen reports, as read" sub="Language, category, place and cluster for each report.">
        <EmptyState icon={Languages} tone="voice" title="No citizen reports in the data" action={<Button variant="primary" onClick={() => navigate('/app/ingest')}>Open Data</Button>}>
          Upload a citizen_reports file on the Data page and the reports are read here.
        </EmptyState>
      </Panel>
    )
  const review: string[] = (r.extra?.needs_review ?? []).map((x: any) => (typeof x === 'string' ? x : x.report_id))
  const LIMIT = 6
  const list = all ? reports : reports.slice(0, LIMIT)
  return (
    <Panel icon={Languages} tone="voice" title="Citizen reports, as read" sub="Language is detected from the text, not taken from the label. Place comes from the hint or a landmark. Weight is the report’s share of one independent voice.">
      <div className="max-lg:-mx-1">
        <table className={TABLE}>
          <thead className={THEAD}>
            <tr>
              {['Report', 'Text', 'Language', 'Category', 'Place', 'Cluster', 'Weight'].map((h) => (
                <th key={h} className={TH}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={TBODY}>
            {list.map((x) => {
              const bn = hasBangla(x.text ?? '')
              const geo = x.geo ?? {}
              return (
                <tr key={x.report_id} className={TR}>
                  <td data-label="Report" className={`${TD} lg:whitespace-nowrap`}>
                    <span className="font-mono font-semibold">{x.report_id}</span>
                    <span className="block text-[12.5px] text-ink/60">
                      {x.channel}
                      {x.ts ? `, ${fmtStamp(x.ts)}` : ''}
                    </span>
                  </td>
                  <td data-label="Text" className={`${TD_WIDE} lg:max-w-[300px] ${bn ? 'font-bn text-[15px]' : ''}`} lang={bn ? 'bn' : undefined}>
                    {x.text}
                  </td>
                  <td data-label="Language" className={TD}>
                    {x.language_detected}
                    {x.language_mismatch && (
                      <span className="mt-1 block">
                        <Badge tone="warn">label said {x.language_supplied}</Badge>
                      </span>
                    )}
                  </td>
                  <td data-label="Category" className={TD}>
                    {human(String(x.category ?? ''))}
                  </td>
                  <td data-label="Place" className={TD}>
                    {geo.dma_id ? <span className="font-mono whitespace-nowrap">{geo.dma_id}</span> : <span className="font-semibold text-warn">{human(String(geo.status ?? 'unresolved'))}</span>}
                    <span className="block text-[12.5px] text-ink/60">
                      {geo.method}
                      {geo.candidates?.length > 1 ? `, ${geo.candidates.join(' / ')}` : ''}
                    </span>
                  </td>
                  <td data-label="Cluster" className={TD}>
                    <span className="font-mono text-[13px]">{x.cluster_id ?? 'none'}</span>
                    {(x.duplicate_of_explicit || x.duplicate_of_inferred) && (
                      <span className="block text-[12.5px] text-ink/60">
                        duplicate of {x.duplicate_of_explicit ?? x.duplicate_of_inferred}
                        {x.duplicate_of_explicit ? '' : ' (inferred)'}
                      </span>
                    )}
                  </td>
                  <td data-label="Weight" className={`${TD} font-mono tabular-nums`}>
                    {x.weight != null ? fmtNum(Number(x.weight), 2) : 'not available'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {reports.length > LIMIT && (
        <Button variant="secondary" size="sm" className="mt-3" aria-expanded={all} onClick={() => setAll((x) => !x)}>
          {all ? `Show first ${LIMIT}` : `Show all ${reports.length}`}
        </Button>
      )}
      {review.length > 0 && (
        <p className="mt-4 flex gap-2 rounded-xl bg-warn/[0.09] px-3 py-2.5 text-[14px] text-ink/80">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" />
          Needs a person to place: {review.join(', ')}
        </p>
      )}
    </Panel>
  )
}

type Check = 'tags' | 'model' | 'dedup' | 'lang'

function ValidationPanel({ v, error }: { v: Validation | null; error: string | null }) {
  const [q, setQ] = useQueryParam('check')
  if (!v)
    return error ? (
      <Panel icon={FlaskConical} tone="ok" title="Validation" sub="How the roles do on data with known answers.">
        <ErrorNote title="Could not load the validation results" detail={error}>
          The page asks again when the platform state changes.
        </ErrorNote>
      </Panel>
    ) : (
      <Panel icon={FlaskConical} tone="ok" title="Validation" sub="How the roles do on data with known answers.">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="mt-4 h-56" />
      </Panel>
    )
  const t = v.organizer_tags
  const m = v.model ?? {}
  const metrics = m.metrics ?? m
  const test = metrics.test ?? {}
  const shifted = metrics.shifted_B ?? metrics.shifted_test ?? {} // shifted_B: generator seed 7, never used to choose anything
  const recall: Record<string, number> | undefined = shifted.per_class_recall ?? test.per_class_recall ?? test.recall
  const v1: Record<string, number> = m.baseline_pattern_v1 ?? {}
  const headline = shifted.macro_f1 ?? test.macro_f1
  const tabs: { id: Check; icon: LucideIcon; tone: string; value: string; label: string }[] = [
    { id: 'tags', icon: Table2, tone: 'flow', value: `${t.correct} of ${t.scored}`, label: 'organizer-tagged rows called correctly' },
    ...(headline != null ? [{ id: 'model' as Check, icon: Gauge, tone: 'pressure', value: fmtNum(headline, 3), label: 'macro-F1 on the held-out shifted test' }] : []),
    ...(v.dedup ? [{ id: 'dedup' as Check, icon: MessagesSquare, tone: 'voice', value: `${v.dedup.recovered_by_inference} of ${v.dedup.explicit_links}`, label: 'marked duplicate links recovered' }] : []),
    { id: 'lang', icon: Languages, tone: 'ops', value: `${v.language.mismatches.length} of ${v.language.reports}`, label: 'reports whose language label does not match the text' },
  ]
  const check = tabs.find((x) => x.id === q)?.id ?? 'tags'
  return (
    <Panel icon={FlaskConical} tone="ok" title="Validation" sub="How the roles do on data with known answers. The organizers’ ground-truth tags are read only here, after the roles ran.">
      <div role="tablist" aria-label="Validation checks" className={`grid gap-3 sm:grid-cols-2 ${tabs.length > 3 ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
        {tabs.map((x) => {
          const on = x.id === check
          return (
            <button key={x.id} type="button" role="tab" id={`check-${x.id}`} aria-selected={on} aria-controls="check-panel" onClick={() => setQ(x.id === 'tags' ? null : x.id)} style={tone(x.tone)} className={`relative flex items-center gap-3.5 rounded-2xl border p-4 text-left transition-colors duration-200 ${on ? 'border-[color:var(--tone)]' : 'border-ink/10 hover:border-[color:var(--tone)]'}`}>
              {on && <motion.span layoutId="intel-check" className="absolute inset-0 rounded-2xl" style={{ background: 'color-mix(in srgb, var(--tone) 9%, transparent)' }} transition={{ duration: 0.3, ease: EASE }} />}
              <span className="chip-icon relative size-10 shrink-0">
                <x.icon className="size-[18px]" />
              </span>
              <span className="relative min-w-0">
                <span className="block font-display text-[24px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{x.value}</span>
                <span className="mt-1.5 block text-[13px] leading-snug text-ink/65">{x.label}</span>
              </span>
            </button>
          )
        })}
      </div>
      <motion.div key={check} id="check-panel" role="tabpanel" aria-labelledby={`check-${check}`} aria-live="polite" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }} className="mt-6">
        {check === 'tags' && (
          <div>
            <h3 className="text-[16px] font-semibold">
              Organizer-tagged rows: {t.correct} of {t.scored} called correctly
            </h3>
            {t.in_set != null && <p className="mt-1 text-[14px] text-ink/65">The 90% conformal set contains the tag in {t.in_set} of {t.scored}.</p>}
            <div className="mt-4">
              <table className={TABLE}>
                <thead className={THEAD}>
                  <tr>
                    {['DMA', 'Day', 'Tag (validation only)', 'Temporal role said', 'Result'].map((h) => (
                      <th key={h} className={TH}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className={TBODY}>
                  {t.rows.map((r) => (
                    <tr key={r.dma_id + r.ts} className={TR}>
                      <td data-label="DMA" className={`${TD} font-mono`}>
                        {r.dma_id}
                      </td>
                      <td data-label="Day" className={`${TD} lg:whitespace-nowrap`}>
                        {fmtStamp(r.ts)}
                      </td>
                      <td data-label="Tag (validation only)" className={`${TD} font-mono text-[13px]`}>
                        {r.tag}
                      </td>
                      <td data-label="Temporal role said" className={TD}>
                        {r.predicted ? human(r.predicted) : 'not available'}
                        {r.conformal_set && r.conformal_set.length > 1 && <span className="block text-[12.5px] text-ink/60">90% set: {r.conformal_set.map(human).join(', ')}</span>}
                      </td>
                      <td data-label="Result" className={TD}>
                        {r.correct == null ? <span className="text-ink/65">not scored</span> : r.correct ? <Badge tone="ok" dot>Correct</Badge> : <Badge tone="crit" dot>Wrong</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-ink/60">{t.note}</p>
          </div>
        )}
        {check === 'model' && (
          <div>
            <h3 className="text-[16px] font-semibold">Pattern model on held-out synthetic DMAs{m.final_config ? `, ${m.final_config}` : ''}</h3>
            {m.members && (
              <p className="mt-1 text-[13.5px] text-ink/65">
                Members: <span className="font-mono text-[12.5px]">{m.members.join(' + ')}</span>. Temperature <span className="font-mono">{m.temperature}</span>.
              </p>
            )}
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {[['Test split', test, v1.test], ['Held-out shifted test (seed 7)', shifted, v1.shifted_B]].map(([label, x, before]: any) => (
                <div key={label} className="rounded-2xl border border-ink/10 p-4">
                  <p className="text-[13.5px] text-ink/65">{label}</p>
                  <p className="mt-1 font-display text-[32px] leading-none font-bold tracking-[-0.03em]">{x.macro_f1 != null ? fmtNum(x.macro_f1, 3) : 'not available'}</p>
                  <p className="mt-2 text-[13px] text-ink/65">macro-F1{x.false_alarm_rate != null ? `, ${pct(x.false_alarm_rate)} of normal days called a loss` : ''}</p>
                  {before != null && <p className="mt-0.5 text-[13px] text-ink/65">was {fmtNum(before, 3)} with pattern_v1</p>}
                </div>
              ))}
            </div>
            {recall && (
              <div className="mt-6" style={tone('flow')}>
                <h4 className="label mb-3">Recall per class, held-out shifted test</h4>
                <Bars items={Object.entries(recall)} />
              </div>
            )}
          </div>
        )}
        {check === 'dedup' && v.dedup && (
          <div>
            <h3 className="text-[16px] font-semibold">Duplicate detection</h3>
            <p className="mt-2 text-[14.5px] leading-relaxed text-ink/75">
              Of {v.dedup.explicit_links} duplicate {v.dedup.explicit_links === 1 ? 'link' : 'links'} the organizers marked, text similarity alone found {v.dedup.recovered_by_inference}
              {v.dedup.precision != null ? ` (precision ${pct(v.dedup.precision)}, recall ${pct(v.dedup.recall ?? 0)})` : ''}.
            </p>
            {v.dedup.missed && v.dedup.missed.length > 0 && (
              <p className="mt-2 text-[14px] text-ink/70">
                Missed: {v.dedup.missed.map(([a, b]) => `${a} as a duplicate of ${b}`).join('; ')}.
              </p>
            )}
            {v.dedup.note && <p className="mt-2 text-[13px] text-ink/60">{v.dedup.note}</p>}
          </div>
        )}
        {check === 'lang' && (
          <div>
            <h3 className="text-[16px] font-semibold">Language labels</h3>
            <p className="mt-2 text-[14.5px] leading-relaxed text-ink/75">
              {v.language.mismatches.length} of {v.language.reports} reports carry a language label that does not match their text.
            </p>
            {v.language.mismatches.length > 0 && (
              <ul className="mt-3 space-y-2">
                {v.language.mismatches.map((x) => {
                  const bn = hasBangla(x.text)
                  return (
                    <li key={x.report_id} className="rounded-xl border border-ink/10 px-3.5 py-2.5 text-[14px]">
                      <span className="font-mono font-semibold">{x.report_id}</span>
                      <span className="text-ink/65">
                        {' '}
                        labelled {x.language_supplied}, reads as {x.language_detected}
                      </span>
                      <span className={`mt-0.5 block text-ink/80 ${bn ? 'font-bn text-[15px]' : ''}`} lang={bn ? 'bn' : undefined}>
                        {x.text}
                      </span>
                    </li>
                  )
                })}
              </ul>
            )}
            <p className="mt-4 text-[14px] text-ink/70">
              Places: {Object.entries(v.geo.by_method).map(([k, n]) => `${n} resolved by ${k}`).join(', ') || 'none resolved'}; {v.geo.needs_review.length} to review.
            </p>
          </div>
        )}
      </motion.div>
    </Panel>
  )
}

/* ---------- section nav ---------- */

const SECTIONS = [
  { id: 'roles', label: 'Roles' },
  { id: 'dmas', label: 'All DMAs' },
  { id: 'detail', label: 'One DMA' },
  { id: 'reports', label: 'Citizen reports' },
  { id: 'validation', label: 'Validation' },
]

function SectionNav({ ready }: { ready: boolean }) {
  const [active, setActive] = useState('roles')
  const reduce = useReducedMotion()
  useEffect(() => {
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e)
    const io = new IntersectionObserver((entries) => entries.forEach((en) => en.isIntersecting && setActive(en.target.id)), { rootMargin: '-25% 0px -65% 0px' })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [ready])
  return (
    <nav aria-label="Sections on this page" className="sticky top-[calc(var(--header-h)_+_0.5rem)] z-30 mb-6">
      <div className="glass flex overflow-x-auto rounded-2xl p-1">
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            aria-current={active === s.id ? 'location' : undefined}
            onClick={() => {
              setActive(s.id)
              document.getElementById(s.id)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
            }}
            className={`relative h-10 shrink-0 rounded-xl px-4 text-[14px] font-semibold whitespace-nowrap transition-colors duration-200 ${active === s.id ? 'text-ink' : 'text-ink/65 hover:text-ink'}`}
          >
            {active === s.id && <motion.span layoutId="intel-nav" className="absolute inset-0 rounded-xl bg-surface" style={{ boxShadow: 'var(--card-shadow)' }} transition={{ duration: 0.3, ease: EASE }} />}
            <span className="relative">{s.label}</span>
          </button>
        ))}
      </div>
    </nav>
  )
}

/* ---------- page ---------- */

export default function IntelligencePage({ health }: { health: Health | null }) {
  const version = health?.ingest.state_version ?? 0
  const { data, error } = useApi<Intelligence>('/api/intelligence', version, 10_000)
  const { data: validation, error: validationError } = useApi<Validation>('/api/validation', version)
  const roles = useMemo(() => Object.values(data?.roles ?? {}), [data])
  const dmaIds = useMemo(() => [...new Set(roles.flatMap((r) => Object.keys(r.dmas)))].sort(), [roles])
  const [picked, setPicked] = useQueryParam('dma')
  const reduce = useReducedMotion()
  // default to the DMA the roles find most notable on average, but let the operator choose
  const notable = useMemo(() => {
    const avg = (id: string) => roles.reduce((a, r) => a + (r.dmas[id]?.score ?? 0), 0) / Math.max(1, roles.length)
    return [...dmaIds].sort((a, b) => avg(b) - avg(a))[0]
  }, [roles, dmaIds])
  const selected = picked && dmaIds.includes(picked) ? picked : notable
  const pick = (id: string, scroll: boolean) => {
    setPicked(id)
    if (scroll) requestAnimationFrame(() => document.getElementById('detail')?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }))
  }

  return (
    <div>
      <PageHeader
        label="Intelligence"
        title="Role"
        accent="readings"
        meta={
          data && (
            <>
              <Badge tone="accent" icon={Clock}>
                Platform clock {data.clock.local}
              </Badge>
              <Badge tone="ink">Computed in {fmtNum(data.computed_ms, 0)} ms</Badge>
            </>
          )
        }
      >
        What the temporal, hydraulic, citizen-report and impact roles read for every DMA, the evidence behind each reading, and how they do against known answers. No role ranks DMAs; the fusion layer combines them next.
      </PageHeader>

      <SectionNav ready={!!data} />

      <div className="space-y-6">
        <div id="roles" className="scroll-mt-[calc(var(--header-h)_+_4.75rem)]">
          {data ? (
            <RoleCards roles={roles} />
          ) : error ? (
            <ErrorNote title="Could not load the role readings" detail={error}>
              The page tries again every 10 seconds. If this stays, check the platform status in the top bar.
            </ErrorNote>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true" aria-label="Running the roles">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-60" />
              ))}
            </div>
          )}
        </div>

        <div id="dmas" className="scroll-mt-[calc(var(--header-h)_+_4.75rem)]">
          {data ? (
            <Matrix roles={roles} dmaIds={dmaIds} selected={selected} onSelect={(id) => pick(id, true)} />
          ) : (
            <div className="space-y-2" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-20" />
              ))}
            </div>
          )}
        </div>

        <div id="detail" className="scroll-mt-[calc(var(--header-h)_+_4.75rem)]">
          {data && selected ? (
            <DmaDetail roles={roles} dmaIds={dmaIds} selected={selected} onSelect={(id) => pick(id, false)} />
          ) : (
            <Skeleton className="h-96" />
          )}
        </div>

        <div id="reports" className="scroll-mt-[calc(var(--header-h)_+_4.75rem)]">
          {data ? <ReportsPanel r={data.roles.reports} /> : <Skeleton className="h-64" />}
        </div>

        <div id="validation" className="scroll-mt-[calc(var(--header-h)_+_4.75rem)]">
          <ValidationPanel v={validation} error={validationError} />
        </div>
      </div>
    </div>
  )
}
