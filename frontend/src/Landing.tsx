import {
  Activity, ArrowDown, ArrowRight, ArrowUpRight, Ban, ChartLine, Check, CircleCheckBig, ClipboardList, Clock, Droplets, Gauge, GitMerge, HardHat,
  Footprints, Headset, MapPin, Megaphone, MessagesSquare, Microscope, Receipt, Scale, ThermometerSun, WifiOff, type LucideIcon,
} from 'lucide-react'
import { motion } from 'motion/react'
import { Component, createContext, lazy, Suspense, useContext, useState, type CSSProperties, type ReactNode } from 'react'
import { bn, noteFor, signed, upliftLevel, useJson, type MetricRow, type Overview, type OverviewDma } from './overview'
import { BAND_LABEL, type Queue } from './console/queue'
import { EASE, Em, Link, Mark, ThemeButton, tone, useHealth, useTheme, Wordmark } from './shared'

const HeroScene = lazy(() => import('./HeroScene'))

/* ---------- small building blocks ---------- */

/** If WebGL is unavailable the page still reads fine without the scene. */
class SceneBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

function Reveal({ children, delay = 0, className, style }: { children: ReactNode; delay?: number; className?: string; style?: CSSProperties }) {
  return (
    <motion.div className={className} style={style} initial={{ opacity: 0, y: 28 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: 0.15 }} transition={{ duration: 0.8, delay, ease: EASE }}>
      {children}
    </motion.div>
  )
}

function Rise({ children, delay, className }: { children: ReactNode; delay: number; className?: string }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 24, filter: 'blur(8px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} transition={{ duration: 0.9, delay, ease: EASE }}>
      {children}
    </motion.div>
  )
}


/** Text link to the console page that does what the section describes. */
const ConsoleLink = ({ to, page }: { to: string; page: string }) => (
  <Link to={to} className="mt-5 inline-flex items-center gap-1.5 text-[14.5px] font-semibold text-accent underline underline-offset-4 hover:text-ink">
    Open {page} in the console
    <ArrowUpRight className="size-4" />
  </Link>
)

function SectionHead({ index, label, title, children, to, page }: { index: string; label: string; title: ReactNode; children?: ReactNode; to?: string; page?: string }) {
  return (
    <Reveal className="max-w-3xl">
      <p className="label flex items-center gap-3">
        <span className="bg-brand rounded-full px-2.5 py-1 text-[11px] tracking-[0.1em]">{index}</span>
        {label}
      </p>
      <h2 className="mt-6 text-[clamp(2.1rem,4.6vw,3.9rem)] leading-[1.02] font-semibold tracking-[-0.035em]">{title}</h2>
      {children && <p className="mt-6 max-w-xl text-[17px] leading-[1.7] text-ink/65">{children}</p>}
      {to && page && <ConsoleLink to={to} page={page} />}
    </Reveal>
  )
}

const Section = ({ id, tinted, children }: { id: string; tinted?: boolean; children: ReactNode }) => (
  <section id={id} className={`relative ${tinted ? 'border-y border-ink/[0.07] bg-panel' : ''}`}>
    <div className="dots pointer-events-none absolute inset-0" aria-hidden="true" />
    <div className="relative mx-auto max-w-[1320px] px-5 py-24 md:px-12 md:py-36">{children}</div>
  </section>
)

/* ---------- 01 signals: every figure below is fetched from the API ---------- */

/** Headline figure on top of each signal visual. */
function Metric({ value, caption }: { value: string; caption: string }) {
  return (
    <div className="mb-4">
      <p className="font-display text-[30px] leading-none font-bold tracking-[-0.03em]" style={{ color: 'var(--tone)' }}>
        {value}
      </p>
      <p className="mt-1.5 font-mono text-[10.5px] tracking-[0.04em] text-ink/55">{caption}</p>
    </div>
  )
}

/** One more fact, pinned to the bottom of the visual. */
const Foot = ({ children }: { children: ReactNode }) => <p className="mt-auto border-t border-ink/10 pt-3 font-mono text-[10.5px] leading-relaxed text-ink/60">{children}</p>

/** True once the health check has failed: loading shapes give way to a plain statement. */
const DownContext = createContext(false)

/** Same silhouette as a loaded signal card: figure, chart, footnote. */
function Waiting() {
  if (useContext(DownContext)) return <p className="py-6 text-center font-mono text-[11.5px] text-ink/60">not available</p>
  return (
    <div className="space-y-3" aria-busy="true">
      <div className="skeleton h-[30px] w-28 rounded-lg" />
      <div className="skeleton h-24 w-full rounded-xl" />
      <div className="skeleton h-3 w-2/3 rounded" />
    </div>
  )
}

function FlowViz({ d, rows }: { d?: OverviewDma; rows: MetricRow[] | null }) {
  const pts = (rows ?? []).filter((r) => r.source === 'starter' && r.night_flow_kl_h != null)
  const base = d?.latest?.baseline_night_flow_kl_h
  const up = d?.latest?.night_flow_uplift_pct
  if (!d || !pts.length || base == null || up == null) return <Waiting />
  const vals = pts.map((r) => r.night_flow_kl_h as number)
  const lo = Math.min(base, ...vals)
  const hi = Math.max(base, ...vals)
  const X = (i: number) => 20 + (i * 198) / Math.max(1, pts.length - 1)
  const Y = (v: number) => 74 - ((v - lo) / (hi - lo || 1)) * 56
  const line = vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' L')
  const losses = pts.map((r) => (r.inflow_kl != null && r.metered_consumption_kl != null ? r.inflow_kl - r.metered_consumption_kl : null))
  const first = losses[0]
  const last = losses[losses.length - 1]
  return (
    <>
      <Metric value={signed(up)} caption={`night flow vs own 28-day baseline · ${d.dma_id}`} />
      <svg viewBox="0 0 240 96" className="w-full" role="img" aria-label={`Night flow in ${d.dma_id}: ${vals.join(', ')} kilolitres per hour; baseline ${base}`}>
        <defs>
          <linearGradient id="flowFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--tone)" stopOpacity="0.35" />
            <stop offset="1" stopColor="var(--tone)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line x1="12" x2="228" y1={Y(base)} y2={Y(base)} stroke="currentColor" strokeOpacity="0.3" strokeDasharray="3 4" />
        <text x="12" y={Math.min(90, Y(base) + 13)} fontSize="9" fill="currentColor" fillOpacity="0.55" fontFamily="var(--font-mono)">
          baseline {base}
        </text>
        <path d={`M${line} L${X(pts.length - 1)},90 L20,90 Z`} fill="url(#flowFill)" />
        <motion.path d={`M${line}`} fill="none" stroke="var(--tone)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 1.4, ease: 'easeOut' }} />
        {vals.map((v, i) => (
          <circle key={i} cx={X(i)} cy={Y(v)} r="3.2" fill="var(--color-surface)" stroke="var(--tone)" strokeWidth="2" />
        ))}
        <text x="226" y="10" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--tone)" fontFamily="var(--font-mono)">
          {vals[vals.length - 1]} kL/h
        </text>
      </svg>
      {first != null && last != null && (
        <Foot>
          apparent loss {Math.round(first)} → {Math.round(last)} kL/day over the same {pts.length} days
        </Foot>
      )}
    </>
  )
}

