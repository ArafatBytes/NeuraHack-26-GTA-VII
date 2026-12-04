import { Activity, ArrowDown, ArrowUpRight, Gauge, MessagesSquare, Moon, Scale, Sun } from 'lucide-react'
import { motion } from 'motion/react'
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'

const HeroScene = lazy(() => import('./HeroScene'))

const EASE = [0.16, 1, 0.3, 1] as const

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

function Reveal({ children, delay = 0, className }: { children: ReactNode; delay?: number; className?: string }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: 28 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.8, delay, ease: EASE }}
    >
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
      <path d="M16 4c4.6 5.4 7.6 9.300 7.600 13.200a7.600 7.600 0 0 1-15.200 0C8.400 13.300 11.400 9.400 16 4Z" strokeWidth="2" />
      <path d="M12 18.500h2.400l1.600-3.200 2 5.400 1.400-2.200H21" strokeWidth="1.600" />
    </svg>
  )
}

function SectionHead({ index, label, title, children }: { index: string; label: string; title: ReactNode; children?: ReactNode }) {
  return (
    <Reveal className="max-w-3xl">
      <p className="label">
        <span className="text-accent">[ {index} ]</span> {label}
      </p>
      <h2 className="mt-5 text-[clamp(2rem,4.4vw,3.6rem)] leading-[1.02] font-medium tracking-[-0.035em]">{title}</h2>
      {children && <p className="mt-6 max-w-xl text-[17px] leading-relaxed text-ink/60">{children}</p>}
    </Reveal>
  )
}

const Em = ({ children }: { children: ReactNode }) => <em className="font-serif font-normal tracking-[-0.01em] text-ink/70">{children}</em>

/* ---------- content (all figures trace to the problem statement or Data_Pack) ---------- */

const NAV = [
  ['Signals', '#signals'],
  ['Intelligence', '#intelligence'],
  ['Scenarios', '#scenarios'],
  ['Status', '#status'],
] as const

const STATS = [
  ['8', 'DMAs under watch'],
  ['4 + 1', 'intelligence roles, one fusion policy'],
  ['5', 'replayable failure scenarios'],
  ['BN · EN', 'and Banglish citizen reports'],
] as const

const SIGNALS = [
  ['Night-flow drift', 'Overnight minimum flow creeping up against each DMA’s own 28-day baseline.'],
  ['Pressure events', 'Low-pressure episodes — when the sensor feed is alive enough to trust.'],
  ['Ageing work orders', 'Suspected-leak tickets open for days, with SLA hours running out.'],
  ['Citizen reports', 'Bangla, English and Banglish complaints; duplicated, vague, sometimes viral.'],
] as const

const ROLES = [
  { icon: Activity, name: 'Temporal / NRW anomaly', how: 'Robust baseline · CUSUM drift · isolation forest', emits: 'Tells physical loss from a billing-batch artifact or a heat-demand surge.' },
  { icon: Gauge, name: 'Hydraulic stress', how: 'Pressure vs demand · work-order age · SLA', emits: 'Scores stress, and freezes its own vote when a sensor goes stale.' },
  { icon: MessagesSquare, name: 'Citizen-report NLP', how: 'Language detection · dedup · landmark → DMA', emits: 'Counts independent voices, not reposts. Ambiguous places go to a human.' },
  { icon: Scale, name: 'Impact ranker', how: 'Multi-criteria score · crew assignment under limits', emits: 'Weighs clinics, schools, population and the one crew that is free.' },
] as const

const RULES = [
  ['F2', 'Reports spike, SCADA flat', 'Verification first. Hydraulic confidence lowered. review_required.'],
  ['F3', 'Consumption jumps, inflow does not', 'Billing artifact. Loss estimate frozen. No crew sent.'],
  ['F6', 'Pressure feed stale', 'Degraded mode for that DMA only. Confidence capped. Rank frozen.'],
] as const

const SCENARIOS = [
  ['A', 'Billing-cycle consumption spike', 'Separates data artifact from physical loss and adjusts confidence.', false],
  ['B', 'Flood of duplicate reports, stable metrics', 'Report-driven suspicion, deduplicated, verification first.', true],
  ['C', 'Stale or delayed pressure ingest', 'Per-DMA degraded mode, timestamps shown, no false certainty.', true],
  ['D', 'Heat demand and a real leak in one DMA', 'One narrative, two causes, each with its share.', false],
  ['E', 'Work order closed, metrics normalize', 'Case closed in the audit trail, ranking refreshed.', false],
] as const

