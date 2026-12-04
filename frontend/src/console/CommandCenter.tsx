import {
  Activity, ArrowRight, Clock3, Cpu, Footprints, Gauge, GitCompareArrows, HardHat, LayoutList, ListOrdered, MessagesSquare, Scale, ScrollText, ShieldAlert, ShieldCheck, Snowflake, Table2, TriangleAlert, UserCheck, Users, WifiOff, type LucideIcon,
} from 'lucide-react'
import { lazy, Suspense, useRef, useState, type ReactNode } from 'react'
import { Link, tone, type Health } from '../shared'
import { useApi, type Dma } from './api'
import CaseActions from './CaseActions'
import { ExplainPanel } from './ExplainPanel'
import {
  BAND_COLOR, BAND_LABEL, CREW_LABEL, f2, FACTOR_COLOR, FACTOR_ORDER, human, PATTERN_TONE, ROLE_ORDER, ROLE_TITLE, ROLE_TONE, shortId, useQueue, utcStamp,
  type CrewPlan, type Factor, type Queue, type QueueItem, type RoleName,
} from './queue'

const QueueMap = lazy(() => import('./QueueMap'))

const ROLE_ICON: Record<RoleName, LucideIcon> = { temporal: Activity, hydraulic: Gauge, reports: MessagesSquare, impact: Scale }
const pct = (x: number) => `${x * 100}%` // unrounded, so a stack of contributions ends exactly at the raw priority

/* ---------- small pieces ---------- */

function Pill({ color, children, title, strong }: { color: string; children: ReactNode; title?: string; strong?: boolean }) {
  return (
    <span title={title} className="inline-flex max-w-full shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] font-semibold" style={{ color: strong ? undefined : 'var(--color-ink)', background: `color-mix(in srgb, ${color} ${strong ? 100 : 16}%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 40%, transparent)` }}>
      {children}
    </span>
  )
}

/** Confidence band with its number: the text carries the meaning, the colour only repeats it. */
function ConfidencePill({ item }: { item: QueueItem }) {
  return (
    <Pill color={BAND_COLOR[item.confidence_band]} title={`Confidence ${f2(item.confidence)} (high >= 0.75, medium >= 0.50, low below)`}>
      <span className="size-2 rounded-full" style={{ background: BAND_COLOR[item.confidence_band] }} />
      {BAND_LABEL[item.confidence_band]} confidence <span className="font-mono">{f2(item.confidence)}</span>
    </Pill>
  )
}

function PatternChip({ item }: { item: QueueItem }) {
  const t = PATTERN_TONE[item.pattern] ?? 'ink'
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-semibold" style={{ color: 'var(--color-ink)', background: `color-mix(in srgb, var(--color-${t}) 14%, transparent)`, border: `1px solid color-mix(in srgb, var(--color-${t}) 32%, transparent)` }} title={`Leading hypothesis: ${human(item.pattern)}`}>
      <span className="size-2 shrink-0 rounded-sm" style={{ background: `var(--color-${t})` }} />
      <span className="min-w-0">{item.pattern_label}</span>
    </span>
  )
}

function ReviewBadge({ item }: { item: QueueItem }) {
  if (!item.review_required) return null
  return (
    <span title={item.review_reasons.join('; ') || 'A person must look at this before it is acted on'} className="inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 font-mono text-[10.5px] font-bold tracking-[0.06em] whitespace-nowrap uppercase" style={{ color: 'var(--color-warn)', background: 'color-mix(in srgb, var(--color-warn) 14%, transparent)', border: '1px solid color-mix(in srgb, var(--color-warn) 45%, transparent)' }}>
      <ShieldAlert className="size-3.5" />
      Review required
    </span>
  )
}

function Frozen({ item }: { item: QueueItem }) {
  if (!item.frozen.is_frozen) return null
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-warn" title={item.frozen.reason ?? undefined}>
      <Snowflake className="size-3.5" />
      Rank frozen{item.frozen.since ? ` since ${utcStamp(item.frozen.since)}` : ''}
    </span>
  )
}

/**
 * Priority as a stack of the four factor CONTRIBUTIONS (weight x value). The track is the full 0-1 scale, so the
 * stack ends at the raw priority and the tick marks the final priority after the confidence damper.
 */
function FactorBar({ item, tall }: { item: QueueItem; tall?: boolean }) {
  const label = item.factors.map((f) => `${f.label} ${f2(f.contribution)}`).join(', ')
  return (
    <div className="relative" role="img" aria-label={`Priority ${f2(item.priority)} (raw ${f2(item.priority_raw)}): ${label}`}>
      <div className={`flex overflow-hidden rounded-full bg-ink/[0.08] ${tall ? 'h-4' : 'h-2.5'}`}>
        {item.factors.map((f) => (
          <span key={f.key} title={`${f.label}: value ${f2(f.value)} x weight ${f2(f.weight)} = ${f2(f.contribution)}\n${f.why}`} className="h-full shrink-0 transition-[width] duration-500" style={{ width: pct(f.contribution), background: FACTOR_COLOR[f.key], boxShadow: 'inset -2px 0 0 var(--color-surface)' }} />
        ))}
      </div>
      <span title={`Final priority ${f2(item.priority)} (sum of contributions ${f2(item.priority_raw)})`} className="absolute -top-0.5 -bottom-0.5 w-0.5 rounded-full bg-ink" style={{ left: `calc(${pct(item.priority)} - 1px)` }} />
    </div>
  )
}

