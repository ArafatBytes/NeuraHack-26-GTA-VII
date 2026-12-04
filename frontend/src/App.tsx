import {
  Activity, ArrowDown, ArrowRight, ArrowUpRight, Ban, ChartLine, Check, CircleCheckBig, ClipboardList, Clock, Droplets, Gauge, GitMerge, HardHat,
  Headset, MapPin, Megaphone, MessagesSquare, Microscope, Moon, Receipt, Scale, Sun, ThermometerSun, WifiOff, type LucideIcon,
} from 'lucide-react'
import { motion } from 'motion/react'
import { Component, lazy, Suspense, useEffect, useState, type CSSProperties, type ReactNode } from 'react'

const HeroScene = lazy(() => import('./HeroScene'))

const EASE = [0.16, 1, 0.3, 1] as const
const tone = (name: string) => ({ '--tone': `var(--color-${name})` }) as CSSProperties

/* ---------- live backend status ---------- */

type Health = {
  status: string
  version: string
  phase: number
  uptime_s: number
  data_pack: { found: boolean; dmas: number; scenarios: number; schemas: number }
}

function useHealth() {
  const [health, setHealth] = useState<Health | null>(null)
  const [down, setDown] = useState(false)
  useEffect(() => {
    let alive = true
    const poll = () =>
      fetch('/api/health')
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then((h: Health) => alive && (setHealth(h), setDown(false)))
        .catch(() => alive && setDown(true))
    poll()
    const id = setInterval(poll, 10_000)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [])
  return { health, down }
}

/* ---------- theme: light by default, remembered per browser ---------- */

type Theme = 'light' | 'dark'

function useTheme() {
  // index.html has already set data-theme before first paint; start from that
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      localStorage.setItem('probaho-theme', theme)
    } catch {
      /* private mode: the choice just does not persist */
    }
  }, [theme])
  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) }
}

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

function Mark({ className = 'size-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 4c4.6 5.4 7.6 9.3 7.6 13.2a7.6 7.6 0 0 1-15.2 0C8.4 13.3 11.4 9.4 16 4Z" strokeWidth="2" />
      <path d="M12 18.5h2.4l1.6-3.2 2 5.4 1.4-2.2H21" strokeWidth="1.6" />
    </svg>
  )
}

const Em = ({ children }: { children: ReactNode }) => <em className="text-brand pr-[0.08em] font-serif font-normal tracking-[-0.01em]">{children}</em>

function SectionHead({ index, label, title, children }: { index: string; label: string; title: ReactNode; children?: ReactNode }) {
  return (
    <Reveal className="max-w-3xl">
      <p className="label flex items-center gap-3">
        <span className="bg-brand rounded-full px-2.5 py-1 text-[11px] tracking-[0.1em]">{index}</span>
        {label}
      </p>
      <h2 className="mt-6 text-[clamp(2.1rem,4.6vw,3.9rem)] leading-[1.02] font-semibold tracking-[-0.035em]">{title}</h2>
      {children && <p className="mt-6 max-w-xl text-[17px] leading-[1.7] text-ink/65">{children}</p>}
    </Reveal>
  )
}

const Section = ({ id, tinted, children }: { id: string; tinted?: boolean; children: ReactNode }) => (
  <section id={id} className={`relative ${tinted ? 'border-y border-ink/[0.07] bg-panel' : ''}`}>
    <div className="dots pointer-events-none absolute inset-0" aria-hidden="true" />
    <div className="relative mx-auto max-w-[1320px] px-5 py-24 md:px-12 md:py-36">{children}</div>
  </section>
)

/* ---------- 01 signals: every figure below is a row of Data_Pack/samples ---------- */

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

/** One more real row, pinned to the bottom of the visual. */
const Foot = ({ children }: { children: ReactNode }) => <p className="mt-auto border-t border-ink/10 pt-3 font-mono text-[10.5px] leading-relaxed text-ink/60">{children}</p>

