import {
  Activity, ArrowDown, ArrowRight, ChartLine, CheckCircle2, Clock3, Cpu, Droplets, Footprints, Gauge, GitCompareArrows, HardHat, Info, LayoutList, ListOrdered, MapPin, MessagesSquare, Scale, ShieldAlert, ShieldCheck, Snowflake, Table2, TriangleAlert, UserCheck, Users, WifiOff, type LucideIcon,
} from 'lucide-react'
import { motion } from 'motion/react'
import { lazy, Suspense, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { EASE, Link, tone, useQueryParam, type Health } from '../shared'
import { useApi, type Dma } from './api'
import CaseActions from './CaseActions'
import { ExplainPanel } from './ExplainPanel'
import {
  BAND_COLOR, BAND_LABEL, CREW_LABEL, f2, FACTOR_COLOR, FACTOR_ORDER, human, PATTERN_TONE, ROLE_ORDER, ROLE_TITLE, ROLE_TONE, shortId, useQueue, utcStamp,
  type CrewPlan as CrewPlanData, type Factor, type Queue, type QueueItem, type RoleName,
} from './queue'
import { AnimatedNumber, Badge, Button, ErrorNote, PageHeader, Panel, Segmented, Skeleton, StatTile } from './ui'

const QueueMap = lazy(() => import('./QueueMap'))

const ROLE_ICON: Record<RoleName, LucideIcon> = { temporal: Activity, hydraulic: Gauge, reports: MessagesSquare, impact: Scale }
const pct = (x: number) => `${x * 100}%` // unrounded, so a stack of contributions ends exactly at the raw priority
const mix = (c: string, p: number) => `color-mix(in srgb, ${c} ${p}%, transparent)`

type Tab = 'ranking' | 'signals' | 'roles' | 'brief'
const TABS: Tab[] = ['ranking', 'signals', 'roles', 'brief']

/* ---------- small pieces ---------- */

/** Confidence band with its number: the text carries the meaning, the colour only repeats it. */
function ConfidenceChip({ item }: { item: QueueItem }) {
  const c = BAND_COLOR[item.confidence_band]
  return (
    <span data-tip={`Confidence ${f2(item.confidence)}. High is 0.75 or more, medium 0.50 or more, low below that.`} className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold whitespace-nowrap" style={{ background: mix(c, 14), border: `1px solid ${mix(c, 40)}` }}>
      <span className="size-2 rounded-full" style={{ background: c }} />
      {BAND_LABEL[item.confidence_band]} confidence <span className="font-mono">{f2(item.confidence)}</span>
    </span>
  )
}

const ReviewBadge = ({ item }: { item: QueueItem }) =>
  item.review_required ? (
    <Badge tone="warn" icon={ShieldAlert} tip={item.review_reasons.join('; ') || 'A person must look at this before it is acted on'}>
      Review required
    </Badge>
  ) : null

const FrozenBadge = ({ item }: { item: QueueItem }) =>
  item.frozen.is_frozen ? (
    <Badge tone="warn" icon={Snowflake} tip={item.frozen.reason ?? undefined}>
      Rank frozen{item.frozen.since ? ` since ${utcStamp(item.frozen.since)}` : ''}
    </Badge>
  ) : null

/** Pattern as plain text with its risk colour: long labels wrap instead of overflowing a chip. */
function PatternLine({ item }: { item: QueueItem }) {
  const t = PATTERN_TONE[item.pattern] ?? 'ink'
  return (
    <p className="flex items-start gap-2 text-[13.5px] leading-snug font-medium" title={`Leading hypothesis: ${human(item.pattern)}`}>
      <span className="mt-[5px] size-2.5 shrink-0 rounded-sm" style={{ background: `var(--color-${t})` }} />
      <span className="min-w-0">{item.pattern_label}</span>
    </p>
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
    <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12.5px] text-ink/70 sm:flex sm:flex-wrap" role="group" aria-label="Priority factors">
      {FACTOR_ORDER.map((k) => (
        <span key={k} className="flex items-baseline gap-1.5">
          <span className="size-2.5 shrink-0 self-center rounded-sm" style={{ background: FACTOR_COLOR[k] }} />
          <span>
            {labels.get(k) ?? human(k)} <span className="font-mono whitespace-nowrap text-ink/60">×{f2(queue.weights[k])}</span>
          </span>
        </span>
      ))}
      <span className="col-span-2 flex items-center gap-1.5">
        <span className="h-3.5 w-0.5 rounded-full bg-ink" />
        {queue.ranker === 'fallback' ? 'final priority (no damper in fallback)' : 'final priority, after the confidence damper'}
      </span>
    </div>
  )
}