const SEV_TONE: Record<string, string> = { high: 'crit', medium: 'warn', low: 'ok' }

function PressureViz({ events }: { events?: Overview['pressure_events'] }) {
  if (!events) return <Waiting />
  const max = Math.max(...events.map((e) => e.pressure_kpa), 1)
  const ongoing = events.filter((e) => !e.ts_end)
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <Metric value={events.length ? `${events[0].pressure_kpa} kPa` : 'none'} caption={`lowest reading · ${events.length} events on file`} />
      {events.map((e, i) => {
        const t = SEV_TONE[e.severity] ?? 'ink'
        return (
          <div key={e.event_id} className="grid grid-cols-[64px_1fr_auto] items-center gap-2.5 font-mono text-[11px]">
            <span className="text-ink/60">{e.dma_id.replace('DMA-', '')}</span>
            <span className="h-2 overflow-hidden rounded-full bg-ink/[0.08]">
              <motion.span className="block h-full rounded-full" style={{ background: 'var(--tone)' }} initial={{ width: 0 }} whileInView={{ width: `${(e.pressure_kpa / max) * 100}%` }} viewport={{ once: true }} transition={{ duration: 1, delay: i * 0.12, ease: EASE }} />
            </span>
            <span className="flex items-center gap-1.5 text-ink/80">
              {e.pressure_kpa} kPa
              <span className="rounded px-1 py-px text-[9.5px] font-semibold uppercase" style={{ color: `var(--color-${t})`, background: `color-mix(in srgb, var(--color-${t}) 14%, transparent)` }}>
                {e.severity}
              </span>
            </span>
          </div>
        )
      })}
      {ongoing.map((e) => (
        <Foot key={e.event_id}>
          {e.event_id} in {e.dma_id.replace('DMA-', '')} has no end time: still ongoing
        </Foot>
      ))}
    </div>
  )
}

function OpsViz({ o }: { o: Overview | null }) {
  if (!o) return <Waiting />
  const open = o.dmas.flatMap((d) => d.open_work_orders)
  const oldest = [...open].sort((a, b) => (b.age_days ?? 0) - (a.age_days ?? 0))[0]
  const rows = o.work_orders.filter((w) => w.status !== 'closed' && w.sla_hours_remaining != null)
  const max = Math.max(...rows.map((w) => w.sla_hours_remaining as number), 1)
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <Metric value={oldest ? `${oldest.age_days} days` : 'none'} caption={oldest ? `${oldest.wo_id} open · SLA hours left below` : 'no open work orders'} />
      {rows.map((w, i) => (
        <div key={w.wo_id} className="grid grid-cols-[62px_1fr_40px] items-center gap-2.5 font-mono text-[11px]">
          <span className={w.wo_id === oldest?.wo_id ? 'font-semibold text-ink' : 'text-ink/60'}>{w.wo_id}</span>
          <span className="h-2 overflow-hidden rounded-full bg-ink/[0.08]">
            <motion.span className="block h-full rounded-full" style={{ background: 'var(--tone)', opacity: w.wo_id === oldest?.wo_id ? 1 : 0.45 }} initial={{ width: 0 }} whileInView={{ width: `${((w.sla_hours_remaining as number) / max) * 100}%` }} viewport={{ once: true }} transition={{ duration: 1, delay: i * 0.1, ease: EASE }} />
          </span>
          <span className="text-right text-ink/75">{w.sla_hours_remaining} h</span>
        </div>
      ))}
      <Foot>
        crews.csv: {o.crews_available.length} crew available now{o.crews_available.length ? `, ${o.crews_available.map((c) => c.crew_id).join(', ')}` : ''}
      </Foot>
    </div>
  )
}

const isBangla = (t: string) => /[ঀ-৿]/.test(t)

function VoiceViz({ d }: { d?: OverviewDma }) {
  if (!d) return <Waiting />
  const r = d.reports
  const bubble = 'rounded-2xl rounded-bl-sm border px-3 py-2 text-[12.5px] leading-snug'
  return (
    <div className="space-y-2">
      <Metric value={`${r.in_window} → ${r.in_window - r.explicit_duplicates_in_window}`} caption={`${d.dma_id}: reports in ${r.window_h} h, minus explicit duplicates`} />
      {r.items.slice(-3).map((x) => (
        <div key={x.report_id} className={`${bubble} ${x.duplicate_of ? 'border-dashed border-ink/20 opacity-70' : 'border-ink/10 bg-surface'}`}>
          <p lang={isBangla(x.text) ? 'bn' : undefined} className={isBangla(x.text) ? 'font-bn text-[14px]' : ''}>
            {x.text}
          </p>
          <p className={`mt-1 font-mono text-[9.5px] tracking-wide uppercase ${x.duplicate_of ? '' : 'text-ink/50'}`} style={x.duplicate_of ? { color: 'var(--tone)' } : undefined}>
            {x.report_id} · {x.duplicate_of ? `duplicate of ${x.duplicate_of}` : `${x.language} · ${x.channel}`}
          </p>
        </div>
      ))}
    </div>
  )
}