function FlowViz() {
  // night_flow_kl_h for DMA-GUL-014, 28 Nov to 1 Dec
  const pts = [[20, 69], [86, 55], [152, 44], [218, 18]] as const
  const line = pts.map(([x, y]) => `${x},${y}`).join(' L')
  return (
    <>
      <Metric value="+18%" caption="night flow vs baseline · DMA-GUL-014" />
      <svg viewBox="0 0 240 96" className="w-full" role="img" aria-label="Night flow in DMA-GUL-014 rising from 18.2 to 21.5 kilolitres per hour over four days, 18 percent above baseline">
      <defs>
        <linearGradient id="flowFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--tone)" stopOpacity="0.35" />
          <stop offset="1" stopColor="var(--tone)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1="12" x2="228" y1="69" y2="69" stroke="currentColor" strokeOpacity="0.3" strokeDasharray="3 4" />
      <text x="12" y="84" fontSize="9" fill="currentColor" fillOpacity="0.55" fontFamily="var(--font-mono)">baseline 18.2</text>
      <path d={`M${line} L218,90 L20,90 Z`} fill="url(#flowFill)" />
      <motion.path d={`M${line}`} fill="none" stroke="var(--tone)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 1.4, ease: 'easeOut' }} />
      {pts.map(([x, y]) => (
        <circle key={x} cx={x} cy={y} r="3.2" fill="var(--color-surface)" stroke="var(--tone)" strokeWidth="2" />
      ))}
      <text x="212" y="10" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--tone)" fontFamily="var(--font-mono)">21.5 kL/h</text>
      </svg>
      <Foot>apparent loss 35 → 72 kL/day over the same four days</Foot>
    </>
  )
}

function PressureViz() {
  const rows = [['MDP-007', 128, 'high', 'crit'], ['GUL-014', 142, 'medium', 'warn'], ['DHN-003', 155, 'low', 'ok']] as const
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <Metric value="128 kPa" caption="lowest reading · 3 events on file" />
      {rows.map(([dma, kpa, sev, c], i) => (
        <div key={dma} className="grid grid-cols-[64px_1fr_auto] items-center gap-2.5 font-mono text-[11px]">
          <span className="text-ink/60">{dma}</span>
          <span className="h-2 overflow-hidden rounded-full bg-ink/[0.08]">
            <motion.span className="block h-full rounded-full" style={{ background: 'var(--tone)' }} initial={{ width: 0 }} whileInView={{ width: `${(kpa / 160) * 100}%` }} viewport={{ once: true }} transition={{ duration: 1, delay: i * 0.12, ease: EASE }} />
          </span>
          <span className="flex items-center gap-1.5 text-ink/80">
            {kpa} kPa
            <span className="rounded px-1 py-px text-[9.5px] font-semibold uppercase" style={{ color: `var(--color-${c})`, background: `color-mix(in srgb, var(--color-${c}) 14%, transparent)` }}>
              {sev}
            </span>
          </span>
        </div>
      ))}
      <Foot>PE-4401 in GUL-014 has no end time: still ongoing</Foot>
    </div>
  )
}

function OpsViz() {
  const rows = [['WO-8831', 36], ['WO-9155', 48], ['WO-9012', 72], ['WO-9100', 120]] as const
  return (
    <div className="flex flex-1 flex-col gap-2.5">
      <Metric value="13 days" caption="WO-8831 open · SLA hours left below" />
      {rows.map(([wo, sla], i) => (
        <div key={wo} className="grid grid-cols-[62px_1fr_40px] items-center gap-2.5 font-mono text-[11px]">
          <span className={i === 0 ? 'font-semibold text-ink' : 'text-ink/60'}>{wo}</span>
          <span className="h-2 overflow-hidden rounded-full bg-ink/[0.08]">
            <motion.span className="block h-full rounded-full" style={{ background: 'var(--tone)', opacity: i === 0 ? 1 : 0.45 }} initial={{ width: 0 }} whileInView={{ width: `${(sla / 120) * 100}%` }} viewport={{ once: true }} transition={{ duration: 1, delay: i * 0.1, ease: EASE }} />
          </span>
          <span className="text-right text-ink/75">{sla} h</span>
        </div>
      ))}
      <Foot>crews.csv: one night acoustic crew available, CREW-N1</Foot>
    </div>
  )
}