function FactorLegend({ queue }: { queue: Queue }) {
  const labels = new Map(queue.items[0]?.factors.map((f) => [f.key, f.label]))
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-ink/70" role="group" aria-label="Priority factors">
      {FACTOR_ORDER.map((k) => (
        <span key={k} className="flex items-baseline gap-1.5">
          <span className="size-2.5 shrink-0 self-center rounded-sm" style={{ background: FACTOR_COLOR[k] }} />
          <span>
            {labels.get(k) ?? human(k)} <span className="font-mono whitespace-nowrap text-ink/50">×{f2(queue.weights[k])}</span>
          </span>
        </span>
      ))}
      <span className="flex items-center gap-1.5">
        <span className="h-3.5 w-0.5 rounded-full bg-ink" />
        {queue.ranker === 'fallback' ? 'final priority (no damper in fallback)' : 'after confidence damper'}
      </span>
    </div>
  )
}

function Heading({ icon: Icon, children, aside }: { icon: LucideIcon; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h3 className="label flex items-center gap-2">
        <Icon className="size-3.5 text-accent" />
        {children}
      </h3>
      {aside}
    </div>
  )
}

/* ---------- header strip and banners ---------- */

function Stat({ icon: Icon, toneName, value, label, href }: { icon: LucideIcon; toneName: string; value: string; label: string; href?: string }) {
  const inner = (
    <>
      <span className="chip-icon size-9 shrink-0">
        <Icon className="size-4" />
      </span>
      <span>
        <span className="block font-display text-[22px] leading-none font-bold tracking-[-0.02em]">{value}</span>
        <span className="mt-0.5 block text-[11.5px] text-ink/60">{label}</span>
      </span>
    </>
  )
  const cls = 'card flex items-center gap-3 rounded-2xl px-3.5 py-2.5'
  return href ? (
    <a href={href} style={tone(toneName)} className={`${cls} card-lift`}>
      {inner}
    </a>
  ) : (
    <div style={tone(toneName)} className={cls}>
      {inner}
    </div>
  )
}

function HeaderStrip({ queue, refreshing, stale }: { queue: Queue | null; refreshing: boolean; stale: boolean }) {
  const review = queue?.items.filter((i) => i.review_required).length
  const suggestions = queue?.items.filter((i) => i.crew_suggestion).length
  const onShift = queue?.crew_plan.crews.filter((c) => c.on_shift).length
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-5 pt-8 pb-6 md:pt-10">
      <div className="min-w-0">
        <p className="label flex flex-col items-start gap-x-3 gap-y-1 sm:flex-row sm:flex-wrap sm:items-center">
          <span className="flex items-center gap-1.5">
            <Clock3 className="size-3.5 text-accent" />
            <span>
              Platform clock {queue ? <span className="text-ink">{queue.clock.local}</span> : '…'}
            </span>
          </span>
          {queue && (
            <span className="flex items-center gap-1.5">
              <Cpu className="size-3.5 text-accent" />
              <span>
                policy <span className="text-ink">{queue.policy_version}</span> · ranker <span className={queue.ranker === 'fallback' ? 'font-bold text-warn' : 'text-ink'}>{queue.ranker}</span>
              </span>
            </span>
          )}
        </p>
        <h1 className="mt-2 text-[clamp(1.9rem,4vw,2.9rem)] leading-[1.02] font-semibold tracking-[-0.035em]">
          Command <span className="text-brand">center</span>
        </h1>
        <p className="mt-2 max-w-2xl text-[14.5px] leading-relaxed text-ink/65">
          Every DMA, ranked for the control room with the reasons, the confidence and the safe next step. The platform recommends; a person decides and dispatches.
        </p>
        <p className="mt-1.5 font-mono text-[11px] text-ink/45" aria-live="polite">
          {queue ? `${queue.items.length} DMAs · computed in ${queue.computed_ms.toFixed(1)} ms · clock basis: ${queue.clock.basis}` : 'Loading the queue…'}
          {stale ? ' · showing the last data received' : refreshing ? ' · refreshing…' : ''}
        </p>
      </div>
      <div className="flex flex-wrap gap-3">
        <Stat icon={ShieldAlert} toneName="warn" value={review == null ? '—' : String(review)} label="items need review" />
        <Stat icon={HardHat} toneName="ops" value={suggestions == null ? '—' : String(suggestions)} label="crew suggestions" href="#crew-plan" />
        <Stat icon={Users} toneName="pressure" value={onShift == null || !queue ? '—' : `${onShift} of ${queue.crew_plan.crews.length}`} label="crews on shift" href="#crew-plan" />
      </div>
    </div>
  )
}