const SIGNALS: { key: 'flow' | 'pressure' | 'ops' | 'voice'; name: string; text: string; tone: string; icon: LucideIcon; source: string }[] = [
  { key: 'flow', name: 'Night-flow drift', text: 'Overnight minimum flow creeping up against each DMA’s own 28-day baseline.', tone: 'flow', icon: ChartLine, source: 'dma_metrics.csv' },
  { key: 'pressure', name: 'Pressure events', text: 'Low-pressure episodes, trusted only while the sensor feed is alive.', tone: 'pressure', icon: Gauge, source: 'pressure_events.csv' },
  { key: 'ops', name: 'Ageing work orders', text: 'Suspected-leak tickets open for days while their SLA hours run out.', tone: 'ops', icon: ClipboardList, source: 'work_orders.csv' },
  { key: 'voice', name: 'Citizen reports', text: 'Bangla, English and Banglish complaints: duplicated, vague, sometimes viral.', tone: 'voice', icon: MessagesSquare, source: 'citizen_reports.csv' },
]

/* ---------- 02 intelligence ---------- */

const ROLES: { icon: LucideIcon; name: string; tone: string; how: string[]; emits: string }[] = [
  { icon: Activity, name: 'Temporal / NRW anomaly', tone: 'flow', how: ['28-day baseline', 'CUSUM drift', 'Isolation forest'], emits: 'Tells physical loss from a billing-batch artifact or a heat-demand surge.' },
  { icon: Gauge, name: 'Hydraulic stress', tone: 'pressure', how: ['Pressure vs demand', 'Work-order age', 'SLA'], emits: 'Scores stress, and freezes its own vote when a sensor goes stale.' },
  { icon: MessagesSquare, name: 'Citizen-report NLP', tone: 'voice', how: ['Language detection', 'Dedup', 'Landmark → DMA'], emits: 'Counts independent voices, not reposts. Ambiguous places go to a human.' },
  { icon: Scale, name: 'Impact ranker', tone: 'ops', how: ['Multi-criteria score', 'Crew assignment'], emits: 'Weighs clinics, schools, population and the one crew that is free.' },
]

const RULES = [
  ['F2', 'Reports spike, SCADA flat', 'Verification first. Hydraulic confidence lowered. review_required.'],
  ['F3', 'Consumption jumps, inflow does not', 'Billing artifact. Loss estimate frozen. No crew sent.'],
  ['F6', 'Pressure feed stale', 'Degraded mode for that DMA only. Confidence capped. Rank frozen.'],
] as const

const OUTPUTS = ['rank', 'confidence 0 to 1', 'review_required', 'next safe step', 'alternatives considered'] as const

/** Four streams flowing from the role cards into the fusion layer. Decorative; desktop only. */
function Confluence() {
  const xs = [150, 450, 750, 1050]
  return (
    <svg viewBox="0 0 1200 88" preserveAspectRatio="none" className="hidden h-[88px] w-full lg:block" aria-hidden="true">
      {xs.map((x, i) => {
        const d = `M${x},0 C${x},52 600,30 600,88`
        const c = `var(--color-${ROLES[i].tone})`
        return (
          <g key={x}>
            <path d={d} fill="none" stroke={c} strokeOpacity="0.22" strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <path d={d} fill="none" stroke={c} strokeWidth="2" strokeDasharray="4 20" strokeLinecap="round" vectorEffect="non-scaling-stroke" className="animate-dash" />
          </g>
        )
      })}
    </svg>
  )
}

/* ---------- 03 one DMA's evidence, live from the API ---------- */

const PREVIEW_DMA = 'DMA-GUL-014' // the DMA the brief's own example card describes; the signal visuals above still use it

/** Fixed Bangla wording per hypothesis and next-step key. The numbers in the sentence come from the live item. */
const BN_PATTERN: Record<string, string> = {
  physical_loss: 'ভৌত পানি-ক্ষতির সন্দেহ (যাচাই প্রয়োজন)',
  demand_plus_loss: 'চাহিদা বৃদ্ধি ও সম্ভাব্য ক্ষতি একসঙ্গে',
  demand_surge: 'চাহিদা বৃদ্ধির অস্বাভাবিক ধরন',
  data_artifact: 'বিলিং বা মিটারের তথ্যে অসঙ্গতি',
  report_driven_unverified: 'শুধু অভিযোগ, এখনও যাচাই হয়নি',
  normal: 'অস্বাভাবিক কিছু পাওয়া যায়নি',
}
const BN_STEP: Record<string, string> = {
  remote_verify: 'আগে দূর থেকে যাচাই: অভিযোগকারীদের সঙ্গে কথা বলা, মিটার ও SCADA ইতিহাস দেখা',
  acoustic_survey: 'শব্দ-শনাক্তকারী দল দিয়ে যাচাই, খননের আগে',
  pressure_survey: 'চাপ জরিপ: এলাকার চাপের ধরন দেখা',
  meter_billing_review: 'মিটার ও বিলিং তথ্যের পর্যালোচনা',
  dma_boundary_review: 'DMA সীমানা ও ভাল্ভ পর্যালোচনা',
  monitor: 'এখনই কিছু নয়, পরের চক্রে আবার দেখা',
  escalate: 'জোনাল ইঞ্জিনিয়ারকে জানানো',
}
const BN_BAND = { high: 'বেশি', medium: 'মাঝারি', low: 'কম' } as const

function PreviewSkeleton() {
  if (useContext(DownContext)) return <Reveal className="card rounded-3xl p-8 text-center text-[14px] text-ink/60">The ranked queue is not available.</Reveal>
  return (
    <Reveal className="card rounded-3xl p-5 md:p-8">
      <div aria-busy="true" className="space-y-3">
        <div className="skeleton h-4 w-56 rounded" />
        <div className="skeleton mt-6 h-14 w-full rounded-2xl" />
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="skeleton h-9 w-full rounded-xl" />
        ))}
      </div>
    </Reveal>
  )
}