function VoiceViz() {
  const bubble = 'rounded-2xl rounded-bl-sm border px-3 py-2 text-[12.5px] leading-snug'
  return (
    <div className="space-y-2">
      <Metric value="3 → 2" caption="reports in, independent voices out" />
      <div className={`${bubble} border-ink/10 bg-surface`}>
        <p lang="bn" className="font-bn text-[14px]">মোহাম্মদপুর বেড়িবাধে পানির চাপ খুব কম</p>
        <p className="mt-1 font-mono text-[9.5px] tracking-wide text-ink/50 uppercase">RPT-1001 · bn · social</p>
      </div>
      <div className={`${bubble} border-ink/10 bg-surface`}>
        <p>Low pressure near Beribadh WASA line</p>
        <p className="mt-1 font-mono text-[9.5px] tracking-wide text-ink/50 uppercase">RPT-1002 · en · app</p>
      </div>
      <div className={`${bubble} border-dashed border-ink/20 opacity-70`}>
        <p lang="bn" className="font-bn text-[14px]">বেড়িবাধে পানি আসে না পুরো রাত</p>
        <p className="mt-1 font-mono text-[9.5px] tracking-wide uppercase" style={{ color: 'var(--tone)' }}>RPT-1003 · duplicate of RPT-1001</p>
      </div>
    </div>
  )
}

const SIGNALS: { name: string; text: string; tone: string; icon: LucideIcon; source: string; viz: ReactNode }[] = [
  { name: 'Night-flow drift', text: 'Overnight minimum flow creeping up against each DMA’s own 28-day baseline.', tone: 'flow', icon: ChartLine, source: 'dma_metrics.csv', viz: <FlowViz /> },
  { name: 'Pressure events', text: 'Low-pressure episodes — trusted only while the sensor feed is alive.', tone: 'pressure', icon: Gauge, source: 'pressure_events.csv', viz: <PressureViz /> },
  { name: 'Ageing work orders', text: 'Suspected-leak tickets open for days while their SLA hours run out.', tone: 'ops', icon: ClipboardList, source: 'work_orders.csv', viz: <OpsViz /> },
  { name: 'Citizen reports', text: 'Bangla, English and Banglish complaints: duplicated, vague, sometimes viral.', tone: 'voice', icon: MessagesSquare, source: 'citizen_reports.csv', viz: <VoiceViz /> },
]

/* ---------- 02 intelligence ---------- */

const ROLES: { icon: LucideIcon; name: string; tone: string; how: string[]; emits: string }[] = [
  { icon: Activity, name: 'Temporal / NRW anomaly', tone: 'flow', how: ['Robust baseline', 'CUSUM drift', 'Isolation forest'], emits: 'Tells physical loss from a billing-batch artifact or a heat-demand surge.' },
  { icon: Gauge, name: 'Hydraulic stress', tone: 'pressure', how: ['Pressure vs demand', 'Work-order age', 'SLA'], emits: 'Scores stress, and freezes its own vote when a sensor goes stale.' },
  { icon: MessagesSquare, name: 'Citizen-report NLP', tone: 'voice', how: ['Language detection', 'Dedup', 'Landmark → DMA'], emits: 'Counts independent voices, not reposts. Ambiguous places go to a human.' },
  { icon: Scale, name: 'Impact ranker', tone: 'ops', how: ['Multi-criteria score', 'Crew assignment'], emits: 'Weighs clinics, schools, population and the one crew that is free.' },
]

const RULES = [
  ['F2', 'Reports spike, SCADA flat', 'Verification first. Hydraulic confidence lowered. review_required.'],
  ['F3', 'Consumption jumps, inflow does not', 'Billing artifact. Loss estimate frozen. No crew sent.'],
  ['F6', 'Pressure feed stale', 'Degraded mode for that DMA only. Confidence capped. Rank frozen.'],
] as const