function DegradedBanner({ queue }: { queue: Queue }) {
  const d = queue.degraded
  if (!d.active) return null
  const critical = d.roles_down.length > 0 || queue.ranker === 'fallback'
  const color = critical ? 'var(--color-crit)' : 'var(--color-warn)'
  const Icon = d.roles_down.length ? TriangleAlert : WifiOff
  return (
    <section role="alert" aria-label="Degraded mode" className="mb-6 rounded-2xl p-4 md:p-5" style={{ background: `color-mix(in srgb, ${color} 10%, var(--color-surface))`, border: `1px solid color-mix(in srgb, ${color} 45%, transparent)` }}>
      <div className="flex items-start gap-3">
        <span className="chip-icon size-10 shrink-0" style={{ ['--tone' as string]: color }}>
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[16px] font-semibold tracking-[-0.01em]">
            {queue.ranker === 'fallback' ? 'Degraded mode: fallback ranker in use' : d.roles_down.length ? 'Degraded mode: an intelligence role is down' : 'Degraded mode: some inputs are stale or delayed'}
          </h2>
          <ul className="mt-2 space-y-1 text-[13.5px] text-ink/80">
            {d.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2 text-[12px]">
            {d.roles_down.map((r) => (
              <Pill key={r} color="var(--color-crit)">
                <TriangleAlert className="size-3.5" />
                {r} role down
              </Pill>
            ))}
            {d.stale_feeds.map((s) => (
              <Pill key={s.sensor_id} color="var(--color-warn)" title={`${s.sensor_id} on ${s.dma_id}`}>
                <WifiOff className="size-3.5" />
                <span className="font-mono">{shortId(s.dma_id)}</span> pressure feed {s.feed_status}
                {s.last_live_at ? `, last live ${utcStamp(s.last_live_at)}` : ', never live'}
              </Pill>
            ))}
            {queue.ranker === 'fallback' && (
              <Pill color="var(--color-crit)">
                <ListOrdered className="size-3.5" />
                Ranking from work-order urgency and report counts only
              </Pill>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------- ranked queue ---------- */

function QueueCard({ item, selected, onPick }: { item: QueueItem; selected: boolean; onPick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onPick}
        aria-pressed={selected}
        className={`card block w-full rounded-2xl p-3.5 text-left transition-[border-color,box-shadow,background-color] duration-200 hover:border-accent/40 ${selected ? 'border-accent ring-2 ring-accent/60' : ''}`}
        style={selected ? { background: 'color-mix(in srgb, var(--color-accent) 5%, var(--color-surface))' } : undefined}
      >
        <div className="flex items-start gap-3">
          <span className="bg-brand grid size-10 shrink-0 place-items-center rounded-xl font-display text-[19px] leading-none font-bold" aria-label={`Rank ${item.rank}`}>
            {item.rank}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono text-[11px] font-medium tracking-[0.08em] text-ink/55">{item.dma_id}</p>
                <p className="truncate text-[15px] leading-tight font-semibold tracking-[-0.01em]">{item.name}</p>
              </div>
              <div className="shrink-0 text-right" title={`Final priority ${f2(item.priority)} (sum of contributions ${f2(item.priority_raw)})`}>
                <p className="font-display text-[24px] leading-none font-bold tracking-[-0.02em] tabular-nums">{f2(item.priority)}</p>
                <p className="mt-0.5 font-mono text-[9.5px] tracking-[0.1em] text-ink/50 uppercase">priority</p>
              </div>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <PatternChip item={item} />
              <ConfidencePill item={item} />
              <ReviewBadge item={item} />
            </div>
            <div className="mt-3">
              <FactorBar item={item} />
            </div>
            <p className="mt-2.5 flex items-start gap-1.5 text-[12.5px] leading-snug text-ink/80">
              <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-accent" />
              <span>
                <span className="font-semibold">Next step:</span> {item.next_step.label}
              </span>
            </p>
            {item.crew_suggestion && (
              <p className="mt-1 flex items-start gap-1.5 text-[12.5px] leading-snug text-ink/80">
                <HardHat className="mt-0.5 size-3.5 shrink-0 text-ops" />
                <span>
                  Suggest <span className="font-semibold">{item.crew_suggestion.crew_id}</span> · job {item.crew_suggestion.job_no}
                </span>
              </p>
            )}
            {item.frozen.is_frozen && (
              <p className="mt-1">
                <Frozen item={item} />
              </p>
            )}
          </div>
        </div>
      </button>
    </li>
  )
}

function QueueTable({ queue, selected, onPick }: { queue: Queue; selected: string; onPick: (id: string) => void }) {
  const th = 'px-3 py-2 text-left font-mono text-[10.5px] font-medium tracking-[0.1em] whitespace-nowrap text-ink/55 uppercase'
  const td = 'px-3 py-2.5 align-top text-[13px]'
  return (
    <div className="card overflow-x-auto rounded-2xl">
      <table className="w-full min-w-[980px] border-collapse">
        <caption className="sr-only">Ranked queue with factor contributions, confidence and next step</caption>
        <thead>
          <tr className="border-b border-ink/10">
            <th scope="col" className={th}>Rank</th>
            <th scope="col" className={th}>DMA</th>
            <th scope="col" className={th}>Priority</th>
            {FACTOR_ORDER.map((k) => (
              <th key={k} scope="col" className={th}>
                <span className="mr-1.5 inline-block size-2 rounded-sm align-baseline" style={{ background: FACTOR_COLOR[k] }} />
                {k}
              </th>
            ))}
            <th scope="col" className={th}>Confidence</th>
            <th scope="col" className={th}>Review</th>
            <th scope="col" className={th}>Pattern</th>
            <th scope="col" className={th}>Next step</th>
            <th scope="col" className={th}>Crew</th>
          </tr>
        </thead>
        <tbody>
          {queue.items.map((i) => (
            <tr key={i.dma_id} className={`border-b border-ink/[0.06] last:border-0 ${i.dma_id === selected ? 'bg-accent/[0.07]' : ''}`}>
              <td className={`${td} font-display text-[16px] font-bold`}>{i.rank}</td>
              <td className={td}>
                <button type="button" onClick={() => onPick(i.dma_id)} aria-pressed={i.dma_id === selected} className="text-left font-semibold underline-offset-2 hover:underline">
                  <span className="block font-mono text-[11px] text-ink/55">{i.dma_id}</span>
                  {i.name}
                </button>
              </td>
              <td className={`${td} font-mono font-semibold tabular-nums`}>{f2(i.priority)}</td>
              {FACTOR_ORDER.map((k) => (
                <td key={k} className={`${td} font-mono tabular-nums`}>{f2(i.factors.find((f) => f.key === k)?.contribution ?? 0)}</td>
              ))}
              <td className={td}>{BAND_LABEL[i.confidence_band]} <span className="font-mono">{f2(i.confidence)}</span></td>
              <td className={td}>{i.review_required ? <span className="font-semibold text-warn">Required</span> : 'No'}{i.frozen.is_frozen && <span className="block text-[12px] text-warn">frozen</span>}</td>
              <td className={td}>{i.pattern_label}</td>
              <td className={`${td} min-w-[200px]`}>{i.next_step.label}</td>
              <td className={td}>{i.crew_suggestion ? `${i.crew_suggestion.crew_id} · job ${i.crew_suggestion.job_no}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- evidence drawer ---------- */

function Panel({ icon, title, children, className = '' }: { icon: LucideIcon; title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 ${className}`}>
      <Heading icon={icon}>{title}</Heading>
      {children}
    </section>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-[13px] text-ink/55">{children}</p>

/** The brief's section 8 card, line for line, in monospace. */
function BriefCard({ item }: { item: QueueItem }) {
  const c = item.evidence_card
  const rows: [string, string][] = [['Pattern', c.pattern], ['Evidence', c.evidence], ['Impact', c.impact], ['Next step', c.next_step], ['Caveat', c.caveat]]
  return (
    <div className="rounded-2xl border border-ink/10 bg-panel p-4 font-mono text-[12.5px] leading-[1.7] text-ink/90" role="group" aria-label="Priority case card">
      <p className="font-bold tracking-[0.02em]">{c.header}</p>
      {rows.map(([k, v]) => (
        <p key={k} className="break-words">
          <span className="font-semibold text-accent">{k}:</span> {v}
        </p>
      ))}
    </div>
  )
}

function PolicyTrace({ item, fallback }: { item: QueueItem; fallback: boolean }) {
  if (fallback) return <Empty>Fusion did not run, so no policy rule was applied: the fallback ranker ordered this item from work orders and raw report counts.</Empty>
  if (!item.rules_fired.length) return <Empty>No policy rule fired: the roles' readings were used as they came.</Empty>
  return (
    <ol className="space-y-2.5">
      {item.rules_fired.map((r, n) => (
        <li key={`${r.id}-${n}`} className="rounded-xl border border-ink/10 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="grid size-5 place-items-center rounded-full bg-ink/[0.07] font-mono text-[10.5px] font-semibold" title="Firing order">{n + 1}</span>
            <span className="rounded-md bg-accent/12 px-1.5 py-0.5 font-mono text-[11.5px] font-bold text-accent">{r.id}</span>
            <span className="font-mono text-[12px] font-semibold">{r.name}</span>
          </div>
          <p className="mt-1.5 text-[13px] font-semibold text-ink/90">{r.effect}</p>
          <p className="mt-0.5 text-[12.5px] text-ink/65">{r.detail}</p>
        </li>
      ))}
    </ol>
  )
}

function Alternatives({ item }: { item: QueueItem }) {
  if (!item.hypotheses.length) return <Empty>No causes were weighed: without the temporal model the fallback ranker cannot tell a leak from a demand rise or a data artifact.</Empty>
  return (
    <ul className="space-y-2" aria-label="Hypotheses and their weights">
      {item.hypotheses.map((h, i) => (
        <li key={h.key} className="grid grid-cols-[minmax(0,1fr)_44px] items-center gap-x-3 gap-y-1 text-[12.5px] sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.4fr)_44px]">
          <span className={`${i === 0 ? 'font-semibold text-ink' : 'text-ink/75'}`}>
            {h.label}
            {i === 0 && <span className="ml-1.5 font-mono text-[10px] tracking-wide text-accent uppercase">leading</span>}
          </span>
          <span className="order-last col-span-2 h-2 overflow-hidden rounded-full bg-ink/[0.08] sm:order-none sm:col-span-1">
            <span className="block h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: pct(h.weight), opacity: i === 0 ? 1 : 0.4 }} />
          </span>
          <span className="text-right font-mono font-semibold tabular-nums">{f2(h.weight)}</span>
        </li>
      ))}
    </ul>
  )
}

function FactorTable({ item, fallback }: { item: QueueItem; fallback: boolean }) {
  const rows: Factor[] = FACTOR_ORDER.flatMap((k) => item.factors.filter((f) => f.key === k))
  return (
    <div>
      <ul className="space-y-2.5">
        {rows.map((f) => (
          <li key={f.key} className="grid grid-cols-[10px_minmax(0,1fr)] gap-x-2.5">
            <span className="mt-1.5 size-2.5 rounded-sm" style={{ background: FACTOR_COLOR[f.key] }} />
            <div className="min-w-0">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
                <span className="font-semibold">{f.label}</span>
                <span className="font-mono text-[12px] text-ink/75 tabular-nums">
                  {f2(f.weight)} × {f2(f.value)} = <span className="font-bold text-ink">{f2(f.contribution)}</span>
                </span>
              </p>
              <p className="text-[12.5px] leading-snug text-ink/65">{f.why}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3 border-t border-ink/10 pt-2.5 font-mono text-[12px] text-ink/75">
        {fallback ? (
          <>
            Σ = <span className="font-bold text-ink">{f2(item.priority)}</span>; the fallback ranker applies no confidence damper
          </>
        ) : (
          <>
            Σ = {f2(item.priority_raw)} raw → <span className="font-bold text-ink">{f2(item.priority)}</span> after the confidence damper (confidence {f2(item.confidence)})
          </>
        )}
      </p>
    </div>
  )
}

function RoleReadings({ item }: { item: QueueItem }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {ROLE_ORDER.map((r) => {
        const x = item.roles[r]
        const Icon = ROLE_ICON[r]
        const st = x.status === 'ok' ? 'ok' : x.status === 'degraded' ? 'warn' : 'crit'
        return (
          <div key={r} className="min-w-0 rounded-xl border border-ink/10 p-3" style={tone(ROLE_TONE[r])}>
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-2 text-[13px] font-semibold">
                <span className="chip-icon size-7">
                  <Icon className="size-3.5" />
                </span>
                {ROLE_TITLE[r]}
              </p>
              {x.status !== 'ok' && <Pill color={`var(--color-${st})`}>{x.status}</Pill>}
            </div>
            <p className="mt-2 inline-block rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold" style={{ color: 'var(--color-ink)', background: 'color-mix(in srgb, var(--tone) 14%, transparent)' }}>
              {human(x.finding)}
            </p>
            <div className="mt-2 grid grid-cols-2 gap-3 text-[11.5px] text-ink/60">
              {(['score', 'confidence'] as const).map((k) => (
                <div key={k}>
                  <div className="flex justify-between">
                    <span>{k}</span>
                    <span className="font-mono font-semibold text-ink/85 tabular-nums">{f2(x[k])}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
                    <div className="h-full rounded-full" style={{ width: pct(x[k]), background: 'var(--tone)' }} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[12.5px] leading-snug text-ink/75">{x.summary}</p>
          </div>
        )
      })}
    </div>
  )
}

/** The crew suggestion for one DMA, or the plain reason there is none. */
function CrewBlock({ item, plan }: { item: QueueItem; plan: CrewPlan }) {
  const s = item.crew_suggestion
  const unassigned = plan.unassigned.find((u) => u.dma_id === item.dma_id)
  const excluded = plan.excluded.find((u) => u.dma_id === item.dma_id)
  if (s)
    return (
      <div className="rounded-xl border border-ink/10 p-3" style={tone('ops')}>
        <p className="flex items-center gap-2 text-[14px] font-semibold">
          <span className="chip-icon size-8">
            <HardHat className="size-4" />
          </span>
          {s.crew_name} <span className="font-mono text-[12px] font-medium text-ink/55">{s.crew_id} · job {s.job_no}</span>
        </p>
        <p className="mt-2 text-[13px] text-ink/75">{s.reason}</p>
        <p className="mt-2 text-[12px] text-ink/55">{plan.note}</p>
      </div>
    )
  return (
    <div className="rounded-xl border border-dashed border-ink/20 p-3 text-[13px] text-ink/75">
      <p className="font-semibold">No crew suggested</p>
      <p className="mt-1">
        {unassigned
          ? `Needs ${CREW_LABEL[unassigned.needs] ?? human(unassigned.needs)}: ${unassigned.reason}`
          : excluded
            ? excluded.reason
            : item.next_step.crew_type
              ? 'The crew optimizer did not assign this DMA.'
              : `The next step (${item.next_step.label.toLowerCase()}) does not need a crew.`}
      </p>
    </div>
  )
}

function Drawer({ item, queue }: { item: QueueItem; queue: Queue }) {
  const fallback = queue.ranker === 'fallback'
  const pill = (
    <div className="flex flex-wrap items-center gap-1.5">
      <ConfidencePill item={item} />
      <ReviewBadge item={item} />
    </div>
  )
  return (
    <section id="evidence" aria-label={`Evidence for ${item.dma_id}`} className="card rounded-3xl p-5 md:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink/10 pb-4">
        <div className="min-w-0">
          <p className="label">Evidence drawer</p>
          <h2 className="mt-1 text-[22px] leading-tight font-semibold tracking-[-0.02em]">
            #{item.rank} · {item.dma_id} <span className="font-normal text-ink/55">{item.name}</span>
          </h2>
        </div>
        {pill}
      </div>

      {(item.review_required || item.frozen.is_frozen) && (
        <div className="mt-4 space-y-1.5 rounded-xl px-3.5 py-3 text-[13px]" style={{ background: 'color-mix(in srgb, var(--color-warn) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--color-warn) 30%, transparent)' }}>
          {item.review_required && (
            <p>
              <span className="font-semibold">A person reviews this before anyone acts on it.</span> {item.review_reasons.length ? `Why: ${item.review_reasons.join('; ')}.` : ''}
            </p>
          )}
          {item.frozen.is_frozen && (
            <p>
              <Frozen item={item} />
              {item.frozen.reason ? ` — ${item.frozen.reason}` : ''}
            </p>
          )}
        </div>
      )}
      {/* the roles' notes on their inputs: informational, so neutral, and not to be confused with the card's feed caveat */}
      {item.caveats.length > 0 && (
        <div className="mt-4 rounded-xl border border-ink/10 px-3.5 py-3 text-[13px]">
          <p className="font-semibold">Notes on the inputs</p>
          <ul className="mt-1 list-disc space-y-1 pl-4 text-ink/75">
            {item.caveats.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-5 grid gap-x-8 gap-y-7 md:grid-cols-2">
        <Panel icon={ScrollText} title="Priority case" className="md:col-span-2">
          <BriefCard item={item} />
        </Panel>
        <div className="md:col-span-2">
          <CaseActions key={item.dma_id} dmaId={item.dma_id} item={item} />
        </div>
        <div className="md:col-span-2">
          <ExplainPanel key={item.dma_id} dmaId={item.dma_id} />
        </div>
        <Panel icon={GitCompareArrows} title="Policy trace">
          <PolicyTrace item={item} fallback={fallback} />
        </Panel>
        <Panel icon={Scale} title="Alternatives considered">
          <Alternatives item={item} />
        </Panel>
        <Panel icon={TriangleAlert} title="Where signals disagree">
          {fallback && !item.disagreements.length ? (
            <Empty>Not assessed: fusion, which compares the roles, did not run.</Empty>
          ) : item.disagreements.length ? (
            <ul className="list-disc space-y-1.5 pl-4 text-[13px] text-ink/85 marker:text-warn">
              {item.disagreements.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : (
            <Empty>The roles do not contradict each other for this DMA.</Empty>
          )}
        </Panel>
        <Panel icon={UserCheck} title="What a human still decides">
          {item.human_decisions.length ? (
            <ul className="list-disc space-y-1.5 pl-4 text-[13px] text-ink/85 marker:text-accent">
              {item.human_decisions.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          ) : (
            <Empty>Nothing open.</Empty>
          )}
        </Panel>
        <Panel icon={Footprints} title="Factor breakdown">
          <FactorBar item={item} tall />
          <div className="mt-4">
            <FactorTable item={item} fallback={fallback} />
          </div>
        </Panel>
        <Panel icon={HardHat} title="Crew suggestion">
          <p className="mb-2 flex items-start gap-1.5 text-[13px] text-ink/80">
            <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-accent" />
            <span>
              <span className="font-semibold">{item.next_step.label}.</span> {item.next_step.why}
            </span>
          </p>
          <CrewBlock item={item} plan={queue.crew_plan} />
        </Panel>
        <Panel icon={Cpu} title="The four role readings" className="md:col-span-2">
          <RoleReadings item={item} />
          <p className="mt-3 text-[12.5px] text-ink/60">
            {fallback ? `Fusion policy ${queue.policy_version} did not run; the fallback ranker ordered the queue.` : `Fusion policy ${queue.policy_version} combined these.`} Each role's own evidence, charts and caveats:{' '}
            <Link to="/app/intelligence" className="font-semibold text-accent underline underline-offset-2">
              open the Intelligence page
            </Link>
            .
          </p>
        </Panel>
      </div>
    </section>
  )
}

/* ---------- crew strip ---------- */

const CREW_STATUS_TONE: Record<string, string> = { available: 'ok', busy: 'warn', off_shift: 'ink' }

function CrewStrip({ plan }: { plan: CrewPlan }) {
  return (
    <section id="crew-plan" aria-label="Crew plan" className="mt-10 scroll-mt-24">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="label">Crew plan</p>
          <h2 className="mt-1 text-[22px] font-semibold tracking-[-0.02em]">Who could go where</h2>
        </div>
        <p className="flex max-w-xl items-start gap-2 text-[13px] text-ink/70">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ok" />
          {plan.note}
        </p>
      </div>
      <p className="mt-1 font-mono text-[11px] text-ink/45">{plan.method}</p>

      <ul className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {plan.crews.map((c) => {
          const st = CREW_STATUS_TONE[c.status] ?? 'ink'
          const jobs = plan.assignments.filter((a) => a.crew_id === c.crew_id)
          return (
            <li key={c.crew_id} className={`card card-lift flex min-w-0 flex-col rounded-2xl p-4 ${c.on_shift ? '' : 'opacity-80'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-medium tracking-[0.08em] text-ink/55">{c.crew_id}</p>
                  <p className="text-[14.5px] leading-tight font-semibold">{c.crew_name}</p>
                </div>
                <Pill color={`var(--color-${st})`}>{human(c.status)}</Pill>
              </div>
              <p className="mt-2 text-[12.5px] text-ink/70">{CREW_LABEL[c.crew_type] ?? human(c.crew_type)}</p>
              <p className="mt-1 flex items-center gap-1.5 text-[12px] text-ink/60">
                <Clock3 className="size-3.5" />
                {c.on_shift ? 'On shift' : 'Off shift'}
                {c.shift_start && c.shift_end ? ` · ${utcStamp(c.shift_start).replace(' UTC', '')} to ${utcStamp(c.shift_end)}` : ''}
              </p>
              <div className="mt-3" aria-label={`${c.assigned} of ${c.capacity} jobs assigned`} role="img">
                <div className="flex gap-1">
                  {Array.from({ length: Math.max(c.capacity, 1) }, (_, n) => (
                    <span key={n} className="h-1.5 flex-1 rounded-full" style={{ background: n < c.assigned ? 'var(--color-accent)' : 'color-mix(in srgb, var(--color-ink) 12%, transparent)' }} />
                  ))}
                </div>
                <p className="mt-1 font-mono text-[11px] text-ink/60">
                  {c.assigned} of {c.capacity} jobs used
                </p>
              </div>
              {jobs.length > 0 ? (
                <ul className="mt-3 space-y-1.5 border-t border-ink/10 pt-3 text-[12.5px]">
                  {jobs.map((a) => (
                    <li key={a.dma_id} title={a.reason}>
                      <span className="font-semibold">Job {a.job_no}:</span> #{a.rank} <span className="font-mono">{shortId(a.dma_id)}</span>
                      <span className="block text-[11.5px] text-ink/55">{a.reason}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                // the optimizer only offers slots to available crews inside their shift window (crews.py)
                <p className="mt-3 border-t border-ink/10 pt-3 text-[12.5px] text-ink/55">
                  {c.status !== 'available' ? `Not offered jobs: ${human(c.status)}.` : !c.on_shift ? 'Not offered jobs: outside its shift at platform time.' : 'No job suggested.'}
                </p>
              )}
            </li>
          )
        })}
      </ul>

      <div className="mt-5 grid gap-5 md:grid-cols-2">
        <div className="card rounded-2xl p-4">
          <Heading icon={TriangleAlert}>Needs a crew, none left</Heading>
          {plan.unassigned.length ? (
            <ul className="space-y-2.5 text-[13px]">
              {plan.unassigned.map((u) => (
                <li key={u.dma_id}>
                  <p className="font-semibold">
                    #{u.rank} <span className="font-mono">{u.dma_id}</span> <span className="font-normal text-ink/60">needs {CREW_LABEL[u.needs] ?? human(u.needs)}</span>
                  </p>
                  <p className="text-ink/70">{u.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>Every item that needs a crew has one suggested.</Empty>
          )}
        </div>
        <div className="card rounded-2xl p-4">
          <Heading icon={ShieldAlert}>Held back from crew planning</Heading>
          {plan.excluded.length ? (
            <ul className="space-y-2.5 text-[13px]">
              {plan.excluded.map((u) => (
                <li key={u.dma_id}>
                  <p className="font-semibold font-mono">{u.dma_id}</p>
                  <p className="text-ink/70">{u.reason}</p>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>No item was held back.</Empty>
          )}
        </div>
      </div>
    </section>
  )
}

/* ---------- page ---------- */

function QueueSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading the queue">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card h-[168px] animate-pulse rounded-2xl" />
      ))}
    </div>
  )
}

export default function CommandCenter({ health }: { health: Health | null }) {
  const version = health?.ingest.state_version
  const { queue, error, refreshing } = useQueue(version)
  const dmas = useApi<Dma[]>('/api/dmas', version).data
  const [picked, setPicked] = useState<string | null>(null)
  const [view, setView] = useState<'cards' | 'table'>('cards')
  const drawer = useRef<HTMLDivElement>(null)

  const items = queue?.items ?? []
  const item = items.find((i) => i.dma_id === picked) ?? items[0]
  const stale = !!error && !!queue // the last data stays on screen, dimmed, while the API is unreachable
  const pick = (id: string) => {
    setPicked(id)
    // below lg the drawer sits under the map and the whole list: bring it into view, whichever of them was tapped
    if (window.matchMedia('(max-width: 1023px)').matches) drawer.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  const viewBtn = (v: typeof view, label: string, Icon: LucideIcon) => (
    <button type="button" aria-pressed={view === v} onClick={() => setView(v)} className={`flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors duration-200 ${view === v ? 'bg-surface text-ink shadow-sm' : 'text-ink/55 hover:text-ink'}`}>
      <Icon className="size-3.5" />
      {label}
    </button>
  )

  return (
    <div>
      <HeaderStrip queue={queue} refreshing={refreshing} stale={stale} />

      {error && !queue && (
        <div role="alert" className="card mb-6 rounded-2xl p-6" style={{ borderColor: 'color-mix(in srgb, var(--color-crit) 40%, transparent)' }}>
          <p className="flex items-center gap-2 text-[15px] font-semibold">
            <WifiOff className="size-4 text-crit" />
            The queue could not be loaded
          </p>
          <p className="mt-1.5 font-mono text-[12px] break-words text-ink/60">{error}</p>
          <p className="mt-2 text-[13px] text-ink/65">The page retries every 5 seconds. Nothing is shown in place of the queue: no value is guessed.</p>
        </div>
      )}
      {stale && (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-xl px-3.5 py-2.5 text-[13px]" style={{ background: 'color-mix(in srgb, var(--color-warn) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--color-warn) 30%, transparent)' }}>
          <WifiOff className="size-4 shrink-0 text-warn" />
          The API did not answer, so this is the last queue received (computed for platform time {queue?.clock.local}). It may be out of date.
        </p>
      )}

      <div className={`transition-opacity duration-300 ${refreshing || stale ? 'opacity-70' : ''}`}>
        {queue && <DegradedBanner queue={queue} />}

        {!queue ? (
          error ? null : <QueueSkeleton />
        ) : view === 'table' ? (
          <div className="space-y-6">
            <div className="flex items-center justify-between gap-3">
              <FactorLegend queue={queue} />
              <div className="flex shrink-0 rounded-lg border border-ink/10 bg-ink/[0.03] p-0.5" role="group" aria-label="Queue view">
                {viewBtn('cards', 'Cards', LayoutList)}
                {viewBtn('table', 'Table', Table2)}
              </div>
            </div>
            <QueueTable queue={queue} selected={item?.dma_id ?? ''} onPick={pick} />
            <Suspense fallback={<div className="card h-[300px] rounded-3xl" />}>
              <QueueMap items={items} dmas={dmas} selected={item?.dma_id ?? null} onSelect={pick} className="h-[300px] sm:h-[420px]" />
            </Suspense>
            {item && (
              <div ref={drawer} className="scroll-mt-24">
                <Drawer item={item} queue={queue} />
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,26.5rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,29rem)_minmax(0,1fr)]">
            <div className="order-2 lg:sticky lg:top-20 lg:order-none lg:row-span-2 lg:-m-1.5 lg:max-h-[calc(100dvh-6.5rem)] lg:overflow-y-auto lg:p-1.5">
              {/* the padding (cancelled by the negative margin) leaves room for the focus outline inside the scroller */}
              <div className="mb-3 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="label mb-2">Ranked queue · investigate first</p>
                  <FactorLegend queue={queue} />
                </div>
                <div className="flex shrink-0 rounded-lg border border-ink/10 bg-ink/[0.03] p-0.5" role="group" aria-label="Queue view">
                  {viewBtn('cards', 'Cards', LayoutList)}
                  {viewBtn('table', 'Table', Table2)}
                </div>
              </div>
              <ol className="space-y-3 pb-1" aria-label="Ranked queue">
                {items.map((i) => (
                  <QueueCard key={i.dma_id} item={i} selected={i.dma_id === item?.dma_id} onPick={() => pick(i.dma_id)} />
                ))}
              </ol>
            </div>
            <div className="order-1 lg:order-none">
              <Suspense fallback={<div className="card h-[280px] rounded-3xl lg:h-[500px]" />}>
                <QueueMap items={items} dmas={dmas} selected={item?.dma_id ?? null} onSelect={pick} className="h-[280px] sm:h-[380px] lg:h-[500px]" />
              </Suspense>
            </div>
            {item && (
              <div ref={drawer} className="order-3 scroll-mt-24 lg:order-none">
                <Drawer item={item} queue={queue} />
              </div>
            )}
          </div>
        )}

        {queue && <CrewStrip plan={queue.crew_plan} />}
      </div>
    </div>
  )
}