/** The brief's section 8 card for the live rank-1 item: every line comes from GET /api/queue. */
function PriorityPreview({ q }: { q: Queue | null }) {
  const [bnMode, setBn] = useState(false)
  const item = q?.items[0]
  const toggle = 'rounded-md px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-200'
  if (!q || !item) {
    return <PreviewSkeleton />
  }
  const c = item.evidence_card
  const band = BAND_LABEL[item.confidence_band]
  const rows: [LucideIcon, string, string][] = [
    [Activity, 'Pattern', c.pattern],
    [ChartLine, 'Evidence', c.evidence],
    [MapPin, 'Impact', c.impact],
    [Footprints, 'Next step', c.next_step],
    [Clock, 'Caveat', c.caveat],
  ]
  return (
    <Reveal className="card rounded-3xl p-5 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="label flex items-center gap-2">
          <span className="animate-pulse-dot size-1.5 rounded-full bg-ok" style={{ boxShadow: '0 0 0 0 var(--color-ok)' }} />
          Live rank #1 · {q.clock.local.replace(' (UTC+6)', '')} · policy {q.policy_version}
        </p>
        <button type="button" aria-pressed={bnMode} onClick={() => setBn(!bnMode)} className={`${toggle} border font-bn ${bnMode ? 'bg-brand border-transparent' : 'border-ink/10 text-ink/60 hover:text-ink'}`}>
          বাংলা
        </button>
      </div>

      <div className="mt-7 flex flex-wrap items-end justify-between gap-4 border-b border-ink/10 pb-6">
        <div className="flex items-center gap-4">
          <span className="bg-brand grid size-12 place-items-center rounded-2xl">
            <Droplets className="size-6" />
          </span>
          <div>
            <p className="font-mono text-[11.5px] font-medium tracking-[0.14em] text-ink/50">PRIORITY CASE · RANK #{item.rank}</p>
            <h3 className="text-[26px] leading-tight font-semibold tracking-[-0.02em]">{item.dma_id}</h3>
            <p className="text-[14px] text-ink/55">{item.name}</p>
          </div>
        </div>
        <div className="sm:text-right">
          <p className="font-mono text-[11.5px] font-medium tracking-[0.14em] text-ink/50">CONFIDENCE</p>
          <p className="font-display text-[26px] leading-tight font-semibold tracking-[-0.02em] text-accent">
            {item.confidence.toFixed(2)} <span className="text-[15px] font-medium text-ink/55">{band.toLowerCase()}</span>
          </p>
          <p className="text-[13px] text-ink/55">
            priority {item.priority.toFixed(2)}
            {item.review_required ? ' · human review required' : ''}
          </p>
        </div>
      </div>

      {bnMode ? (
        <p lang="bn" className="mt-6 font-bn text-[18px] leading-[1.9] text-ink/85">
          {item.dma_id} ({item.name}) এলাকা এখন অগ্রাধিকার তালিকায় {bn(item.rank)} নম্বরে, অগ্রাধিকার স্কোর {bn(item.priority.toFixed(2))}। ধরন: {BN_PATTERN[item.pattern] ?? item.pattern_label}।{' '}
          এই মূল্যায়নের ওপর আস্থা {BN_BAND[item.confidence_band]} ({bn(item.confidence.toFixed(2))})।{' '}
          {item.frozen.is_frozen && <span className="font-medium text-warn">চাপের সেন্সরের তথ্য পুরোনো, তাই র‍্যাঙ্ক স্থির রাখা হয়েছে। </span>}
          {item.review_required && <span className="font-medium text-warn">কাজ শুরুর আগে একজন মানুষকে পর্যালোচনা করতে হবে। </span>}
          পরবর্তী নিরাপদ পদক্ষেপ: {BN_STEP[item.next_step.key] ?? item.next_step.label}।{' '}
          {item.crew_suggestion && <>প্রস্তাবিত দল {item.crew_suggestion.crew_id}, কাজ {bn(item.crew_suggestion.job_no)}। চূড়ান্ত সিদ্ধান্ত নেন মানুষ।</>}
        </p>
      ) : (
        <dl className="mt-2">
          {rows.map(([Icon, k, v]) => (
            <div key={k} className="grid grid-cols-[112px_1fr] gap-4 border-b border-ink/[0.06] py-3.5 text-[15px] last:border-0 md:grid-cols-[140px_1fr]">
              <dt className="flex items-center gap-2 font-mono text-[11.5px] font-medium tracking-[0.08em] text-ink/50 uppercase">
                <Icon className="size-3.5 text-accent" />
                {k}
              </dt>
              <dd className="text-ink/85">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-5 flex items-center gap-2 text-[13px] text-ink/50">
        <Headset className="size-4 shrink-0" />
        <span>
          Computed by the fusion layer from ingested rows; a person decides what the crew does.{' '}
          <Link to="/app/command" className="font-semibold text-accent underline underline-offset-2">
            Open the command center
          </Link>
        </span>
      </p>
    </Reveal>
  )
}

/* ---------- 04 scenarios, 05 cases ---------- */

const SCENARIOS: { id: string; icon: LucideIcon; tone: string; condition: string; behaviour: string; file: string; pick?: boolean }[] = [
  { id: 'B', icon: Megaphone, tone: 'voice', condition: 'A flood of duplicate reports, stable metrics', behaviour: 'Report-driven suspicion, deduplicated, verification first. A viral post is not treated as the truth.', file: 'citizen_reports_burst.csv', pick: true },
  { id: 'C', icon: WifiOff, tone: 'pressure', condition: 'Stale or delayed pressure ingest', behaviour: 'Degraded mode for the affected DMAs only, timestamps on screen, no false certainty.', file: 'pressure_feed_status.json', pick: true },
  { id: 'A', icon: Receipt, tone: 'ops', condition: 'Billing-cycle consumption spike', behaviour: 'Separates the data artifact from physical loss and adjusts confidence.', file: 'dma_metrics_overlay.csv' },
  { id: 'D', icon: ThermometerSun, tone: 'flow', condition: 'Heat demand and a real leak in one DMA', behaviour: 'One narrative, two causes, each with its share.', file: 'dma_metrics_overlay.csv' },
  { id: 'E', icon: CircleCheckBig, tone: 'ok', condition: 'Work order closed, metrics normalize', behaviour: 'Case closed in the audit trail, ranking refreshed.', file: 'work_order_update.json' },
]

const PEOPLE: { icon: LucideIcon; tone: string; who: string; need: string }[] = [
  { icon: Headset, tone: 'flow', who: 'Control-room coordinator', need: 'Sees ranked priorities with confidence, and assigns the case.' },
  { icon: HardHat, tone: 'ops', who: 'Crew / leak-detection lead', need: 'Sees why this site and where, and updates the status from the field.' },
  { icon: Microscope, tone: 'voice', who: 'NRW analyst', need: 'Validates the signals and documents false positives.' },
]

const FLOW = ['Detect', 'Explain', 'Prioritize', 'Assign', 'Acknowledge', 'Act', 'Resolve / escalate'] as const
const NEVER = ['Never operates a valve', 'Never changes a bill or a service', 'Never dispatches a crew by itself', 'Never calls a pattern theft'] as const
const MOTTO = ['Build', 'Fuse', 'Prioritize', 'Deploy', 'Observe'] as const
const NAV = [['Signals', '#signals'], ['Intelligence', '#intelligence'], ['Scenarios', '#scenarios'], ['Status', '#status'], ['Signal Atlas', '/atlas/']] as const

/* ---------- page ---------- */

export default function Landing() {
  const { health, down } = useHealth()
  const { theme, toggle } = useTheme()
  const version = health?.ingest.state_version
  const o = useJson<Overview>('/api/overview', version)
  const queue = useJson<Queue>('/api/queue', version)
  const gulRows = useJson<MetricRow[]>(`/api/dmas/${PREVIEW_DMA}/metrics`, version)
  const byId = (id: string) => o?.dmas.find((d) => d.dma_id === id)
  const heroDmas = o?.dmas.map((d) => ({ id: d.dma_id, name: d.name, lat: d.centroid_lat, lon: d.centroid_lon, risk: upliftLevel(d.latest?.night_flow_uplift_pct), note: noteFor(d) }))
  const stats: [string | null, string, string][] = [
    [health ? String(health.data_pack.dmas) : null, 'DMAs under watch', 'flow'],
    [health?.roles ? `${health.roles.length} + 1` : null, 'intelligence roles, one fusion policy', 'pressure'],
    [health ? String(health.data_pack.scenarios) : null, 'replayable failure scenarios', 'ops'],
    ['BN · EN', 'and Banglish citizen reports', 'voice'],
  ]
  const viz = {
    flow: <FlowViz d={byId(PREVIEW_DMA)} rows={gulRows} />,
    pressure: <PressureViz events={o?.pressure_events} />,
    ops: <OpsViz o={o} />,
    voice: <VoiceViz d={byId(PREVIEW_DMA)} />,
  }
  const online = !!health && !down
  const statusText = online ? 'API online' : down ? 'API unreachable' : 'Checking API'
  const dotColor = online ? 'var(--color-ok)' : down ? 'var(--color-crit)' : 'color-mix(in srgb, var(--color-ink) 40%, transparent)'
  const dot = <span className={`size-2 rounded-full ${online ? 'animate-pulse-dot' : ''}`} style={{ background: dotColor, boxShadow: online ? `0 0 0 0 ${dotColor}` : undefined }} />

  return (
    <DownContext.Provider value={down}>
      <div className="grain" aria-hidden="true" />

      <header className="fixed inset-x-0 top-0 z-50 px-4 pt-4 md:px-8">
        <motion.nav aria-label="Primary" initial={{ opacity: 0, y: -16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: EASE }} className="glass mx-auto flex h-14 max-w-[1320px] items-center justify-between rounded-2xl pr-2 pl-4">
          <Wordmark to="/" />
          <div className="hidden items-center gap-1 md:flex">
            {NAV.map(([label, href]) => (
              <a key={href} href={href} className="rounded-lg px-3.5 py-2 text-[14px] font-medium text-ink/65 transition-colors duration-200 hover:bg-ink/[0.05] hover:text-ink">
                {label}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <a href="#status" aria-label={statusText} className="flex h-10 items-center gap-2.5 rounded-xl border border-ink/10 px-3 text-[13px] font-medium text-ink/80 transition-colors duration-200 hover:border-ink/25 hover:text-ink sm:px-3.5">
              {dot}
              <span className="hidden sm:inline">{statusText}</span>
            </a>
            <ThemeButton theme={theme} toggle={toggle} />
            <Link to="/app/command" aria-label="Open console" className="bg-brand flex h-10 items-center gap-2 rounded-xl px-3 text-[13.5px] font-semibold shadow-[0_10px_24px_-12px_var(--color-accent)] transition-transform duration-200 hover:-translate-y-0.5 sm:px-4">
              <span className="hidden sm:inline">Open console</span>
              <ArrowUpRight className="size-4" />
            </Link>
          </div>
        </motion.nav>
      </header>

      <main>
        {/* ---------- hero ---------- */}
        <section id="top" className="relative flex min-h-[max(100dvh,940px)] flex-col overflow-hidden md:min-h-dvh">
          <div className="absolute inset-0">
            <SceneBoundary>
              <Suspense fallback={null}>
                <HeroScene dark={theme === 'dark'} dmas={heroDmas ?? null} />
              </Suspense>
            </SceneBoundary>
          </div>
          <div className="hero-scrim pointer-events-none absolute inset-0" />

          <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-[1320px] flex-1 flex-col justify-end px-5 pt-28 pb-8 md:px-12 md:pb-10">
            <Rise delay={0.15}>
              <p className="label flex items-center gap-3">
                <span className="bg-brand h-0.5 w-8 rounded-full" />
                Champion, NSUCEC NeuraHack 2026<span className="hidden sm:inline"> · NRW command platform</span>
              </p>
            </Rise>
            <Rise delay={0.28}>
              <h1 className="mt-5 text-[clamp(2.9rem,min(7.6vw,12vh),6.9rem)] leading-[0.92] font-bold tracking-[-0.045em]">
                Find the water
                <br />
                before it’s <Em>lost.</Em>
              </h1>
            </Rise>
            <Rise delay={0.42}>
              <p className="mt-6 max-w-[31rem] text-[17.5px] leading-[1.65] text-ink/70">
                Probaho fuses night-flow drift, pressure stress and citizen reports into one ranked, explained queue, and tells the control room how sure it is before the only free crew rolls out.
              </p>
            </Rise>
            <Rise delay={0.56} className="pointer-events-auto mt-8 flex flex-wrap gap-3">
              <a href="#intelligence" className="group bg-brand flex h-13 items-center gap-3 rounded-xl pr-2.5 pl-6 text-[15px] font-semibold shadow-[0_14px_30px_-10px_var(--color-accent)] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97]">
                See how it decides
                <span className="grid size-8 place-items-center rounded-lg bg-white/20 transition-transform duration-300 group-hover:translate-y-0.5">
                  <ArrowDown className="size-4" />
                </span>
              </a>
              <a href="#preview" className="card flex h-13 items-center gap-2 rounded-xl px-6 text-[15px] font-semibold text-ink/85 hover:text-ink">
                Open a queue item
                <ArrowUpRight className="size-4" />
              </a>
            </Rise>

            <Rise delay={0.72} className="mt-10 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-ink/10 pt-6 md:mt-[min(3.25rem,5vh)] md:grid-cols-4">
              {stats.map(([n, l, t]) => (
                <div key={l} style={tone(t)}>
                  <p className="font-display text-[30px] leading-none font-semibold tracking-[-0.03em] tabular-nums" style={{ color: 'var(--tone)' }}>
                    {n ?? (down ? <span className="font-sans text-[15px] font-medium text-ink/60">not available</span> : <span className="skeleton block h-[30px] w-14 rounded-lg" />)}
                  </p>
                  <p className="mt-2 text-[13.5px] text-ink/60">{l}</p>
                </div>
              ))}
            </Rise>
          </div>
        </section>

        {/* ---------- the organizers' motto, as a running band ---------- */}
        <div className="overflow-hidden border-y border-ink/[0.07] bg-surface py-5" aria-hidden="true">
          <div className="animate-marquee flex w-max items-center">
            {[0, 1, 2, 3].flatMap((k) =>
              MOTTO.map((word, i) => (
                <span key={`${k}${word}`} className="flex items-center font-display text-[clamp(1.8rem,3.4vw,2.9rem)] font-bold tracking-[-0.03em]">
                  <span className={i % 2 ? 'outline-text' : 'text-brand'}>{word}.</span>
                  <Droplets className="mx-7 size-6 text-accent2" />
                </span>
              )),
            )}
          </div>
        </div>

        {/* ---------- 01 signals ---------- */}
        <Section id="signals">
          <SectionHead
            index="01"
            label="The night shift"
            to="/app/ingest"
            page="signals"
            title={
              <>
                Four signals. All of them <Em>imperfect.</Em> One crew.
              </>
            }
          >
            A city loses water before it is ever billed. Tonight complaints climb in one ward, night flow has drifted for a week in another, a billing batch has thrown a third off its readings. A single acoustic crew is free.
          </SectionHead>
          <div className="mt-14 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {SIGNALS.map((s, i) => (
              <Reveal key={s.name} delay={i * 0.08} className="card card-lift flex flex-col rounded-3xl p-6" style={tone(s.tone)}>
                <div className="flex items-center justify-between">
                  <span className="chip-icon size-11">
                    <s.icon className="size-5" />
                  </span>
                  <span className="font-mono text-[10.5px] tracking-[0.06em] text-ink/45">{s.source}</span>
                </div>
                <h3 className="mt-6 text-[21px] font-semibold tracking-[-0.02em]">{s.name}</h3>
                <p className="mt-2 text-[14.5px] leading-relaxed text-ink/60">{s.text}</p>
                <div className="mt-6 flex flex-1 flex-col rounded-2xl p-4" style={{ background: 'color-mix(in srgb, var(--tone) 7%, transparent)' }}>
                  {viz[s.key]}
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal className="mt-6 text-center font-mono text-[11.5px] tracking-[0.06em] text-ink/45">Every figure on these cards is fetched live from the running API and computed from the organizers’ Data_Pack.</Reveal>
        </Section>

        {/* ---------- 02 intelligence ---------- */}
        <Section id="intelligence" tinted>
          <SectionHead
            index="02"
            label="Intelligence and fusion"
            to="/app/intelligence"
            page="intelligence"
            title={
              <>
                Four roles argue. One policy <Em>decides.</Em>
              </>
            }
          >
            Each role scores a DMA on its own evidence and reports its own confidence. A dedicated fusion layer weighs them, resolves the disagreements with named rules, and emits a rank, a confidence and, when it should, review_required.
          </SectionHead>

          <div className="mt-14 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {ROLES.map((r, i) => (
              <Reveal key={r.name} delay={i * 0.08} className="card card-lift relative flex flex-col overflow-hidden rounded-3xl p-6" style={tone(r.tone)}>
                <span className="absolute inset-x-0 top-0 h-1" style={{ background: 'var(--tone)' }} />
                <div className="flex items-center justify-between">
                  <span className="chip-icon size-11">
                    <r.icon className="size-5" />
                  </span>
                  <span className="font-mono text-[11px] font-medium tracking-[0.14em]" style={{ color: 'var(--tone)' }}>
                    ROLE {i + 1}
                  </span>
                </div>
                <h3 className="mt-6 text-[21px] font-semibold tracking-[-0.02em]">{r.name}</h3>
                <p className="mt-3 flex-1 text-[14.5px] leading-relaxed text-ink/65">{r.emits}</p>
                <div className="mt-5 flex flex-wrap gap-1.5">
                  {r.how.map((h) => (
                    <span key={h} className="rounded-full border border-ink/10 bg-ink/[0.03] px-2.5 py-1 font-mono text-[10.5px] text-ink/65">
                      {h}
                    </span>
                  ))}
                </div>
              </Reveal>
            ))}
          </div>

          <Confluence />

          <Reveal className="bg-brand mt-5 rounded-[28px] p-[1.5px] shadow-[0_30px_60px_-30px_var(--color-accent)] lg:mt-0">
            <div className="rounded-[26.5px] bg-surface p-6 md:p-9">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <span className="bg-brand grid size-12 place-items-center rounded-2xl">
                    <GitMerge className="size-6" />
                  </span>
                  <div>
                    <h3 className="text-[24px] font-semibold tracking-[-0.02em]">Fusion policy layer</h3>
                    <p className="text-[14px] text-ink/55">Named, versioned rules. Every rule that fires is shown to the operator.</p>
                  </div>
                </div>
                <span className="rounded-full border border-accent/30 bg-accent/[0.07] px-3 py-1.5 font-mono text-[11px] font-medium text-accent">12 rules in the policy · 3 shown</span>
              </div>
              <div className="mt-8 grid gap-4 md:grid-cols-3">
                {RULES.map(([id, when, then]) => (
                  <div key={id} className="rounded-2xl border border-ink/[0.08] bg-ink/[0.02] p-5">
                    <div className="flex items-center gap-2 font-mono text-[11px] font-semibold tracking-[0.1em]">
                      <span className="bg-brand rounded-md px-2 py-0.5">{id}</span>
                      <span className="text-ink/45">IF</span>
                    </div>
                    <p className="mt-3 text-[16px] font-semibold tracking-[-0.01em]">{when}</p>
                    <p className="mt-3 flex gap-2 text-[14px] leading-relaxed text-ink/65">
                      <ArrowRight className="mt-1 size-4 shrink-0 text-accent" />
                      {then}
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-7 flex flex-wrap items-center gap-2 border-t border-ink/[0.08] pt-6">
                <span className="label mr-2">Emits per DMA</span>
                {OUTPUTS.map((o) => (
                  <span key={o} className="flex items-center gap-1.5 rounded-full border border-ink/10 px-3 py-1.5 font-mono text-[11.5px] text-ink/75">
                    <Check className="size-3.5 text-ok" />
                    {o}
                  </span>
                ))}
              </div>
            </div>
          </Reveal>
        </Section>

        {/* ---------- 03 honest queue ---------- */}
        <Section id="preview">
          <div className="grid items-start gap-14 lg:grid-cols-[0.8fr_1.2fr]">
            <SectionHead
              index="03"
              label="Explainable by default"
              title={
                <>
                  It says what it knows. And what it <Em>doesn’t.</Em>
                </>
              }
            >
              Every recommendation opens to the evidence behind it, computed from the data and nothing else. When a pressure feed goes stale, the rule that stops the platform from showing high certainty on old data caps the confidence and freezes the rank, and the card says so.
            </SectionHead>
            <PriorityPreview q={queue} />
          </div>
        </Section>

        {/* ---------- 04 scenarios ---------- */}
        <Section id="scenarios" tinted>
          <SectionHead
            index="04"
            label="Scenario replay"
            to="/app/scenarios"
            page="scenarios"
            title={
              <>
                Rehearsed for the nights that go <Em>wrong.</Em>
              </>
            }
          >
            The organizers’ five replay bundles load with one click or one API call, alone or stacked on the same baseline.
          </SectionHead>
          <div className="mt-14 grid gap-5 lg:grid-cols-6">
            {SCENARIOS.map((s, i) => (
              <Reveal key={s.id} delay={i * 0.06} className={`card card-lift relative flex flex-col overflow-hidden rounded-3xl p-6 md:p-7 ${s.pick ? 'lg:col-span-3' : 'lg:col-span-2'}`} style={tone(s.tone)}>
                <span className="pointer-events-none absolute -top-7 -right-2 font-display text-[150px] leading-none font-extrabold opacity-[0.07] select-none" style={{ color: 'var(--tone)' }} aria-hidden="true">
                  {s.id}
                </span>
                <div className="flex items-center gap-3">
                  <span className="chip-icon size-11">
                    <s.icon className="size-5" />
                  </span>
                  <span className="font-mono text-[12px] font-semibold tracking-[0.12em]" style={{ color: 'var(--tone)' }}>
                    SCENARIO {s.id}
                  </span>
                  {s.pick && <span className="bg-brand ml-auto rounded-full px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.1em]">LIVE DEMO PICK</span>}
                </div>
                <h3 className={`mt-6 font-semibold tracking-[-0.02em] ${s.pick ? 'text-[25px] leading-tight' : 'text-[20px] leading-snug'}`}>{s.condition}</h3>
                <p className="mt-3 flex-1 text-[15px] leading-relaxed text-ink/65">{s.behaviour}</p>
                <p className="mt-6 font-mono text-[11px] text-ink/45">{s.file}</p>
              </Reveal>
            ))}
          </div>
        </Section>

        {/* ---------- 05 humans own every case ---------- */}
        <Section id="cases">
          <SectionHead
            index="05"
            label="Case workflow"
            to="/app/cases"
            page="cases"
            title={
              <>
                The platform recommends. A person <Em>owns it.</Em>
              </>
            }
          >
            Every case has an owner, a next step, a status and an audit trail that records who did what, when, and on which evidence.
          </SectionHead>

          <div className="mt-14 grid gap-5 md:grid-cols-3">
            {PEOPLE.map((p, i) => (
              <Reveal key={p.who} delay={i * 0.08} className="card card-lift flex items-start gap-4 rounded-3xl p-6" style={tone(p.tone)}>
                <span className="chip-icon size-12 shrink-0 !rounded-full">
                  <p.icon className="size-5" />
                </span>
                <div>
                  <h3 className="text-[18px] font-semibold tracking-[-0.01em]">{p.who}</h3>
                  <p className="mt-1.5 text-[14.5px] leading-relaxed text-ink/60">{p.need}</p>
                </div>
              </Reveal>
            ))}
          </div>

          <Reveal className="card mt-5 rounded-3xl p-6 md:p-8">
            <ol className="grid gap-y-6 sm:grid-cols-4 lg:grid-cols-7">
              {FLOW.map((step, i) => (
                <li key={step} className="relative flex items-center gap-3 lg:flex-col lg:items-start">
                  {i < FLOW.length - 1 && <span className="bg-brand absolute top-5 left-10 hidden h-0.5 w-[calc(100%-2.5rem)] opacity-30 lg:block" aria-hidden="true" />}
                  <span className={`relative grid size-10 shrink-0 place-items-center rounded-full font-mono text-[13px] font-semibold ${i < 3 ? 'bg-brand' : 'border-2 border-accent/40 bg-surface text-accent'}`}>{i + 1}</span>
                  <span className="text-[15px] font-semibold tracking-[-0.01em]">{step}</span>
                </li>
              ))}
            </ol>
            <p className="mt-6 border-t border-ink/[0.08] pt-5 text-[13.5px] text-ink/55">
              <span className="bg-brand mr-2 inline-block size-2.5 rounded-full align-middle" />
              Steps 1 to 3 are the platform’s. From step 4 on, a named person acts and the audit trail records it.
            </p>
          </Reveal>

          <div className="mt-5 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {NEVER.map((line, i) => (
              <Reveal key={line} delay={i * 0.06} className="flex items-center gap-3 rounded-2xl border border-crit/20 bg-crit/[0.05] p-5 text-[15px] font-semibold tracking-[-0.01em]">
                <Ban className="size-5 shrink-0 text-crit" />
                {line}
              </Reveal>
            ))}
          </div>
        </Section>

        {/* ---------- 06 deployed, observable ---------- */}
        <Section id="status" tinted>
          <div className="grid items-center gap-14 lg:grid-cols-2">
            <SectionHead
              index="06"
              label="Deploy and observe"
              to="/app/health"
              page="status"
              title={
                <>
                  One command. Then it tells you how it’s <Em>doing.</Em>
                </>
              }
            >
              The whole platform starts from Docker Compose and reports its own health. The last block in the terminal is the response this page got from the running API.
            </SectionHead>

            {/* a terminal stays dark in both themes */}
            <Reveal className="overflow-hidden rounded-3xl border border-white/10 bg-[#07131f] text-[#d7e6f2] shadow-[0_40px_80px_-40px_rgb(3_8_15/0.7)]">
              <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3.5">
                <span className="size-3 rounded-full bg-[#ff6257]" />
                <span className="size-3 rounded-full bg-[#ffb23e]" />
                <span className="size-3 rounded-full bg-[#3ddc97]" />
                <span className="ml-3 font-mono text-[12px] text-white/45">probaho: control room</span>
                <span className="ml-auto flex items-center gap-2 font-mono text-[12px]" style={{ color: online ? '#3ddc97' : down ? '#ff6257' : '#9fb3c8' }}>
                  <span className="size-2 rounded-full bg-current" />
                  {statusText}
                </span>
              </div>
              <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-[1.9] md:p-7" aria-live="polite">
                <span className="text-[#4fd8ff]">$</span> docker compose up --build{'\n'}
                <span className="text-[#4fd8ff]">$</span> curl localhost:8080/api/health{'\n'}
                {health ? (
                  <>
                    {'{\n'}
                    {'  '}"status": <span className="text-[#3ddc97]">"{down ? 'unreachable' : health.status}"</span>,{'\n'}
                    {'  '}"version": <span className="text-[#ffd27a]">"{health.version}"</span>, "phase": <span className="text-[#ffd27a]">{health.phase}</span>,{'\n'}
                    {'  '}"uptime_s": <span className="text-[#ffd27a] tabular-nums">{health.uptime_s}</span>,{'\n'}
                    {'  '}"data_pack": {'{'} "dmas": <span className="text-[#ffd27a]">{health.data_pack.dmas}</span>, "scenarios": <span className="text-[#ffd27a]">{health.data_pack.scenarios}</span>, "schemas": <span className="text-[#ffd27a]">{health.data_pack.schemas}</span> {'}'}
                    {'\n}'}
                  </>
                ) : (
                  down ? (
                  <span className="text-white/60">curl: (7) could not reach the API</span>
                ) : (
                  <span className="block space-y-2.5 py-1.5" aria-busy="true">
                    {['w-3', 'w-56', 'w-44', 'w-52', 'w-72', 'w-3'].map((w, i) => (
                      <span key={i} className={`block h-3 animate-pulse rounded bg-white/10 ${w}`} />
                    ))}
                  </span>
                )
                )}
              </pre>
            </Reveal>
          </div>
        </Section>

        {/* ---------- closing band ---------- */}
        <div className="mx-auto max-w-[1320px] px-5 pt-16 pb-10 md:px-12 md:pt-24">
          <Reveal className="bg-brand rounded-[28px] p-[1.5px] shadow-[0_30px_60px_-30px_var(--color-accent)]">
            <div className="flex flex-wrap items-center justify-between gap-6 rounded-[26.5px] bg-surface p-6 text-ink md:p-9">
              <div className="max-w-xl">
                <h2 className="text-[26px] leading-tight font-semibold tracking-[-0.025em] md:text-[30px]">Open the console</h2>
                <p className="mt-2 text-[15px] leading-relaxed text-ink/65">The command center shows the ranked queue from the data above. Cases, scenario replays and system status are one click from there.</p>
                <div className="mt-4 flex flex-wrap gap-x-6">
                  {[
                    ['/app/cases', 'Review cases'],
                    ['/app/scenarios', 'Replay a scenario'],
                    ['/app/health', 'Check system status'],
                  ].map(([to, label]) => (
                    <Link key={to} to={to} className="inline-flex h-10 items-center text-[14.5px] font-semibold text-accent underline underline-offset-4 hover:text-ink">
                      {label}
                    </Link>
                  ))}
                  <a href="/atlas/" className="inline-flex h-10 items-center text-[14.5px] font-semibold text-accent underline underline-offset-4 hover:text-ink">
                    Watch the pipeline simulation
                  </a>
                </div>
              </div>
              <Link to="/app/command" className="group bg-brand flex h-13 items-center gap-3 rounded-xl pr-2.5 pl-6 text-[15px] font-semibold shadow-[0_14px_30px_-10px_var(--color-accent)] transition-transform duration-200 hover:-translate-y-0.5 active:scale-[0.97]">
                Open the command center
                <span className="grid size-8 place-items-center rounded-lg bg-white/20 transition-transform duration-300 group-hover:translate-x-0.5">
                  <ArrowRight className="size-4" />
                </span>
              </Link>
            </div>
          </Reveal>
        </div>
      </main>

      <footer className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-5 py-10 text-[13.5px] text-ink/55 md:px-12">
        <p className="flex items-center gap-2.5 font-semibold text-ink/80">
          <span className="bg-brand grid size-7 place-items-center rounded-lg">
            <Mark className="size-4" />
          </span>
          Probaho · Team GTA VII
        </p>
        <p>Champion of NSUCEC NeuraHack 2026. All data is synthetic; nothing here maps to real utility assets.</p>
      </footer>
    </DownContext.Provider>
  )
}
