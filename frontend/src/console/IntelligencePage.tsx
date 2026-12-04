import { Activity, AlertTriangle, CheckCircle2, CircleSlash, FlaskConical, Gauge, Languages, MessagesSquare, Scale, XCircle, type LucideIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { tone, type Health } from '../shared'
import { fmtNum, fmtStamp, PROV_COLOR, provOf, useApi } from './api'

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
  dedup: { explicit_links: number; recovered_by_inference: number; precision?: number; recall?: number } | null
  language: { reports: number; mismatches: { report_id: string; text: string; language_supplied: string; language_detected: string }[] }
  geo: { needs_review: unknown[]; by_method: Record<string, number> }
}

const ROLE_STYLE: Record<string, { icon: LucideIcon; tone: string; blurb: string }> = {
  temporal: { icon: Activity, tone: 'flow', blurb: 'Night flow and apparent loss against each DMA’s own baseline' },
  hydraulic: { icon: Gauge, tone: 'pressure', blurb: 'Pressure events, sensor health and work-order stress' },
  reports: { icon: MessagesSquare, tone: 'voice', blurb: 'Bangla, English and Banglish reports, deduplicated and placed' },
  impact: { icon: Scale, tone: 'ops', blurb: 'People, critical sites, volume at stake and urgency' },
}
const STATUS_TONE: Record<string, string> = { ok: 'ok', degraded: 'warn', down: 'crit' }
const pct = (x: number) => `${Math.round(x * 100)}%`
const human = (s: string) => s.replace(/_/g, ' ')

/* ---------- small pieces ---------- */

function Meter({ value, label, toneName, dim }: { value: number; label: string; toneName: string; dim?: boolean }) {
  return (
    <div style={tone(toneName)}>
      <div className="flex items-baseline justify-between text-[11.5px] text-ink/60">
        <span>{label}</span>
        <span className="font-mono font-semibold text-ink/85 tabular-nums">{pct(value)}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
        <div className="h-full rounded-full transition-[width] duration-500" style={{ width: pct(value), background: 'var(--tone)', opacity: dim ? 0.45 : 1 }} />
      </div>
    </div>
  )
}

function StatusPill({ status }: { status: string }) {
  const t = STATUS_TONE[status] ?? 'ink'
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase" style={{ color: `var(--color-${t})`, background: `color-mix(in srgb, var(--color-${t}) 13%, transparent)` }}>
      <span className="size-1.5 rounded-full" style={{ background: `var(--color-${t})` }} />
      {status}
    </span>
  )
}

const fmtVal = (v: unknown, unit: string | null) => (v == null ? '—' : typeof v === 'number' ? `${fmtNum(v, 2)}${unit ? ` ${unit}` : ''}` : `${String(v)}${unit ? ` ${unit}` : ''}`)