const OUTPUTS = ['rank', 'confidence 0–1', 'review_required', 'next safe step', 'alternatives considered'] as const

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

/* ---------- 03 interactive preview of one queue item ---------- */

function PriorityPreview() {
  const [stale, setStale] = useState(false)
  const [bn, setBn] = useState(false)
  const rows: [LucideIcon, string, ReactNode][] = [
    [Activity, 'Pattern', 'Night-flow uplift + report cluster'],
    [ChartLine, 'Evidence', '+18% vs 28-day baseline · 3 reports in 6 h (2 independent) · WO-8831 open 13 d'],
    [MapPin, 'Impact', 'Apparent loss 42–72 kL/day · clinic within 400 m'],
    [HardHat, 'Next step', 'Acoustic crew — verify before excavation'],
    [Clock, 'Caveat', stale ? <span className="font-medium text-warn">Pressure feed stale since 14:32 UTC — confidence capped, rank frozen</span> : 'None. All feeds live.'],
  ]
  const toggle = 'rounded-md px-3 py-1.5 text-[12.5px] font-medium transition-colors duration-200'
  const level = stale ? 2 : 3
  return (
    <Reveal className="card rounded-3xl p-5 md:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="label">Queue item · Data_Pack baseline values</p>
        <div className="flex gap-2">
          <div className="flex rounded-lg border border-ink/10 bg-ink/[0.03] p-0.5" role="group" aria-label="Pressure feed state">
            <button type="button" aria-pressed={!stale} onClick={() => setStale(false)} className={`${toggle} ${!stale ? 'bg-surface text-ink shadow-sm' : 'text-ink/55 hover:text-ink'}`}>
              Feed live
            </button>
            <button type="button" aria-pressed={stale} onClick={() => setStale(true)} className={`${toggle} ${stale ? 'bg-warn/15 text-warn' : 'text-ink/55 hover:text-ink'}`}>
              Feed stale
            </button>
          </div>
          <button type="button" aria-pressed={bn} onClick={() => setBn(!bn)} className={`${toggle} border font-bn ${bn ? 'bg-brand border-transparent' : 'border-ink/10 text-ink/60 hover:text-ink'}`}>
            বাংলা
          </button>
        </div>
      </div>

      <div className="mt-7 flex flex-wrap items-end justify-between gap-4 border-b border-ink/10 pb-6">
        <div className="flex items-center gap-4">
          <span className="bg-brand grid size-12 place-items-center rounded-2xl">
            <Droplets className="size-6" />
          </span>
          <div>
            <p className="font-mono text-[11.5px] font-medium tracking-[0.14em] text-ink/50">PRIORITY CASE</p>
            <h3 className="text-[26px] leading-tight font-semibold tracking-[-0.02em]">DMA-GUL-014</h3>
            <p className="text-[14px] text-ink/55">Mohammadpur Beribadh</p>
          </div>
        </div>
        <div className="sm:text-right">
          <p className="font-mono text-[11.5px] font-medium tracking-[0.14em] text-ink/50">CONFIDENCE</p>
          <p className={`font-display text-[26px] leading-tight font-semibold tracking-[-0.02em] transition-colors duration-300 ${stale ? 'text-warn' : 'text-accent'}`}>{stale ? 'Medium · review required' : 'High'}</p>
          <div className="mt-2 flex gap-1 sm:justify-end" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <span key={n} className={`h-1.5 w-9 rounded-full transition-colors duration-300 ${n <= level ? (stale ? 'bg-warn' : 'bg-accent') : 'bg-ink/10'}`} />
            ))}
          </div>
        </div>
      </div>

      {bn ? (
        <p lang="bn" className="mt-6 font-bn text-[18px] leading-[1.9] text-ink/85">
          মোহাম্মদপুরের বেড়িবাঁধ এলাকায় গত ৬ ঘণ্টায় পানির চাপ কম থাকার ৩টি অভিযোগ এসেছে। DMA-GUL-014 এলাকায় রাতে পানির প্রবাহ স্বাভাবিকের চেয়ে ১৮% বেশি।{' '}
          {stale && <span className="font-medium text-warn">পানির চাপ মাপার সেন্সর থেকে তথ্য আসতে দেরি হচ্ছে। তাই এই মূল্যায়নের ওপর আস্থা মাঝারি। </span>}
          পরবর্তী নিরাপদ পদক্ষেপ হলো শব্দ শনাক্তকারী যন্ত্র দিয়ে পাইপে লিক আছে কি না যাচাই করতে মাঠে দল পাঠানো।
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
        <Headset className="size-4" />A person still decides: whether to send the crew, and whether to excavate.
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
const NAV = [['Signals', '#signals'], ['Intelligence', '#intelligence'], ['Scenarios', '#scenarios'], ['Status', '#status']] as const
const STATS = [['8', 'DMAs under watch', 'flow'], ['4 + 1', 'intelligence roles, one fusion policy', 'pressure'], ['5', 'replayable failure scenarios', 'ops'], ['BN · EN', 'and Banglish citizen reports', 'voice']] as const

/* ---------- page ---------- */

export default function App() {
  const { health, down } = useHealth()
  const { theme, toggle } = useTheme()
  const online = !!health && !down
  const statusText = online ? 'API online' : down ? 'API unreachable' : 'Checking API'
  const dotColor = online ? 'var(--color-ok)' : down ? 'var(--color-crit)' : 'color-mix(in srgb, var(--color-ink) 40%, transparent)'
  const dot = <span className={`size-2 rounded-full ${online ? 'animate-pulse-dot' : ''}`} style={{ background: dotColor, boxShadow: online ? `0 0 0 0 ${dotColor}` : undefined }} />

  return (
    <>
      <div className="grain" aria-hidden="true" />

      <header className="fixed inset-x-0 top-0 z-50 px-4 pt-4 md:px-8">
        <motion.nav aria-label="Primary" initial={{ opacity: 0, y: -16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: EASE }} className="glass mx-auto flex h-14 max-w-[1320px] items-center justify-between rounded-2xl pr-2 pl-4">
          <a href="#top" className="flex items-center gap-2.5" aria-label="Probaho, back to top">
            <span className="bg-brand grid size-8 place-items-center rounded-lg">
              <Mark className="size-5" />
            </span>
            <span className="font-display text-[19px] font-bold tracking-[-0.03em]">Probaho</span>
            <span lang="bn" className="hidden font-bn text-[15px] text-ink/45 sm:inline">
              প্রবাহ
            </span>
          </a>
          <div className="hidden items-center gap-1 md:flex">
            {NAV.map(([label, href]) => (
              <a key={href} href={href} className="rounded-lg px-3.5 py-2 text-[14px] font-medium text-ink/65 transition-colors duration-200 hover:bg-ink/[0.05] hover:text-ink">
                {label}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <a href="#status" className="flex h-10 items-center gap-2.5 rounded-xl border border-ink/10 px-3.5 text-[13px] font-medium text-ink/80 transition-colors duration-200 hover:border-ink/25 hover:text-ink">
              {dot}
              {statusText}
            </a>
            <button
              type="button"
              onClick={toggle}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="grid size-10 place-items-center rounded-xl border border-ink/10 text-ink/70 transition-colors duration-200 hover:border-ink/25 hover:text-ink"
            >
              {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
          </div>
        </motion.nav>
      </header>

      <main>
        {/* ---------- hero ---------- */}
        <section id="top" className="relative flex min-h-[max(100dvh,940px)] flex-col overflow-hidden md:min-h-dvh">
          <div className="absolute inset-0">
            <SceneBoundary>
              <Suspense fallback={null}>
                <HeroScene dark={theme === 'dark'} />
              </Suspense>
            </SceneBoundary>
          </div>
          <div className="hero-scrim pointer-events-none absolute inset-0" />

          <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-[1320px] flex-1 flex-col justify-end px-5 pt-28 pb-8 md:px-12 md:pb-10">
            <Rise delay={0.15}>
              <p className="label flex items-center gap-3">
                <span className="bg-brand h-0.5 w-8 rounded-full" />
                NSUCEC NeuraHack 2026<span className="hidden sm:inline"> · NRW command platform</span>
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
                Probaho fuses night-flow drift, pressure stress and citizen reports into one ranked, explained queue — and tells the control room how sure it is before the only free crew rolls out.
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
              {STATS.map(([n, l, t]) => (
                <div key={l} style={tone(t)}>
                  <p className="font-display text-[30px] leading-none font-semibold tracking-[-0.03em] tabular-nums" style={{ color: 'var(--tone)' }}>
                    {n}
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
            title={
              <>
                Four signals. All of them <Em>imperfect.</Em> One crew.
              </>
            }
          >
            A city loses water before it is ever billed. Tonight complaints climb in one ward, night flow has drifted for a week in another, a billing batch has thrown a third off its readings — and a single acoustic crew is free.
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
                  {s.viz}
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal className="mt-6 text-center font-mono text-[11.5px] tracking-[0.06em] text-ink/45">Every figure on these cards is a row from the organizers’ Data_Pack/samples.</Reveal>
        </Section>

        {/* ---------- 02 intelligence ---------- */}
        <Section id="intelligence" tinted>
          <SectionHead
            index="02"
            label="Intelligence and fusion"
            title={
              <>
                Four roles argue. One policy <Em>decides.</Em>
              </>
            }
          >
            Each role scores a DMA on its own evidence and reports its own confidence. A dedicated fusion layer weighs them, resolves the disagreements with named rules, and emits a rank, a confidence and — when it should — review_required.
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
                <span className="rounded-full border border-accent/30 bg-accent/[0.07] px-3 py-1.5 font-mono text-[11px] font-medium text-accent">12 rules · 3 shown</span>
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
              Every recommendation opens to its evidence, its impact and its next safe step. Switch the pressure feed to stale and watch the confidence fall — the platform never shows high certainty on old data.
            </SectionHead>
            <PriorityPreview />
          </div>
        </Section>

        {/* ---------- 04 scenarios ---------- */}
        <Section id="scenarios" tinted>
          <SectionHead
            index="04"
            label="Scenario replay"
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
              Steps 1–3 are the platform’s. From step 4 on, a named person acts and the audit trail records it.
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
              title={
                <>
                  One command. Then it tells you how it’s <Em>doing.</Em>
                </>
              }
            >
              The whole platform starts from Docker Compose and reports its own health. The terminal beside this text is not a picture: its last block is this page asking the running API right now.
            </SectionHead>

            {/* a terminal stays dark in both themes */}
            <Reveal className="overflow-hidden rounded-3xl border border-white/10 bg-[#07131f] text-[#d7e6f2] shadow-[0_40px_80px_-40px_rgb(3_8_15/0.7)]">
              <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3.5">
                <span className="size-3 rounded-full bg-[#ff6257]" />
                <span className="size-3 rounded-full bg-[#ffb23e]" />
                <span className="size-3 rounded-full bg-[#3ddc97]" />
                <span className="ml-3 font-mono text-[12px] text-white/45">probaho — control room</span>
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
                  <span className="text-white/45">{down ? 'curl: (7) could not reach the API' : 'waiting for the API…'}</span>
                )}
              </pre>
            </Reveal>
          </div>
        </Section>
      </main>

      <footer className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-5 py-10 text-[13.5px] text-ink/55 md:px-12">
        <p className="flex items-center gap-2.5 font-semibold text-ink/80">
          <span className="bg-brand grid size-7 place-items-center rounded-lg">
            <Mark className="size-4" />
          </span>
          Probaho · Team GTA VII
        </p>
        <p>Built for NSUCEC NeuraHack 2026. All data is synthetic; nothing here maps to real utility assets.</p>
      </footer>
    </>
  )
}