/** Sub-heading inside a panel or tab. */
function H3({ icon: Icon, t = 'accent', children }: { icon: LucideIcon; t?: string; children: ReactNode }) {
  return (
    <h3 className="mb-3 flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
      <Icon className="size-4 shrink-0" style={{ color: `var(--color-${t})` }} />
      {children}
    </h3>
  )
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-[13.5px] leading-relaxed text-ink/60">{children}</p>

const NAV_LINK = 'inline-flex h-6 items-center rounded-full border border-ink/12 px-2.5 text-[12px] font-semibold text-ink/70 transition-colors duration-200 hover:border-accent/45 hover:text-ink'

/* ---------- banners ---------- */

function DegradedBanner({ queue }: { queue: Queue }) {
  const d = queue.degraded
  if (!d.active) return null
  const critical = d.roles_down.length > 0 || queue.ranker === 'fallback'
  const color = critical ? 'var(--color-crit)' : 'var(--color-warn)'
  const Icon = d.roles_down.length ? TriangleAlert : WifiOff
  return (
    <section role="alert" aria-label="Degraded mode" className="mb-6 rounded-3xl p-5" style={{ background: `color-mix(in srgb, ${color} 8%, var(--color-surface))`, border: `1px solid ${mix(color, 40)}` }}>
      <div className="flex items-start gap-3.5">
        <span className="chip-icon size-10 shrink-0" style={{ ['--tone' as string]: color }}>
          <Icon className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[17px] font-semibold tracking-[-0.01em]">
            {queue.ranker === 'fallback' ? 'Degraded mode: fallback ranker in use' : d.roles_down.length ? 'Degraded mode: an intelligence role is down' : 'Degraded mode: some inputs are stale or delayed'}
          </h2>
          <ul className="mt-2 space-y-1 text-[14px] text-ink/80">
            {d.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
            {queue.ranker === 'fallback' && <li>Ranking from work-order urgency and report counts only.</li>}
          </ul>
          {(d.roles_down.length > 0 || d.stale_feeds.length > 0) && (
            <ul className="mt-3 space-y-1.5 text-[13.5px]">
              {d.roles_down.map((r) => (
                <li key={r} className="flex items-center gap-2">
                  <Badge tone="crit" icon={TriangleAlert}>
                    {r} role down
                  </Badge>
                </li>
              ))}
              {d.stale_feeds.map((s) => (
                <li key={s.sensor_id} className="flex items-start gap-2" title={`${s.sensor_id} on ${s.dma_id}`}>
                  <WifiOff className="mt-0.5 size-4 shrink-0 text-warn" />
                  <span>
                    <span className="font-mono font-semibold">{shortId(s.dma_id)}</span> pressure feed {s.feed_status}
                    {s.last_live_at ? `, last live ${utcStamp(s.last_live_at)}` : ', never live'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  )
}

/* ---------- ranked queue ---------- */

function QueueCard({ item, selected, onPick }: { item: QueueItem; selected: boolean; onPick: () => void }) {
  return (
    <motion.li layout="position" transition={{ duration: 0.4, ease: EASE }}>
      <button
        type="button"
        data-dma={item.dma_id}
        onClick={onPick}
        aria-pressed={selected}
        className={`card relative block w-full rounded-2xl p-4 text-left transition-[border-color,box-shadow,background-color] duration-200 hover:border-accent/40 ${selected ? 'card-on' : ''}`}
        style={selected ? { background: 'color-mix(in srgb, var(--color-accent) 5%, var(--color-surface))' } : undefined}
      >
        {selected && <motion.span layoutId="queue-selected" transition={{ duration: 0.3, ease: EASE }} className="bg-brand absolute inset-y-3 left-0 w-1 rounded-r-full" />}
        <div className="flex items-start gap-3">
          <span className="bg-brand grid size-10 shrink-0 place-items-center rounded-xl font-display text-[19px] leading-none font-bold" aria-label={`Rank ${item.rank}`}>
            {item.rank}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-mono text-[12px] font-medium tracking-[0.06em] text-ink/60">{item.dma_id}</p>
                <p className="truncate text-[15.5px] leading-tight font-semibold tracking-[-0.01em]">{item.name}</p>
              </div>
              <div className="shrink-0 text-right" title={`Final priority ${f2(item.priority)} (sum of contributions ${f2(item.priority_raw)})`}>
                <p className="font-display text-[24px] leading-none font-bold tracking-[-0.02em]">
                  <AnimatedNumber value={item.priority} format={f2} />
                </p>
                <p className="mt-1 font-mono text-[11.5px] tracking-[0.08em] text-ink/60 uppercase">priority</p>
              </div>
            </div>
            <div className="mt-3">
              <PatternLine item={item} />
            </div>
            <div className="mt-2.5">
              <FactorBar item={item} />
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <ConfidenceChip item={item} />
              <ReviewBadge item={item} />
              <FrozenBadge item={item} />
            </div>
            <div className="mt-3 space-y-1.5 border-t border-ink/[0.08] pt-3 text-[13.5px] leading-snug text-ink/80">
              <p className="flex items-start gap-2">
                <ArrowRight className="mt-0.5 size-3.5 shrink-0 text-accent" />
                <span>{item.next_step.label}</span>
              </p>
              {item.crew_suggestion && (
                <p className="flex items-start gap-2" style={tone('ops')}>
                  <HardHat className="mt-0.5 size-3.5 shrink-0 text-ops" />
                  <span>
                    <span className="font-semibold">{item.crew_suggestion.crew_id}</span>, job {item.crew_suggestion.job_no}
                  </span>
                </p>
              )}
            </div>
          </div>
        </div>
      </button>
    </motion.li>
  )
}

function QueueTable({ queue, selected, onPick }: { queue: Queue; selected: string; onPick: (id: string) => void }) {
  const th = 'px-3 py-2.5 text-left font-mono text-[11.5px] font-medium tracking-[0.08em] whitespace-nowrap text-ink/60 uppercase'
  const td = 'px-3 py-3 align-top text-[13.5px]'
  return (
    <div className="card scroll-thin overflow-x-auto rounded-3xl">
      <table className="w-full min-w-[1000px] border-collapse">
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
            <tr key={i.dma_id} className={`border-b border-ink/[0.06] transition-colors duration-200 last:border-0 ${i.dma_id === selected ? 'bg-accent/[0.08]' : 'hover:bg-ink/[0.03]'}`}>
              <td className={`${td} font-display text-[17px] font-bold`}>{i.rank}</td>
              <td className={td}>
                <button type="button" onClick={() => onPick(i.dma_id)} aria-pressed={i.dma_id === selected} className="min-h-8 text-left font-semibold underline-offset-2 hover:underline">
                  <span className="block font-mono text-[12px] text-ink/60">{i.dma_id}</span>
                  {i.name}
                </button>
              </td>
              <td className={`${td} font-mono font-semibold tabular-nums`}>{f2(i.priority)}</td>
              {FACTOR_ORDER.map((k) => (
                <td key={k} className={`${td} font-mono tabular-nums`}>{f2(i.factors.find((f) => f.key === k)?.contribution ?? 0)}</td>
              ))}
              <td className={td}>{BAND_LABEL[i.confidence_band]} <span className="font-mono">{f2(i.confidence)}</span></td>
              <td className={td}>{i.review_required ? <span className="font-semibold text-warn">Required</span> : 'No'}{i.frozen.is_frozen && <span className="block text-[12.5px] text-warn">frozen</span>}</td>
              <td className={td}>{i.pattern_label}</td>
              <td className={`${td} min-w-[220px]`}>{i.next_step.label}</td>
              <td className={td}>{i.crew_suggestion ? `${i.crew_suggestion.crew_id}, job ${i.crew_suggestion.job_no}` : 'none'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/* ---------- evidence drawer ---------- */

function PolicyTrace({ item, fallback }: { item: QueueItem; fallback: boolean }) {
  if (fallback) return <Empty>The fallback ranker is in use, so no policy rule was applied: it ordered this item from work orders and raw report counts.</Empty>
  if (!item.rules_fired.length) return <Empty>No policy rule fired: the role readings were used as they came.</Empty>
  return (
    <ol className="space-y-2.5">
      {item.rules_fired.map((r, n) => (
        <li key={`${r.id}-${n}`} className="rounded-2xl border border-ink/10 p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="grid size-5 place-items-center rounded-full bg-ink/[0.07] font-mono text-[11.5px] font-semibold" title="Firing order">{n + 1}</span>
            <span className="rounded-md bg-accent/12 px-1.5 py-0.5 font-mono text-[12px] font-bold text-accent">{r.id}</span>
            <span className="font-mono text-[12.5px] font-semibold">{r.name}</span>
          </div>
          <p className="mt-2 text-[14px] font-semibold text-ink/90">{r.effect}</p>
          <p className="mt-0.5 text-[13.5px] text-ink/65">{r.detail}</p>
        </li>
      ))}
    </ol>
  )
}

function Alternatives({ item }: { item: QueueItem }) {
  if (!item.hypotheses.length) return <Empty>No causes were weighed: without the temporal model the fallback ranker cannot tell a leak from a demand rise or a data artifact.</Empty>
  return (
    <ul className="space-y-2.5" aria-label="Hypotheses and their weights">
      {item.hypotheses.map((h, i) => (
        <li key={h.key} className="grid grid-cols-[minmax(0,1fr)_44px] items-center gap-x-3 gap-y-1 text-[13.5px]">
          <span className={i === 0 ? 'font-semibold text-ink' : 'text-ink/75'}>
            {h.label}
            {i === 0 && <span className="ml-1.5 font-mono text-[11.5px] tracking-wide text-accent uppercase">leading</span>}
          </span>
          <span className="text-right font-mono font-semibold tabular-nums">{f2(h.weight)}</span>
          <span className="col-span-2 h-2 overflow-hidden rounded-full bg-ink/[0.08]">
            <span className="block h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: pct(h.weight), opacity: i === 0 ? 1 : 0.4 }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

function FactorTable({ item, fallback }: { item: QueueItem; fallback: boolean }) {
  const rows: Factor[] = FACTOR_ORDER.flatMap((k) => item.factors.filter((f) => f.key === k))
  return (
    <div>
      <FactorBar item={item} tall />
      <ul className="mt-4 space-y-3">
        {rows.map((f) => (
          <li key={f.key} className="grid grid-cols-[10px_minmax(0,1fr)] gap-x-2.5">
            <span className="mt-1.5 size-2.5 rounded-sm" style={{ background: FACTOR_COLOR[f.key] }} />
            <div className="min-w-0">
              <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-[14px]">
                <span className="font-semibold">{f.label}</span>
                <span className="font-mono text-[12.5px] text-ink/75 tabular-nums">
                  {f2(f.weight)} × {f2(f.value)} = <span className="font-bold text-ink">{f2(f.contribution)}</span>
                </span>
              </p>
              <p className="text-[13.5px] leading-snug text-ink/65">{f.why}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-3.5 border-t border-ink/10 pt-3 font-mono text-[12.5px] text-ink/75">
        {fallback ? (
          <>
            Sum <span className="font-bold text-ink">{f2(item.priority)}</span>. The fallback ranker applies no confidence damper.
          </>
        ) : (
          <>
            Sum {f2(item.priority_raw)} raw, <span className="font-bold text-ink">{f2(item.priority)}</span> after the confidence damper (confidence {f2(item.confidence)})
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
        return (
          <div key={r} className="min-w-0 rounded-2xl border border-ink/10 p-4" style={tone(ROLE_TONE[r])}>
            <div className="flex items-center justify-between gap-2">
              <p className="flex items-center gap-2.5 text-[14px] font-semibold">
                <span className="chip-icon size-8">
                  <Icon className="size-4" />
                </span>
                {ROLE_TITLE[r]}
              </p>
              {x.status !== 'ok' && <Badge tone={x.status === 'degraded' ? 'warn' : 'crit'}>{x.status}</Badge>}
            </div>
            <p className="mt-3 inline-block rounded-md px-2 py-0.5 font-mono text-[12px] font-semibold" style={{ background: mix('var(--tone)', 14) }}>
              {human(x.finding)}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-4 text-[12.5px] text-ink/65">
              {(['score', 'confidence'] as const).map((k) => (
                <div key={k}>
                  <div className="flex justify-between">
                    <span>{k}</span>
                    <span className="font-mono font-semibold text-ink/85 tabular-nums">{f2(x[k])}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
                    <div className="h-full rounded-full transition-[width] duration-500" style={{ width: pct(x[k]), background: 'var(--tone)' }} />
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[13.5px] leading-snug text-ink/75">{x.summary}</p>
          </div>
        )
      })}
    </div>
  )
}

/** The crew suggestion for one DMA, or the plain reason there is none. */
function CrewBlock({ item, plan }: { item: QueueItem; plan: CrewPlanData }) {
  const s = item.crew_suggestion
  const unassigned = plan.unassigned.find((u) => u.dma_id === item.dma_id)
  const excluded = plan.excluded.find((u) => u.dma_id === item.dma_id)
  if (s)
    return (
      <div className="rounded-2xl border border-ink/10 p-4" style={tone('ops')}>
        <p className="flex items-center gap-3 text-[15px] font-semibold">
          <span className="chip-icon size-9 shrink-0">
            <HardHat className="size-4" />
          </span>
          <span className="min-w-0">
            {s.crew_name}
            <span className="block font-mono text-[12px] font-medium text-ink/60">
              {s.crew_id}, job {s.job_no}
            </span>
          </span>
        </p>
        <p className="mt-3 text-[13.5px] leading-snug text-ink/75">{s.reason}</p>
        <p className="mt-2 text-[13px] text-ink/60">{plan.note}</p>
      </div>
    )
  return (
    <div className="rounded-2xl border border-dashed border-ink/20 p-4 text-[13.5px] text-ink/75">
      <p className="font-semibold">No crew suggested</p>
      <p className="mt-1 leading-snug">
        {unassigned
          ? `Needs ${CREW_LABEL[unassigned.needs] ?? human(unassigned.needs)}: ${unassigned.reason}`
          : excluded
            ? excluded.reason
            : item.next_step.crew_type
              ? 'The crew plan did not assign this DMA.'
              : `The next step (${item.next_step.label.toLowerCase()}) does not need a crew.`}
      </p>
    </div>
  )
}

function Drawer({ item, queue, tab, setTab, onBack }: { item: QueueItem; queue: Queue; tab: Tab; setTab: (t: Tab) => void; onBack: () => void }) {
  const fallback = queue.ranker === 'fallback'
  const c = item.evidence_card
  const rows: [LucideIcon, string, string, string][] = [
    [Activity, 'Pattern', c.pattern, 'accent'],
    [ChartLine, 'Evidence', c.evidence, 'accent'],
    [MapPin, 'Impact', c.impact, 'ops'],
    [Footprints, 'Next step', c.next_step, 'accent'],
    [Info, 'Caveat', c.caveat, 'accent'],
  ]
  const nSignals = item.disagreements.length + item.caveats.length
  const band = BAND_COLOR[item.confidence_band]
  return (
    <Panel
      id="evidence"
      icon={Droplets}
      title={
        <>
          Rank {item.rank} <span className="font-mono text-[16px] tracking-normal">{item.dma_id}</span>
        </>
      }
      sub={item.name}
      right={
        <>
          <Button size="sm" variant="ghost" icon={ArrowDown} onClick={onBack} className="[&>svg]:rotate-180 lg:hidden">
            Back to queue
          </Button>
          <div className="min-w-[8.5rem] text-right" aria-label={`Confidence ${f2(item.confidence)}, ${BAND_LABEL[item.confidence_band].toLowerCase()}`}>
            <p className="label">Confidence</p>
            <p className="font-display text-[28px] leading-tight font-semibold tracking-[-0.02em]">
              <AnimatedNumber value={item.confidence} format={f2} />
              <span className="ml-1.5 text-[14px] font-medium text-ink/65">{BAND_LABEL[item.confidence_band].toLowerCase()}</span>
            </p>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink/[0.08]">
              <div className="h-full rounded-full transition-[width] duration-500" style={{ width: pct(item.confidence), background: band }} />
            </div>
            <p className="mt-1.5 text-[13px] text-ink/65">
              priority <span className="font-mono font-semibold text-ink">{f2(item.priority)}</span>
            </p>
          </div>
        </>
      }
    >
      {(item.review_required || item.frozen.is_frozen) && (
        <div className="mb-5 space-y-1.5 rounded-2xl px-4 py-3 text-[14px]" style={{ background: mix('var(--color-warn)', 10), border: `1px solid ${mix('var(--color-warn)', 30)}` }}>
          {item.review_required && (
            <p className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warn" />
              <span>
                <span className="font-semibold">A person reviews this before anyone acts on it.</span> {item.review_reasons.length ? `Why: ${item.review_reasons.join('; ')}.` : ''}
              </span>
            </p>
          )}
          {item.frozen.is_frozen && (
            <p className="flex items-start gap-2">
              <Snowflake className="mt-0.5 size-4 shrink-0 text-warn" />
              <span>
                <span className="font-semibold">Rank frozen{item.frozen.since ? ` since ${utcStamp(item.frozen.since)}` : ''}.</span> {item.frozen.reason ?? ''}
              </span>
            </p>
          )}
        </div>
      )}

      <dl aria-label={c.header}>
        {rows.map(([Icon, k, v, t]) => (
          <div key={k} className="grid grid-cols-1 gap-x-4 gap-y-1 border-b border-ink/[0.07] py-3 last:border-0 sm:grid-cols-[128px_1fr]">
            <dt className="flex items-center gap-2 font-mono text-[11.5px] font-medium tracking-[0.08em] text-ink/60 uppercase">
              <Icon className="size-3.5" style={{ color: `var(--color-${t})` }} />
              {k}
            </dt>
            <dd className="text-[15px] leading-snug text-ink/90">
              {v}
              {k === 'Next step' && <span className="mt-1 block text-[13.5px] text-ink/65">{item.next_step.why}</span>}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <div>
          <H3 icon={HardHat} t="ops">
            Who could go
          </H3>
          <CrewBlock item={item} plan={queue.crew_plan} />
        </div>
        <div className="min-w-0">
          <CaseActions key={item.dma_id} dmaId={item.dma_id} item={item} />
        </div>
      </div>

      <div className="mt-8 border-t border-ink/10 pt-6">
        <div className="scroll-thin overflow-x-auto pb-1">
          <Segmented
            label="Evidence detail"
            value={tab}
            onChange={setTab}
            className="min-w-max"
            options={[
              { value: 'ranking', label: 'Ranking' },
              { value: 'signals', label: nSignals ? `Signals (${nSignals})` : 'Signals' },
              { value: 'roles', label: 'Role readings', tip: 'What each of the four roles read for this DMA' },
              { value: 'brief', label: 'Brief' },
            ]}
          />
        </div>

        <div className="mt-5" hidden={tab !== 'ranking'}>
          <div className="grid gap-x-8 gap-y-7 md:grid-cols-2">
            <section className="min-w-0">
              <H3 icon={Scale}>Factor breakdown</H3>
              <FactorTable item={item} fallback={fallback} />
            </section>
            <div className="min-w-0 space-y-7">
              <section>
                <H3 icon={GitCompareArrows}>Alternatives considered</H3>
                <Alternatives item={item} />
              </section>
              <section>
                <H3 icon={ListOrdered}>Policy trace</H3>
                <PolicyTrace item={item} fallback={fallback} />
              </section>
            </div>
          </div>
        </div>

        <div className="mt-5" hidden={tab !== 'signals'}>
          <div className="grid gap-x-8 gap-y-7 md:grid-cols-2">
            <section className="min-w-0">
              <H3 icon={TriangleAlert} t="warn">
                Where signals disagree
              </H3>
              {fallback && !item.disagreements.length ? (
                <Empty>Not assessed: the comparison between roles did not run.</Empty>
              ) : item.disagreements.length ? (
                <ul className="list-disc space-y-1.5 pl-4 text-[14px] text-ink/85 marker:text-warn">
                  {item.disagreements.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              ) : (
                <Empty>The roles do not contradict each other for this DMA.</Empty>
              )}
            </section>
            <section className="min-w-0">
              <H3 icon={UserCheck}>What a human still decides</H3>
              {item.human_decisions.length ? (
                <ul className="list-disc space-y-1.5 pl-4 text-[14px] text-ink/85 marker:text-accent">
                  {item.human_decisions.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              ) : (
                <Empty>Nothing open.</Empty>
              )}
            </section>
            {/* the roles' notes on their inputs: informational, and separate from the card's feed caveat */}
            {item.caveats.length > 0 && (
              <section className="min-w-0 md:col-span-2">
                <H3 icon={Info}>Notes on the inputs</H3>
                <ul className="list-disc space-y-1.5 pl-4 text-[14px] text-ink/80">
                  {item.caveats.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </div>

        <div className="mt-5" hidden={tab !== 'roles'}>
          <RoleReadings item={item} />
          <p className="mt-4 text-[13.5px] text-ink/65">
            {fallback ? `Policy ${queue.policy_version} did not run; the fallback ranker ordered the queue.` : `Policy ${queue.policy_version} combined these four readings.`} Each role's own evidence, charts and caveats are on the{' '}
            <Link to="/app/intelligence" className="font-semibold text-accent underline underline-offset-2">
              Intelligence page
            </Link>
            .
          </p>
        </div>

        {/* kept mounted while hidden, so a generated brief stays when the tab changes; new evidence remounts it, since the old brief no longer describes it */}
        <div className="mt-5" hidden={tab !== 'brief'}>
          <ExplainPanel key={JSON.stringify([queue.clock.now, item])} dmaId={item.dma_id} />
        </div>
      </div>
    </Panel>
  )
}

/* ---------- crew plan ---------- */

function CrewPlan({ plan, onJump }: { plan: CrewPlanData; onJump: (id: string) => void }) {
  const active = plan.crews.filter((c) => c.assigned > 0 || (c.on_shift && c.status === 'available'))
  const idle = plan.crews.filter((c) => !active.includes(c))
  const onShift = plan.crews.filter((c) => c.on_shift).length
  const shift = (c: (typeof plan.crews)[number]) => (c.shift_start && c.shift_end ? `${utcStamp(c.shift_start).replace(' UTC', '')} to ${utcStamp(c.shift_end)}` : '')
  return (
    <Panel
      id="crew-plan"
      tone="ops"
      icon={HardHat}
      title="Crew plan"
      sub="Crews are matched to the ranked DMAs by crew type, shift window and home zone, one job slot at a time. These are suggestions: a coordinator assigns the work and nothing is dispatched automatically."
      right={<Badge tone="ops" icon={Users}>{onShift} of {plan.crews.length} crews on shift</Badge>}
      className="mt-8"
    >
      <div className={active.length && idle.length ? 'grid items-start gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]' : ''}>
      {active.length > 0 && (
        <ul className={`grid gap-3 ${active.length > 1 ? 'sm:grid-cols-2' : ''}`}>
          {active.map((c) => {
            const jobs = plan.assignments.filter((a) => a.crew_id === c.crew_id)
            return (
              <li key={c.crew_id} className="min-w-0 rounded-2xl border border-ink/10 p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-[12px] font-medium tracking-[0.06em] text-ink/60">{c.crew_id}</p>
                    <p className="text-[15.5px] leading-tight font-semibold">{c.crew_name}</p>
                  </div>
                  <Badge tone={c.status === 'available' ? 'ok' : 'warn'} dot>
                    {human(c.status)}
                  </Badge>
                </div>
                <p className="mt-2 text-[13.5px] text-ink/70">{CREW_LABEL[c.crew_type] ?? human(c.crew_type)}</p>
                <p className="mt-1 flex items-start gap-1.5 text-[13px] text-ink/65">
                  <Clock3 className="mt-0.5 size-3.5 shrink-0" />
                  {c.on_shift ? 'On shift' : 'Off shift'}
                  {shift(c) ? `, ${shift(c)}` : ''}
                </p>
                <div className="mt-3" aria-label={`${c.assigned} of ${c.capacity} jobs assigned`} role="img">
                  <div className="flex gap-1">
                    {Array.from({ length: Math.max(c.capacity, 1) }, (_, n) => (
                      <motion.span key={n} initial={false} animate={{ opacity: n < c.assigned ? 1 : 0.35 }} transition={{ duration: 0.3, ease: EASE }} className="h-1.5 flex-1 rounded-full" style={{ background: n < c.assigned ? 'var(--color-ops)' : 'color-mix(in srgb, var(--color-ink) 18%, transparent)' }} />
                    ))}
                  </div>
                  <p className="mt-1 font-mono text-[12px] text-ink/65">
                    {c.assigned} of {c.capacity} jobs used
                  </p>
                </div>
                {jobs.length > 0 ? (
                  <ul className="mt-3 space-y-1 border-t border-ink/10 pt-2">
                    {jobs.map((a) => (
                      <li key={a.dma_id}>
                        <button type="button" onClick={() => onJump(a.dma_id)} title={`Show the evidence for ${a.dma_id}`} className="block min-h-10 w-full rounded-xl px-2 py-1.5 text-left transition-colors duration-200 hover:bg-ink/[0.05]">
                          <span className="text-[13.5px]">
                            <span className="font-semibold">Job {a.job_no}:</span> rank {a.rank} <span className="font-mono">{shortId(a.dma_id)}</span>
                          </span>
                          <span className="mt-0.5 block text-[12.5px] leading-snug text-ink/60">{a.reason}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-3 border-t border-ink/10 pt-3 text-[13.5px] text-ink/60">No job suggested.</p>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {idle.length > 0 && (
        <div>
          <p className="label mb-2.5">Not taking jobs ({idle.length})</p>
          <ul className={`grid gap-2.5 ${active.length ? '' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
            {idle.map((c) => (
              <li key={c.crew_id} className="flex min-w-0 items-start justify-between gap-3 rounded-2xl bg-ink/[0.035] px-3.5 py-2.5">
                <div className="min-w-0">
                  <p className="text-[14px] leading-tight font-semibold">{c.crew_name}</p>
                  <p className="mt-0.5 text-[12.5px] leading-snug text-ink/60">
                    <span className="font-mono">{c.crew_id}</span>, {CREW_LABEL[c.crew_type] ?? human(c.crew_type)}
                    {c.on_shift ? '' : shift(c) ? `, shift ${shift(c)}` : ''}
                  </p>
                </div>
                <Badge tone={c.status === 'busy' ? 'warn' : 'ink'}>{c.on_shift ? human(c.status) : 'off shift'}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
      </div>

      <div className="mt-5 border-t border-ink/10 pt-4">
        {plan.unassigned.length ? (
          <div className="rounded-2xl p-4" style={{ background: mix('var(--color-warn)', 9), border: `1px solid ${mix('var(--color-warn)', 30)}` }}>
            <H3 icon={TriangleAlert} t="warn">
              Needs a crew, none left ({plan.unassigned.length})
            </H3>
            <ul className="space-y-2.5 text-[14px]">
              {plan.unassigned.map((u) => (
                <li key={u.dma_id}>
                  <button type="button" onClick={() => onJump(u.dma_id)} className="font-semibold underline-offset-2 hover:underline">
                    Rank {u.rank} <span className="font-mono">{u.dma_id}</span>
                  </button>{' '}
                  <span className="text-ink/65">needs {CREW_LABEL[u.needs] ?? human(u.needs)}</span>
                  <p className="text-[13.5px] text-ink/70">{u.reason}</p>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-[14px] text-ink/75">
            <CheckCircle2 className="size-4 shrink-0 text-ok" />
            Every DMA that needs a crew has one suggested.
          </p>
        )}

        {plan.excluded.length > 0 && (
          <details className="group mt-4">
            <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-[14px] font-semibold text-ink/80 hover:text-ink [&::-webkit-details-marker]:hidden">
              <ShieldAlert className="size-4 text-ink/55" />
              Held back from crew planning ({plan.excluded.length})
              <span className="text-[13px] font-normal text-ink/60 group-open:hidden">show</span>
            </summary>
            <ul className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
              {plan.excluded.map((u) => (
                <li key={u.dma_id} className="text-[13.5px]">
                  <span className="font-mono font-semibold">{u.dma_id}</span>
                  <span className="block text-ink/65">{u.reason}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        <details className="mt-3">
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-[14px] font-semibold text-ink/80 hover:text-ink [&::-webkit-details-marker]:hidden">
            <ShieldCheck className="size-4 text-ink/55" />
            How the plan was made
          </summary>
          <p className="mt-2 text-[13.5px] text-ink/70">{plan.note}</p>
          <p className="mt-1 font-mono text-[12px] break-words text-ink/60">{plan.method}</p>
        </details>
      </div>
    </Panel>
  )
}

/* ---------- page ---------- */

function QueueSkeleton() {
  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,26.5rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,29rem)_minmax(0,1fr)]" aria-busy="true" aria-label="Loading the queue">
      <div className="space-y-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[210px]" />
        ))}
      </div>
      <div className="hidden space-y-6 lg:block">
        <Skeleton className="h-[360px] rounded-3xl" />
        <Skeleton className="h-[420px] rounded-3xl" />
      </div>
    </div>
  )
}

export default function CommandCenter({ health }: { health: Health | null }) {
  const version = health?.ingest.state_version
  const { queue, error, refreshing } = useQueue(version)
  const dmas = useApi<Dma[]>('/api/dmas', version).data
  const [picked, setPicked] = useQueryParam('dma')
  const [tabParam, setTabParam] = useQueryParam('tab')
  const [viewParam, setViewParam] = useQueryParam('view')
  const drawer = useRef<HTMLDivElement>(null)

  const items = queue?.items ?? []
  const item = items.find((i) => i.dma_id === picked) ?? items[0] // an unknown or missing id falls back to rank 1
  const tab = TABS.find((t) => t === tabParam) ?? 'ranking'
  const view = viewParam === 'table' ? 'table' : 'cards'
  const stale = !!error && !!queue // the last data stays on screen, dimmed, while the API is unreachable
  const small = () => window.matchMedia('(max-width: 1023px)').matches
  const toDrawer = () => drawer.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  // below lg the drawer sits under the queue: bring it into view after a tap, from the list or from the map
  const pick = (id: string) => {
    setPicked(id)
    if (small()) toDrawer()
  }
  const jump = (id: string) => {
    setPicked(id)
    toDrawer()
  }
  const onKeys = (e: KeyboardEvent<HTMLOListElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-dma]')?.dataset.dma
    const next = items[items.findIndex((i) => i.dma_id === id) + (e.key === 'ArrowDown' ? 1 : -1)]
    if (!id || !next) return
    e.preventDefault()
    setPicked(next.dma_id)
    e.currentTarget.querySelector<HTMLElement>(`[data-dma="${next.dma_id}"]`)?.focus()
  }

  const review = items.filter((i) => i.review_required).length
  const suggestions = items.filter((i) => i.crew_suggestion).length
  const onShift = queue?.crew_plan.crews.filter((c) => c.on_shift).length ?? 0
  const views = (
    <Segmented
      label="Queue view"
      value={view}
      onChange={(v) => setViewParam(v === 'table' ? 'table' : null)}
      options={[
        { value: 'cards', label: 'Cards', icon: LayoutList },
        { value: 'table', label: 'Table', icon: Table2 },
      ]}
    />
  )

  return (
    <div>
      <PageHeaderBlock
        queue={queue}
        stale={stale}
        refreshing={refreshing}
        tiles={
          queue ? (
            <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto sm:gap-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-auto">
              <StatTile icon={ShieldAlert} tone="warn" label="items need review" value={<AnimatedNumber value={review} />} />
              <StatTile icon={HardHat} tone="ops" label="crew suggestions" value={<AnimatedNumber value={suggestions} />} />
              <StatTile icon={Users} tone="pressure" label={`crews on shift, of ${queue.crew_plan.crews.length}`} value={<AnimatedNumber value={onShift} />} />
            </div>
          ) : (
            <div className="grid w-full grid-cols-2 gap-2.5 sm:flex sm:w-auto">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[74px] sm:w-44" />)}
            </div>
          )
        }
      />

      {error && !queue && (
        <div className="mb-6">
          <ErrorNote title="The queue could not be loaded" detail={error}>
            The page asks again every 5 seconds. No queue is shown until the API answers.
          </ErrorNote>
        </div>
      )}
      {stale && (
        <p role="status" className="mb-5 flex items-center gap-2.5 rounded-2xl px-4 py-3 text-[14px]" style={{ background: mix('var(--color-warn)', 10), border: `1px solid ${mix('var(--color-warn)', 30)}` }}>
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
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <FactorLegend queue={queue} />
              {views}
            </div>
            <QueueTable queue={queue} selected={item?.dma_id ?? ''} onPick={pick} />
            <Suspense fallback={<Skeleton className="h-[300px] rounded-3xl lg:h-[360px]" />}>
              <QueueMap items={items} dmas={dmas} selected={item?.dma_id ?? null} onSelect={pick} className="h-[300px] sm:h-[380px]" />
            </Suspense>
            {item && (
              <div ref={drawer} className="scroll-mt-[calc(var(--header-h)_+_1.75rem)]">
                <Drawer item={item} queue={queue} tab={tab} setTab={(t) => setTabParam(t === 'ranking' ? null : t)} onBack={() => document.getElementById('queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,26.5rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,29rem)_minmax(0,1fr)]">
            {/* phones: the list first, then its evidence, then the map; a tap anywhere scrolls to the evidence */}
            <div id="queue" className="order-1 scroll-mt-[calc(var(--header-h)_+_1.75rem)] lg:sticky lg:top-[calc(var(--header-h)_+_0.75rem)] lg:order-none lg:row-span-2 lg:-m-1.5 lg:max-h-[calc(100dvh_-_var(--header-h)_-_2.25rem)] lg:overflow-y-auto lg:p-1.5">
              {/* the padding (cancelled by the negative margin) leaves room for the focus outline inside the scroller */}
              <div className="mb-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="chip-icon size-10 shrink-0" style={tone('accent')}>
                      <ListOrdered className="size-[18px]" />
                    </span>
                    <h2 className="text-[19px] leading-tight font-semibold tracking-[-0.02em] whitespace-nowrap">Ranked queue</h2>
                  </div>
                  {views}
                </div>
                <p className="mt-2 text-[13.5px] leading-snug text-ink/60" aria-live="polite">
                  Highest priority first. Arrow keys move the selection. {items.length} DMAs, computed in {queue.computed_ms.toFixed(1)} ms.
                </p>
              </div>
              <div className="mb-4">
                <FactorLegend queue={queue} />
              </div>
              <ol className="space-y-3 pb-1" aria-label="Ranked queue" onKeyDown={onKeys}>
                {items.map((i) => (
                  <QueueCard key={i.dma_id} item={i} selected={i.dma_id === item?.dma_id} onPick={() => pick(i.dma_id)} />
                ))}
              </ol>
            </div>
            <div className="order-3 lg:order-none">
              <Suspense fallback={<Skeleton className="h-[300px] rounded-3xl lg:h-[360px]" />}>
                <QueueMap items={items} dmas={dmas} selected={item?.dma_id ?? null} onSelect={pick} className="h-[300px] sm:h-[380px] lg:h-[360px]" />
              </Suspense>
            </div>
            {item && (
              <div ref={drawer} className="order-2 scroll-mt-[calc(var(--header-h)_+_1.75rem)] lg:order-none">
                <Drawer item={item} queue={queue} tab={tab} setTab={(t) => setTabParam(t === 'ranking' ? null : t)} onBack={() => document.getElementById('queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' })} />
              </div>
            )}
          </div>
        )}

        {queue && <CrewPlan plan={queue.crew_plan} onJump={jump} />}
      </div>
    </div>
  )
}

/* ---------- header ---------- */

function PageHeaderBlock({ queue, stale, refreshing, tiles }: { queue: Queue | null; stale: boolean; refreshing: boolean; tiles: ReactNode }) {
  return (
    <PageHeader
      label="Control room"
      title="Command"
      accent="center"
      actions={tiles}
      meta={
        queue ? (
          <>
            <Badge icon={Clock3} tip={`Clock basis: ${queue.clock.basis}`}>
              Platform clock {queue.clock.local}
            </Badge>
            <Badge icon={Cpu}>policy {queue.policy_version}</Badge>
            <Badge tone={queue.ranker === 'fallback' ? 'warn' : 'ok'} dot>
              ranker {queue.ranker}
            </Badge>
            {stale ? <Badge tone="warn">showing the last data received</Badge> : refreshing ? <Badge tone="accent">refreshing</Badge> : null}
            <a href="#crew-plan" className={NAV_LINK}>Crew plan</a>
          </>
        ) : (
          <Skeleton className="h-6 w-80" />
        )
      }
    >
      Every DMA ranked by priority, with the reasons, the confidence and the next safe step. Pick one to read its evidence and open a case. The platform recommends; a person decides and dispatches.
    </PageHeader>
  )
}