function EvidenceList({ items }: { items: Evidence[] }) {
  if (!items.length) return <p className="text-[12.5px] text-ink/50">No evidence items.</p>
  const icon = { support: '▲', against: '▼', context: '•' } as const
  const color = { support: 'var(--tone)', against: 'color-mix(in srgb, var(--color-ink) 45%, transparent)', context: 'color-mix(in srgb, var(--color-ink) 35%, transparent)' }
  return (
    <ul className="space-y-1.5">
      {items.map((e, i) => (
        <li key={i} className="grid grid-cols-[14px_1fr] gap-2 text-[12.5px]">
          <span className="font-mono text-[11px]" style={{ color: color[e.kind] }} title={e.kind}>
            {icon[e.kind]}
          </span>
          <span>
            <span className="text-ink/70">{e.label}: </span>
            <span className="font-semibold text-ink">{fmtVal(e.value, e.unit)}</span>
            {e.baseline != null && <span className="text-ink/55"> (baseline {fmtVal(e.baseline, e.unit)})</span>}
            {e.source && <span className="block font-mono text-[10.5px] text-ink/45">{e.source}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

/* ---------- role-specific visuals (all values from the role's details) ---------- */

function Bars({ items }: { items: [string, number][] }) {
  return (
    <div className="space-y-1.5">
      {items.map(([k, v]) => (
        <div key={k} className="grid grid-cols-[110px_1fr_42px] items-center gap-2 text-[11.5px]">
          <span className="truncate text-ink/65">{human(k)}</span>
          <span className="h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
            <span className="block h-full rounded-full" style={{ width: pct(Math.max(0, Math.min(1, v))), background: 'var(--tone)' }} />
          </span>
          <span className="text-right font-mono text-ink/75 tabular-nums">{fmtNum(v, 2)}</span>
        </div>
      ))}
    </div>
  )
}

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
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Night flow over the last ${pts.length} rows: ${vals[0]} to ${vals[vals.length - 1]} kL/h; baseline ${baseline ? fmtNum(baseline, 2) : 'unknown'}`}>
        {baseline != null && <line x1="0" x2={W} y1={Y(baseline)} y2={Y(baseline)} stroke="currentColor" strokeOpacity="0.3" strokeDasharray="3 3" />}
        {pts.slice(1).map((p, i) => (
          <line key={i} x1={X(i)} y1={Y(vals[i])} x2={X(i + 1)} y2={Y(vals[i + 1])} stroke={PROV_COLOR[provOf(p.source)]} strokeWidth="2" strokeLinecap="round" />
        ))}
        <circle cx={X(pts.length - 1)} cy={Y(vals[vals.length - 1])} r="3.5" fill={PROV_COLOR[provOf(pts[pts.length - 1].source)]} stroke="var(--color-surface)" strokeWidth="2" />
      </svg>
      <figcaption className="mt-1 flex justify-between font-mono text-[10.5px] text-ink/50">
        <span>{fmtStamp(pts[0].ts)}</span>
        <span>night flow kL/h{baseline != null ? ` · baseline ${fmtNum(baseline, 2)}` : ''}</span>
        <span>{fmtStamp(pts[pts.length - 1].ts)}</span>
      </figcaption>
    </figure>
  )
}

function RoleVisual({ role, env }: { role: string; env: Envelope }) {
  const d = env.details ?? {}
  if (role === 'temporal')
    return (
      <div className="space-y-3">
        {Array.isArray(d.history) && <Sparkline history={d.history} />}
        {d.probs && <Bars items={Object.entries(d.probs as Record<string, number>).sort((a, b) => b[1] - a[1])} />}
        {Array.isArray(d.conformal_set) && (
          <p className="text-[12px] text-ink/65">
            90% conformal set: <span className="font-mono font-semibold text-ink">{d.conformal_set.map(human).join(' · ')}</span>
            {d.member_spread != null && <> · members' loss spread <span className="font-mono">{fmtNum(Number(d.member_spread), 3)}</span></>}
          </p>
        )}
      </div>
    )
  if ((role === 'hydraulic' || role === 'impact') && d.components) return <Bars items={Object.entries(d.components as Record<string, number>)} />
  if (role === 'reports' && Array.isArray(d.clusters) && d.clusters.length)
    return (
      <ul className="space-y-1.5">
        {d.clusters.map((c: any) => (
          <li key={c.cluster_id} className="rounded-lg border border-ink/10 px-2.5 py-1.5 text-[12px]">
            <span className="font-semibold">{human(String(c.category))}</span>
            <span className="text-ink/60">
              {' '}· {c.report_ids?.length ?? 0} reports ·{' '}
              {Object.entries((c.channels ?? {}) as Record<string, number>)
                .map(([ch, n]) => `${n} ${ch.replace('_', ' ')}`)
                .join(', ')}{' '}
              · effective {fmtNum(Number(c.effective ?? 0), 2)}
            </span>
          </li>
        ))}
      </ul>
    )
  return null
}

function RoleDetail({ r, env }: { r: RoleResult; env: Envelope | undefined }) {
  const st = ROLE_STYLE[r.role] ?? { icon: Activity, tone: 'flow', blurb: '' }
  return (
    <div className="card min-w-0 rounded-3xl p-5" style={tone(st.tone)}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="chip-icon size-10 shrink-0">
            <st.icon className="size-[18px]" />
          </span>
          <div>
            <h3 className="text-[16px] font-semibold tracking-[-0.01em]">{r.title}</h3>
            <p className="font-mono text-[11px] text-ink/50">v{r.version}</p>
          </div>
        </div>
        <StatusPill status={env?.status ?? r.status} />
      </div>
      {!env ? (
        <p className="mt-5 flex items-center gap-2 rounded-xl bg-crit/[0.07] px-3 py-2.5 text-[13px] text-ink/80">
          <CircleSlash className="size-4 text-crit" />
          No output: {r.error ?? 'the role did not report on this DMA'}
        </p>
      ) : (
        <>
          <p className="mt-4 inline-block rounded-md px-2 py-0.5 font-mono text-[11.5px] font-semibold" style={{ color: 'var(--tone)', background: 'color-mix(in srgb, var(--tone) 12%, transparent)' }}>
            {human(env.finding)}
          </p>
          <p className="mt-2 text-[14px] leading-relaxed text-ink/85">{env.summary}</p>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <Meter value={env.score} label="Score" toneName={st.tone} />
            <Meter value={env.confidence} label="Confidence" toneName={st.tone} dim />
          </div>
          <div className="mt-4">
            <RoleVisual role={r.role} env={env} />
          </div>
          <div className="mt-4 border-t border-ink/[0.08] pt-3">
            <EvidenceList items={env.evidence} />
          </div>
          {env.caveats.length > 0 && (
            <ul className="mt-3 space-y-1">
              {env.caveats.map((c, i) => (
                <li key={i} className="flex gap-2 rounded-lg bg-warn/[0.08] px-2.5 py-1.5 text-[12px] text-ink/80">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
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
    <div className="mt-7 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {roles.map((r, i) => {
        const st = ROLE_STYLE[r.role] ?? { icon: Activity, tone: 'flow', blurb: '' }
        const envs = Object.values(r.dmas)
        const strong = envs.filter((e) => e.score >= 0.5).length
        return (
          <div key={r.role} className="card relative flex flex-col overflow-hidden rounded-3xl p-5" style={tone(st.tone)}>
            <span className="absolute inset-x-0 top-0 h-1" style={{ background: 'var(--tone)' }} />
            <div className="flex items-center justify-between">
              <span className="chip-icon size-10">
                <st.icon className="size-[18px]" />
              </span>
              <StatusPill status={r.status} />
            </div>
            <p className="mt-4 font-mono text-[11px] font-semibold tracking-[0.12em]" style={{ color: 'var(--tone)' }}>
              ROLE {i + 1} · v{r.version}
            </p>
            <h3 className="mt-1 text-[18px] font-semibold tracking-[-0.02em]">{r.title}</h3>
            <p className="mt-1 text-[13px] leading-snug text-ink/60">{st.blurb}</p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {r.techniques.map((t) => (
                <span key={t} className="rounded-full border border-ink/10 bg-ink/[0.03] px-2 py-0.5 font-mono text-[10.5px] text-ink/65">
                  {t}
                </span>
              ))}
            </div>
            <p className="mt-auto pt-4 text-[12.5px] text-ink/60">
              {r.status === 'down' ? <span className="text-crit">{r.error}</span> : `${envs.length} DMAs read · ${strong} with score ≥ 50% · ${fmtNum(r.latency_ms, 0)} ms`}
            </p>
          </div>
        )
      })}
    </div>
  )
}

function Matrix({ roles, dmaIds, selected, onSelect }: { roles: RoleResult[]; dmaIds: string[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <section className="card mt-6 min-w-0 rounded-3xl p-5 md:p-7">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[19px] font-semibold tracking-[-0.02em]">Every DMA, as each role reads it</h2>
        <p className="text-[12.5px] text-ink/55">Bar = score · dimmed number = confidence. Roles do not rank; the fusion layer combines them. Pick a row for its evidence.</p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-[13px]">
          <thead className="text-[11.5px] tracking-wide text-ink/55 uppercase">
            <tr>
              <th className="px-2 py-2 font-medium">DMA</th>
              {roles.map((r) => (
                <th key={r.role} className="px-2 py-2 font-medium" style={tone(ROLE_STYLE[r.role]?.tone ?? 'flow')}>
                  <span className="flex items-center gap-1.5">
                    <span className="size-2 rounded-full" style={{ background: 'var(--tone)' }} />
                    {r.title}
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dmaIds.map((id) => (
              <tr key={id} className={`border-t border-ink/[0.07] transition-colors ${id === selected ? 'bg-accent/[0.06]' : 'hover:bg-ink/[0.025]'}`}>
                <td className="px-2 py-2">
                  <button type="button" onClick={() => onSelect(id)} aria-pressed={id === selected} className="text-left font-mono text-[12px] font-semibold hover:text-accent">
                    {id}
                  </button>
                </td>
                {roles.map((r) => {
                  const e = r.dmas[id]
                  return (
                    <td key={r.role} className="px-2 py-2 align-top" style={tone(ROLE_STYLE[r.role]?.tone ?? 'flow')}>
                      {!e ? (
                        <span className="text-[12px] text-crit">no output</span>
                      ) : (
                        <button type="button" onClick={() => onSelect(id)} className="block w-full text-left" title={e.summary}>
                          <span className="flex items-center gap-2">
                            <span className="h-1.5 w-20 overflow-hidden rounded-full bg-ink/[0.08]">
                              <span className="block h-full rounded-full" style={{ width: pct(e.score), background: 'var(--tone)' }} />
                            </span>
                            <span className="font-mono text-[12px] font-semibold tabular-nums">{pct(e.score)}</span>
                            <span className="font-mono text-[11px] text-ink/45 tabular-nums">{pct(e.confidence)}</span>
                            {e.status !== 'ok' && <span className="size-1.5 rounded-full" style={{ background: `var(--color-${STATUS_TONE[e.status]})` }} title={e.status} />}
                          </span>
                          <span className="mt-0.5 block truncate text-[11.5px] text-ink/60">{human(e.finding)}</span>
                        </button>
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function ReportsPanel({ r }: { r: RoleResult | undefined }) {
  const reports: any[] = r?.extra?.reports ?? []
  if (!r || !reports.length) return null
  const review: string[] = (r.extra?.needs_review ?? []).map((x: any) => (typeof x === 'string' ? x : x.report_id))
  return (
    <section className="card mt-6 min-w-0 rounded-3xl p-5 md:p-7" style={tone('voice')}>
      <div className="mb-4 flex items-start gap-3.5">
        <span className="chip-icon size-10 shrink-0">
          <Languages className="size-[18px]" />
        </span>
        <div>
          <h2 className="text-[19px] font-semibold tracking-[-0.02em]">Citizen reports, read</h2>
          <p className="mt-0.5 text-[13.5px] text-ink/60">Language detected (not trusted from the label), category, place resolved from hint or landmark, and the cluster each report joined. Weight is its share of an independent voice.</p>
        </div>
      </div>
      <div className="max-h-[440px] overflow-auto">
        <table className="w-full min-w-[900px] text-left text-[12.5px]">
          <thead className="sticky top-0 bg-surface text-[11px] tracking-wide text-ink/55 uppercase">
            <tr>
              {['Report', 'Text', 'Language', 'Category', 'Place', 'Cluster', 'Weight'].map((h) => (
                <th key={h} className="px-2 py-2 font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {reports.map((x) => {
              const bnText = /[ঀ-৿]/.test(x.text ?? '')
              const geo = x.geo ?? {}
              return (
                <tr key={x.report_id} className="border-t border-ink/[0.06] align-top">
                  <td className="px-2 py-2 whitespace-nowrap">
                    <span className="font-mono font-semibold">{x.report_id}</span>
                    <span className="block text-[11px] text-ink/50">{x.channel} · {x.ts ? fmtStamp(x.ts) : ''}</span>
                  </td>
                  <td className={`max-w-[280px] px-2 py-2 ${bnText ? 'font-bn text-[14px]' : ''}`} lang={bnText ? 'bn' : undefined}>
                    {x.text}
                  </td>
                  <td className="px-2 py-2 whitespace-nowrap">
                    <span className="font-mono">{x.language_detected}</span>
                    {x.language_mismatch && <span className="ml-1.5 rounded bg-warn/15 px-1 py-px text-[10.5px] font-semibold text-warn" title={`labelled ${x.language_supplied}`}>label said {x.language_supplied}</span>}
                  </td>
                  <td className="px-2 py-2">{human(String(x.category ?? ''))}</td>
                  <td className="px-2 py-2 whitespace-nowrap">
                    {geo.dma_id ? <span className="font-mono">{geo.dma_id}</span> : <span className="text-warn">{human(String(geo.status ?? 'unresolved'))}</span>}
                    <span className="block text-[11px] text-ink/50">{geo.method}{geo.candidates?.length > 1 ? ` · ${geo.candidates.join(' / ')}` : ''}</span>
                  </td>
                  <td className="px-2 py-2 font-mono text-[11.5px]">
                    {x.cluster_id ?? '—'}
                    {(x.duplicate_of_explicit || x.duplicate_of_inferred) && (
                      <span className="block text-[10.5px] text-ink/50">dup of {x.duplicate_of_explicit ?? x.duplicate_of_inferred}{x.duplicate_of_explicit ? '' : ' (inferred)'}</span>
                    )}
                  </td>
                  <td className="px-2 py-2 font-mono tabular-nums">{x.weight != null ? fmtNum(Number(x.weight), 2) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {review.length > 0 && <p className="mt-3 text-[12.5px] text-warn">Needs a human to place: {review.join(', ')}</p>}
    </section>
  )
}

function ValidationPanel({ v }: { v: Validation | null }) {
  if (!v) return null
  const t = v.organizer_tags
  const m = v.model ?? {}
  const metrics = m.metrics ?? m
  const test = metrics.test ?? {}
  const shifted = metrics.shifted_B ?? metrics.shifted_test ?? {} // shifted_B: generator seed 7, never used to choose anything
  const recall: Record<string, number> | undefined = shifted.per_class_recall ?? test.per_class_recall ?? test.recall
  const v1: Record<string, number> = m.baseline_pattern_v1 ?? {}
  return (
    <section className="card mt-6 min-w-0 rounded-3xl p-5 md:p-7" style={tone('ok')}>
      <div className="mb-5 flex items-start gap-3.5">
        <span className="chip-icon size-10 shrink-0">
          <FlaskConical className="size-[18px]" />
        </span>
        <div>
          <h2 className="text-[19px] font-semibold tracking-[-0.02em]">Validation</h2>
          <p className="mt-0.5 text-[13.5px] text-ink/60">How the roles do on data with known answers. The organizers’ ground-truth tags are read only here, after the roles ran.</p>
        </div>
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold">
            Organizer-tagged rows: {t.correct} of {t.scored} called correctly
          </h3>
          {t.in_set != null && (
            <p className="mt-0.5 text-[12.5px] text-ink/60">The 90% conformal set contains the tag in {t.in_set} of {t.scored}.</p>
          )}
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-[12.5px]">
              <thead className="text-[11px] tracking-wide text-ink/55 uppercase">
                <tr>
                  {['DMA', 'Day', 'Tag (validation only)', 'Temporal role said', ''].map((h) => (
                    <th key={h} className="px-2 py-1.5 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((r) => (
                  <tr key={r.dma_id + r.ts} className="border-t border-ink/[0.06]">
                    <td className="px-2 py-1.5 font-mono">{r.dma_id}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{fmtStamp(r.ts)}</td>
                    <td className="px-2 py-1.5 font-mono text-[11.5px]">{r.tag}</td>
                    <td className="px-2 py-1.5">
                      {r.predicted ? human(r.predicted) : '—'}
                      {r.conformal_set && r.conformal_set.length > 1 && (
                        <span className="block text-[11.5px] text-ink/55">90% set: {r.conformal_set.map(human).join(', ')}</span>
                      )}
                    </td>
                    <td className="px-2 py-1.5">
                      {r.correct == null ? <span className="text-ink/40">—</span> : r.correct ? <CheckCircle2 className="size-4 text-ok" aria-label="correct" /> : <XCircle className="size-4 text-crit" aria-label="wrong" />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[12px] text-ink/50">{t.note}</p>
        </div>
        <div className="min-w-0 space-y-5">
          {(test.macro_f1 != null || shifted.macro_f1 != null) && (
            <div>
              <h3 className="text-[15px] font-semibold">Pattern model on held-out synthetic DMAs{m.final_config ? ` · ${m.final_config}` : ''}</h3>
              {m.members && <p className="mt-1 font-mono text-[11.5px] text-ink/55">members: {m.members.join(' + ')} · temperature {m.temperature}</p>}
              <div className="mt-3 grid grid-cols-2 gap-3">
                {[['Test split', test, v1.test], ['Held-out shifted test (seed 7)', shifted, v1.shifted_B]].map(([label, x, before]: any) => (
                  <div key={label} className="rounded-2xl border border-ink/10 p-3">
                    <p className="text-[12px] text-ink/60">{label}</p>
                    <p className="font-display text-[26px] leading-none font-bold">{x.macro_f1 != null ? fmtNum(x.macro_f1, 3) : '—'}</p>
                    {before != null && <p className="mt-1 text-[11.5px] text-ink/55">was {fmtNum(before, 3)} with pattern_v1</p>}
                    <p className="mt-1 text-[11.5px] text-ink/55">macro-F1{x.false_alarm_rate != null ? ` · ${pct(x.false_alarm_rate)} of normal days called a loss` : ''}</p>
                  </div>
                ))}
              </div>
              {recall && (
                <div className="mt-3" style={tone('flow')}>
                  <p className="mb-1.5 text-[12px] text-ink/60">Recall per class (held-out shifted test)</p>
                  <Bars items={Object.entries(recall)} />
                </div>
              )}
            </div>
          )}
          {v.dedup && (
            <div>
              <h3 className="text-[15px] font-semibold">Duplicate detection</h3>
              <p className="mt-1 text-[13px] text-ink/70">
                Of {v.dedup.explicit_links} duplicate links the organizers marked, text similarity alone found {v.dedup.recovered_by_inference}
                {v.dedup.precision != null ? ` (precision ${pct(v.dedup.precision)}, recall ${pct(v.dedup.recall ?? 0)})` : ''}.
              </p>
            </div>
          )}
          <div>
            <h3 className="text-[15px] font-semibold">Language labels</h3>
            <p className="mt-1 text-[13px] text-ink/70">
              {v.language.mismatches.length} of {v.language.reports} reports carry a language label that does not match their text
              {v.language.mismatches.length ? `: ${v.language.mismatches.map((x) => `${x.report_id} (labelled ${x.language_supplied}, reads as ${x.language_detected})`).join('; ')}` : ''}.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------- page ---------- */

export default function IntelligencePage({ health }: { health: Health | null }) {
  const version = health?.ingest.state_version ?? 0
  const { data, error } = useApi<Intelligence>('/api/intelligence', version, 10_000)
  const { data: validation } = useApi<Validation>('/api/validation', version)
  const roles = useMemo(() => Object.values(data?.roles ?? {}), [data])
  const dmaIds = useMemo(() => [...new Set(roles.flatMap((r) => Object.keys(r.dmas)))].sort(), [roles])
  const [picked, setPicked] = useState<string | null>(null)
  // default to the DMA the roles find most notable on average, but let the operator choose
  const notable = useMemo(() => {
    const avg = (id: string) => roles.reduce((a, r) => a + (r.dmas[id]?.score ?? 0), 0) / Math.max(1, roles.length)
    return [...dmaIds].sort((a, b) => avg(b) - avg(a))[0]
  }, [roles, dmaIds])
  const selected = picked ?? notable

  let body: ReactNode
  if (!data) body = <p className="py-24 text-center text-ink/55">{error ? `Could not load the roles: ${error}` : 'Running the intelligence roles…'}</p>
  else
    body = (
      <>
        <RoleCards roles={roles} />
        <Matrix roles={roles} dmaIds={dmaIds} selected={selected} onSelect={setPicked} />
        {selected && (
          <section className="mt-6">
            <h2 className="mb-3 text-[22px] font-semibold tracking-[-0.02em]">
              <span className="font-mono">{selected}</span> <span className="text-ink/50">· what each role sees</span>
            </h2>
            <div className="grid gap-5 lg:grid-cols-2">
              {roles.map((r) => (
                <RoleDetail key={r.role} r={r} env={r.dmas[selected]} />
              ))}
            </div>
          </section>
        )}
        <ReportsPanel r={data.roles.reports} />
        <ValidationPanel v={validation} />
      </>
    )

  return (
    <div className="pt-8">
      <div className="max-w-3xl">
        <p className="label flex items-center gap-3">
          <span className="bg-brand rounded-full px-2.5 py-1 text-[11px] tracking-[0.1em]">PHASE 2</span>
          Intelligence
        </p>
        <h1 className="mt-4 text-[clamp(1.9rem,3.4vw,2.8rem)] leading-[1.05] font-bold tracking-[-0.035em]">Four roles read every DMA, each on its own evidence.</h1>
        <p className="mt-3 text-[15.5px] leading-relaxed text-ink/65">
          A temporal model, a hydraulic rule set, a Bangla/English report reader and an impact scorer each say what they see and how sure they are. None of them ranks; the fusion layer
          weighs them next.
          {data && ` Computed at the platform clock, ${data.clock.local?.replace(' (UTC+6)', '')}, in ${fmtNum(data.computed_ms, 0)} ms.`}
        </p>
      </div>
      {body}
    </div>
  )
}