const FLOW = ['Detect', 'Explain', 'Prioritize', 'Assign', 'Acknowledge', 'Act', 'Resolve / escalate'] as const

const NEVER = ['Never operates a valve', 'Never changes a bill or a service', 'Never dispatches a crew by itself', 'Never calls a pattern theft'] as const

/* ---------- interactive preview of one queue item ---------- */

function PriorityPreview() {
  const [stale, setStale] = useState(false)
  const [bn, setBn] = useState(false)
  const rows: [string, ReactNode][] = [
    ['Pattern', 'Night-flow uplift + report cluster'],
    ['Evidence', '+18% vs 28-day baseline · 3 reports in 6 h (2 independent) · WO-8831 open 13 d'],
    ['Impact', 'Apparent loss 42–72 kL/day · clinic within 400 m'],
    ['Next step', 'Acoustic crew — verify before excavation'],
    ['Caveat', stale ? <span className="text-warn">Pressure feed stale since 14:32 UTC — confidence capped, rank frozen</span> : 'None. All feeds live.'],
  ]
  const toggle = 'rounded-[5px] px-3 py-1.5 text-[12px] transition-colors duration-200'
  return (
    <Reveal className="glass rounded-2xl p-5 md:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="label">Queue item · preview on Data_Pack baseline values</p>
        <div className="flex gap-2">
          <div className="flex rounded-md border border-ink/10 p-0.5" role="group" aria-label="Pressure feed state">
            <button type="button" aria-pressed={!stale} onClick={() => setStale(false)} className={`${toggle} ${!stale ? 'bg-ink/10 text-ink' : 'text-ink/50 hover:text-ink'}`}>
              Feed live
            </button>
            <button type="button" aria-pressed={stale} onClick={() => setStale(true)} className={`${toggle} ${stale ? 'bg-warn/15 text-warn' : 'text-ink/50 hover:text-ink'}`}>
              Feed stale
            </button>
          </div>
          <button type="button" aria-pressed={bn} onClick={() => setBn(!bn)} className={`${toggle} border border-ink/10 font-bn ${bn ? 'bg-ink/10 text-ink' : 'text-ink/50 hover:text-ink'}`}>
            বাংলা
          </button>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-end justify-between gap-4 border-b border-ink/10 pb-5">
        <div>
          <p className="font-mono text-[12px] tracking-[0.14em] text-ink/50">PRIORITY CASE</p>
          <p className="mt-1 text-2xl font-medium tracking-[-0.02em]">DMA-GUL-014</p>
          <p className="mt-0.5 text-[14px] text-ink/50">Mohammadpur Beribadh</p>
        </div>
        <div className="sm:text-right">
          <p className="font-mono text-[12px] tracking-[0.14em] text-ink/50">CONFIDENCE</p>
          <p className={`mt-1 text-2xl font-medium tracking-[-0.02em] transition-colors duration-300 ${stale ? 'text-warn' : 'text-accent'}`}>{stale ? 'Medium · review required' : 'High'}</p>
        </div>
      </div>

      {bn ? (
        <p lang="bn" className="mt-5 font-bn text-[17px] leading-[1.9] text-ink/85">
          মোহাম্মদপুরের বেড়িবাঁধ এলাকায় গত ৬ ঘণ্টায় পানির চাপ কম থাকার ৩টি অভিযোগ এসেছে। DMA-GUL-014 এলাকায় রাতে পানির প্রবাহ স্বাভাবিকের চেয়ে ১৮% বেশি।{' '}
          {stale && <span className="text-warn">পানির চাপ মাপার সেন্সর থেকে তথ্য আসতে দেরি হচ্ছে। তাই এই মূল্যায়নের ওপর আস্থা মাঝারি। </span>}
          পরবর্তী নিরাপদ পদক্ষেপ হলো শব্দ শনাক্তকারী যন্ত্র দিয়ে পাইপে লিক আছে কি না যাচাই করতে মাঠে দল পাঠানো।
        </p>
      ) : (
        <dl className="mt-2">
          {rows.map(([k, v]) => (
            <div key={k} className="grid grid-cols-[88px_1fr] gap-4 border-b border-ink/[0.06] py-3 text-[15px] last:border-0 md:grid-cols-[120px_1fr]">
              <dt className="font-mono text-[12px] tracking-[0.1em] text-ink/45 uppercase">{k}</dt>
              <dd className="text-ink/85">{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-5 text-[13px] text-ink/40">A person still decides: whether to send the crew, and whether to excavate.</p>
    </Reveal>
  )
}

/* ---------- page ---------- */

export default function App() {
  const { health, down } = useHealth()
  const { theme, toggle } = useTheme()
  const online = !!health && !down
  const statusText = online ? 'API online' : down ? 'API unreachable' : 'Checking API'
  const dot = `size-1.5 rounded-full ${online ? 'bg-ok' : down ? 'bg-crit' : 'bg-ink/40'}`

  return (
    <>
      <div className="grain" aria-hidden="true" />

      <header className="fixed inset-x-0 top-0 z-50 px-4 pt-4 md:px-8">
        <motion.nav
          aria-label="Primary"
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.8, ease: EASE }}
          className="glass mx-auto flex h-14 max-w-[1320px] items-center justify-between rounded-xl pr-2 pl-4"
        >
          <a href="#top" className="flex items-center gap-2.5 text-accent" aria-label="Probaho, back to top">
            <Mark />
            <span className="text-[16px] font-semibold tracking-[-0.03em] text-ink">Probaho</span>
            <span lang="bn" className="hidden font-bn text-[14px] text-ink/40 sm:inline">
              প্রবাহ
            </span>
          </a>
          <div className="hidden items-center gap-8 md:flex">
            {NAV.map(([label, href]) => (
              <a key={href} href={href} className="text-[14px] text-ink/60 transition-colors duration-200 hover:text-ink">
                {label}
              </a>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <a href="#status" className="flex h-10 items-center gap-2.5 rounded-md border border-ink/10 px-3.5 text-[13px] text-ink/80 transition-colors duration-200 hover:border-ink/25 hover:text-ink">
              <span className={dot} />
              {statusText}
            </a>
            <button
              type="button"
              onClick={toggle}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              className="grid size-10 place-items-center rounded-md border border-ink/10 text-ink/70 transition-colors duration-200 hover:border-ink/25 hover:text-ink"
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
          {/* text protection on the left, and a melt into the next section at the bottom */}
          <div className="hero-scrim pointer-events-none absolute inset-0" />

          <div className="pointer-events-none relative z-10 mx-auto flex w-full max-w-[1320px] flex-1 flex-col justify-end px-5 pt-28 pb-8 md:px-12 md:pb-10">
            <Rise delay={0.15}>
              <p className="label flex items-center gap-3">
                <span className="h-px w-8 bg-accent" />
                NSUCEC NeuraHack 2026<span className="hidden sm:inline"> · NRW command platform</span>
              </p>
            </Rise>
            <Rise delay={0.28}>
              <h1 className="mt-6 text-[clamp(2.75rem,min(7.4vw,11.5vh),6.5rem)] leading-[0.94] font-medium tracking-[-0.045em]">
                Find the water
                <br />
                before it’s <Em>lost.</Em>
              </h1>
            </Rise>
            <Rise delay={0.42}>
              <p className="mt-7 max-w-[30rem] text-[17px] leading-relaxed text-ink/65">
                Probaho fuses night-flow drift, pressure stress and citizen reports into one ranked, explained queue — and tells the control room how sure it is before the only free crew rolls out.
              </p>
            </Rise>
            <Rise delay={0.56} className="pointer-events-auto mt-9 flex flex-wrap gap-3">
              <a href="#intelligence" className="group flex h-12 items-center gap-3 rounded-md bg-ink pr-2 pl-5 text-[14px] font-medium text-bg transition-transform duration-200 active:scale-[0.97]">
                See how it decides
                <span className="grid size-8 place-items-center rounded-[5px] bg-bg text-ink transition-transform duration-300 group-hover:translate-y-0.5">
                  <ArrowDown className="size-4" />
                </span>
              </a>
              <a href="#preview" className="glass flex h-12 items-center gap-2 rounded-md px-5 text-[14px] text-ink/85 transition-colors duration-200 hover:text-ink">
                Open a queue item
                <ArrowUpRight className="size-4" />
              </a>
            </Rise>

            <Rise delay={0.72} className="mt-10 grid grid-cols-2 gap-x-6 gap-y-5 border-t border-ink/10 pt-6 md:mt-[min(3.5rem,5vh)] md:grid-cols-4">
              {STATS.map(([n, l]) => (
                <div key={l}>
                  <p className="text-[26px] leading-none font-light tracking-[-0.03em] tabular-nums">{n}</p>
                  <p className="mt-2 text-[13px] text-ink/50">{l}</p>
                </div>
              ))}
            </Rise>
          </div>
        </section>

        {/* ---------- 01 signals ---------- */}
        <section id="signals" className="mx-auto max-w-[1320px] px-5 py-28 md:px-12 md:py-40">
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
          <div className="mt-16 grid gap-px overflow-hidden rounded-2xl border border-ink/10 bg-ink/10 sm:grid-cols-2 lg:grid-cols-4">
            {SIGNALS.map(([name, text], i) => (
              <Reveal key={name} delay={i * 0.08} className="bg-bg p-7">
                <p className="font-mono text-[11px] tracking-[0.18em] text-accent">0{i + 1}</p>
                <h3 className="mt-8 text-[19px] font-medium tracking-[-0.02em]">{name}</h3>
                <p className="mt-3 text-[15px] leading-relaxed text-ink/55">{text}</p>
              </Reveal>
            ))}
          </div>
        </section>

        {/* ---------- 02 intelligence ---------- */}
        <section id="intelligence" className="border-y border-ink/[0.07] bg-panel/60">
          <div className="mx-auto max-w-[1320px] px-5 py-28 md:px-12 md:py-40">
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

            <div className="mt-16 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              {ROLES.map((r, i) => (
                <Reveal key={r.name} delay={i * 0.08} className="glass flex flex-col rounded-2xl p-6 transition-transform duration-300 hover:-translate-y-1">
                  <div className="flex items-center justify-between">
                    <r.icon className="size-5 text-accent" strokeWidth={1.6} />
                    <span className="font-mono text-[11px] tracking-[0.18em] text-ink/40">ROLE {i + 1}</span>
                  </div>
                  <h3 className="mt-10 text-[19px] font-medium tracking-[-0.02em]">{r.name}</h3>
                  <p className="mt-2 font-mono text-[11.5px] leading-relaxed text-ink/45">{r.how}</p>
                  <p className="mt-5 text-[15px] leading-relaxed text-ink/65">{r.emits}</p>
                </Reveal>
              ))}
            </div>

            <Reveal className="mt-4 rounded-2xl border border-accent/25 bg-accent/[0.04] p-6 md:p-8">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <h3 className="text-[19px] font-medium tracking-[-0.02em]">Fusion policy layer</h3>
                <p className="label">every fired rule is shown to the operator</p>
              </div>
              <div className="mt-6 grid gap-6 md:grid-cols-3">
                {RULES.map(([id, when, then]) => (
                  <div key={id} className="border-t border-ink/10 pt-5">
                    <p className="font-mono text-[12px] tracking-[0.12em] text-accent">{id}</p>
                    <p className="mt-2 text-[15px] text-ink/90">{when}</p>
                    <p className="mt-2 text-[14px] leading-relaxed text-ink/55">{then}</p>
                  </div>
                ))}
              </div>
            </Reveal>
          </div>
        </section>

        {/* ---------- 03 honest queue ---------- */}
        <section id="preview" className="mx-auto max-w-[1320px] px-5 py-28 md:px-12 md:py-40">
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
        </section>

        {/* ---------- 04 scenarios ---------- */}
        <section id="scenarios" className="border-y border-ink/[0.07] bg-panel/60">
          <div className="mx-auto max-w-[1320px] px-5 py-28 md:px-12 md:py-40">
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
            <div className="mt-14">
              {SCENARIOS.map(([id, condition, behaviour, pick], i) => (
                <Reveal key={id} delay={i * 0.05} className="grid gap-x-8 gap-y-2 border-t border-ink/10 py-6 md:grid-cols-[72px_1fr_1.2fr] md:items-baseline">
                  <p className="text-[34px] leading-none font-light tracking-[-0.03em] text-ink/90">{id}</p>
                  <p className="text-[17px] tracking-[-0.01em]">
                    {condition}
                    {pick && <span className="ml-3 rounded-[4px] border border-accent/40 px-1.5 py-0.5 align-middle font-mono text-[10px] tracking-[0.14em] text-accent">LIVE DEMO PICK</span>}
                  </p>
                  <p className="text-[15px] leading-relaxed text-ink/55">{behaviour}</p>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- 05 humans own every case ---------- */}
        <section id="cases" className="mx-auto max-w-[1320px] px-5 py-28 md:px-12 md:py-40">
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
          <Reveal className="mt-14 flex flex-wrap items-center gap-x-3 gap-y-4">
            {FLOW.map((step, i) => (
              <div key={step} className="flex items-center gap-3">
                <span className="glass rounded-md px-4 py-2.5 text-[14px] text-ink/85">{step}</span>
                {i < FLOW.length - 1 && <span className="h-px w-5 bg-ink/25" />}
              </div>
            ))}
          </Reveal>
          <div className="mt-14 grid gap-px overflow-hidden rounded-2xl border border-ink/10 bg-ink/10 sm:grid-cols-2 lg:grid-cols-4">
            {NEVER.map((line, i) => (
              <Reveal key={line} delay={i * 0.06} className="bg-bg p-7 text-[16px] tracking-[-0.01em] text-ink/80">
                {line}
              </Reveal>
            ))}
          </div>
        </section>

        {/* ---------- 06 deployed, observable ---------- */}
        <section id="status" className="border-t border-ink/[0.07] bg-panel/60">
          <div className="mx-auto grid max-w-[1320px] items-start gap-14 px-5 py-28 md:px-12 md:py-40 lg:grid-cols-2">
            <SectionHead
              index="06"
              label="Deploy and observe"
              title={
                <>
                  One command. Then it tells you how it’s <Em>doing.</Em>
                </>
              }
            >
              The whole platform starts from Docker Compose and reports its own health. The panel beside this text is not a picture: it is this page asking the running API right now.
            </SectionHead>

            <Reveal className="glass rounded-2xl p-5 md:p-7">
              <div className="rounded-lg border border-ink/10 bg-bg px-4 py-3.5 font-mono text-[13.5px] text-ink/85">
                <span className="text-accent select-none">$ </span>docker compose up --build
              </div>
              <dl className="mt-5 text-[15px]" aria-live="polite">
                {[
                  ['API', <span className="flex items-center gap-2"><span className={dot} />{statusText}</span>],
                  ['Version', health ? `v${health.version} · build phase ${health.phase}` : '—'],
                  ['Data pack', health ? (health.data_pack.found ? `${health.data_pack.dmas} DMAs · ${health.data_pack.scenarios} scenarios · ${health.data_pack.schemas} schemas found` : 'not mounted') : '—'],
                  ['Uptime', health ? `${Math.floor(health.uptime_s / 60)} min ${health.uptime_s % 60} s` : '—'],
                  ['Endpoint', <code className="font-mono text-[13px] text-ink/70">GET /api/health</code>],
                ].map(([k, v]) => (
                  <div key={k as string} className="grid grid-cols-[110px_1fr] gap-4 border-b border-ink/[0.06] py-3 last:border-0">
                    <dt className="font-mono text-[12px] tracking-[0.1em] text-ink/45 uppercase">{k}</dt>
                    <dd className="text-ink/85 tabular-nums">{v}</dd>
                  </div>
                ))}
              </dl>
            </Reveal>
          </div>
        </section>
      </main>

      <footer className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-5 py-10 text-[13px] text-ink/45 md:px-12">
        <p className="flex items-center gap-2.5 text-ink/70">
          <Mark className="size-5 text-accent" />
          Probaho · Team GTA VII
        </p>
        <p>Built for NSUCEC NeuraHack 2026. All data is synthetic; nothing here maps to real utility assets.</p>
      </footer>
    </>
  )
}
