import { ArrowUpRight, BookOpen, BrainCircuit, ClipboardList, CornerDownLeft, Database, FlaskConical, HeartPulse, House, LayoutDashboard, MapPin, Moon, RotateCcw, Search, Sun, Waypoints, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion, MotionConfig } from 'motion/react'
import { Component, lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { EASE, Link, Mark, navigate, ThemeButton, useHealth, useTheme, Wordmark, type Health } from '../shared'
import { useApi, type Dma } from './api'
import { Button, Skeleton, Toaster } from './ui'

const ATLAS = '/atlas/'
const ATLAS_HINT = 'Simulation of the pipeline, from raw signals to the ranked queue'

// Each page is its own chunk: the 3D map loads only with the Command center, and one broken page cannot take the rest down.
const PAGES = [
  { to: '/app/command', label: 'Command center', short: 'Command', hint: 'Ranked queue, map and evidence', icon: LayoutDashboard, page: lazy(() => import('./CommandCenter')) },
  { to: '/app/cases', label: 'Cases', short: 'Cases', hint: 'Owners, status and audit trail', icon: ClipboardList, page: lazy(() => import('./CasesPage')) },
  { to: '/app/scenarios', label: 'Scenarios', short: 'Scenarios', hint: 'Replay the organizers’ bundles A to E', icon: FlaskConical, page: lazy(() => import('./ScenariosPage')) },
  { to: '/app/intelligence', label: 'Intelligence', short: 'Intel', hint: 'What each of the four roles reads', icon: BrainCircuit, page: lazy(() => import('./IntelligencePage')) },
  { to: '/app/ingest', label: 'Data & ingest', short: 'Data', hint: 'Sources, uploads and rejected rows', icon: Database, page: lazy(() => import('./IngestPage')) },
  { to: '/app/health', label: 'Health & resilience', short: 'Health', hint: 'Service state, failure switches, load test', icon: HeartPulse, page: lazy(() => import('./HealthPage')) },
  { to: '/app/docs', label: 'Docs', short: 'Docs', hint: 'Architecture, data note, demo script', icon: BookOpen, page: lazy(() => import('./DocsPage')) },
]

/* ---------- overall state, from /api/health ---------- */

const DB_TEXT: Record<Health['db']['status'], { text: string; tone: string }> = {
  connected: { text: 'Supabase synced', tone: 'ok' },
  schema_missing: { text: 'Supabase reachable, schema not installed', tone: 'warn' },
  unreachable: { text: 'Supabase unreachable, serving from memory', tone: 'crit' },
  disabled: { text: 'No database configured, memory only', tone: 'ink' },
  unknown: { text: 'Checking the database', tone: 'ink' },
}

function summarize(health: Health | null, down: boolean) {
  if (down) return { word: 'Offline', tone: 'crit', why: ['The API is not answering. The page keeps retrying.'] }
  if (!health) return { word: 'Checking', tone: 'ink', why: [] as string[] }
  const why: string[] = []
  for (const r of health.roles ?? []) if (r.status !== 'ok') why.push(`${r.title} is ${r.status}`)
  if (health.ranker && health.ranker !== 'fusion') why.push(`Ranking by the ${health.ranker} ranker`)
  if (health.global_ingest_status && health.global_ingest_status !== 'ok') why.push(`Ingest is ${health.global_ingest_status}`)
  if (health.db.status === 'unreachable' || health.db.status === 'schema_missing') why.push(DB_TEXT[health.db.status].text)
  // with no database configured the flag stays on for ever and means nothing
  if (health.db.status === 'connected' && health.db.pending_sync) why.push('Some rows are not yet written to Supabase')
  if (health.status !== 'ok' && !why.length) why.push('The API reports a degraded state')
  return why.length ? { word: 'Degraded', tone: 'warn', why } : { word: 'Live', tone: 'ok', why }
}

function StatusMenu({ health, down }: { health: Health | null; down: boolean }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const s = summarize(health, down)
  const time = health?.clock.local?.match(/\d\d:\d\d \w+/)?.[0]

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const row = (k: string, v: ReactNode, note?: ReactNode) => (
    <div className="border-b border-ink/[0.07] py-3 last:border-0">
      <dt className="label !text-[10.5px]">{k}</dt>
      <dd className="mt-1 text-[14px] font-medium">{v}</dd>
      {note && <dd className="mt-0.5 text-[12.5px] leading-snug text-ink/60">{note}</dd>}
    </div>
  )

  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen(!open)} className="flex h-10 items-center gap-2.5 rounded-xl border border-ink/10 bg-surface/70 px-3 text-[13px] font-semibold whitespace-nowrap text-ink/85 transition-colors duration-200 hover:border-ink/25">
        <span className={`size-2 rounded-full ${s.tone === 'ok' ? 'animate-pulse-dot' : ''}`} style={{ background: s.tone === 'ink' ? 'color-mix(in srgb, var(--color-ink) 40%, transparent)' : `var(--color-${s.tone})`, boxShadow: s.tone === 'ok' ? '0 0 0 0 var(--color-ok)' : undefined }} />
        {s.word}
        {time && <span className="hidden font-mono text-[12px] font-medium text-ink/60 sm:inline">{time}</span>}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div role="dialog" aria-label="Platform status" initial={{ opacity: 0, y: -6, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6, scale: 0.98 }} transition={{ duration: 0.2, ease: EASE }} className="card absolute top-12 right-0 z-50 w-[min(21rem,calc(100vw-1.5rem))] origin-top-right rounded-2xl p-4 pt-2">
            <dl>
              {s.why.length > 0 && row(s.word, s.why.map((w) => <span key={w} className="block">{w}</span>))}
              {row('Platform clock', health?.clock.local ?? 'not available', health?.clock.basis ? `Time of the latest ingested event (${health.clock.basis}). The data is replayed, so this is not today’s date.` : undefined)}
              {row('API', down ? 'Not answering' : health ? `v${health.version}, phase ${health.phase}` : 'Checking', health && !down ? `${health.ingest.accepted} rows accepted, ${health.ingest.rejected_rows} rejected` : undefined)}
              {row('Database', health ? DB_TEXT[health.db.status].text : 'Checking', health?.db.detail)}
              {health?.policy_version && row('Ranking', `${health.ranker ?? 'fusion'} ranker, policy ${health.policy_version}`)}
            </dl>
            <Link to="/app/health" className="mt-2 flex h-10 items-center justify-center rounded-xl bg-accent/10 text-[13.5px] font-semibold text-accent transition-colors duration-200 hover:bg-accent/15">
              Open health page
            </Link>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/* ---------- Ctrl/⌘ K: jump to a page or a DMA ---------- */

type Entry = { key: string; label: string; hint: string; icon: LucideIcon; run: () => void }

function Palette({ open, onClose, theme, toggleTheme }: { open: boolean; onClose: () => void; theme: string; toggleTheme: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const listId = useId()
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const dmas = useApi<Dma[]>(open ? '/api/dmas' : null).data

  useEffect(() => {
    const d = dialog.current
    if (!d) return
    if (open && !d.open) {
      setQ('')
      setAt(0)
      d.showModal()
    } else if (!open && d.open) d.close()
  }, [open])

  const entries = useMemo(() => {
    const all: Entry[] = [
      ...PAGES.map((p) => ({ key: p.to, label: p.label, hint: p.hint, icon: p.icon, run: () => navigate(p.to) })),
      ...(dmas ?? []).map((d) => ({ key: d.dma_id, label: `${d.dma_id} · ${d.name}`, hint: 'Open its evidence in the Command center', icon: MapPin, run: () => navigate(`/app/command?dma=${d.dma_id}`) })),
      { key: 'theme', label: theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme', hint: 'Appearance', icon: theme === 'dark' ? Sun : Moon, run: toggleTheme },
      { key: 'atlas', label: 'Signal Atlas', hint: ATLAS_HINT, icon: Waypoints, run: () => window.location.assign(ATLAS) },
      { key: 'home', label: 'Back to the homepage', hint: 'Leave the console', icon: House, run: () => navigate('/') },
    ]
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    return all.filter((e) => words.every((w) => `${e.label} ${e.hint}`.toLowerCase().includes(w)))
  }, [q, dmas, theme, toggleTheme])
  const sel = Math.min(at, Math.max(0, entries.length - 1))

  const choose = (e?: Entry) => {
    if (!e) return
    onClose()
    e.run()
  }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = entries.length || 1
      const next = (sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n
      setAt(next)
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(entries[sel])
    }
  }

  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()} aria-label="Go to a page or a DMA" className="card mx-auto mt-[12vh] w-[min(36rem,calc(100vw-1.5rem))] rounded-2xl bg-surface p-0 text-ink backdrop:bg-[#03080f]/45 backdrop:backdrop-blur-[3px]">
      <div className="flex items-center gap-3 border-b border-ink/10 px-4">
        <Search className="size-4 shrink-0 text-ink/50" />
        <input autoFocus role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={entries.length ? `${listId}-${sel}` : undefined} aria-label="Go to a page or a DMA" value={q} onChange={(e) => (setQ(e.target.value), setAt(0))} onKeyDown={onKey} placeholder="Go to a page or a DMA" className="h-13 min-w-0 flex-1 bg-transparent text-[15px] placeholder:text-ink/45" style={{ outline: 'none' }} />
        <kbd className="kbd">Esc</kbd>
      </div>
      <ul id={listId} role="listbox" aria-label="Results" className="scroll-thin max-h-[min(24rem,52vh)] overflow-y-auto p-2">
        {entries.map((e, i) => (
          <li key={e.key} id={`${listId}-${i}`} role="option" aria-selected={i === sel} onPointerMove={() => i !== sel && setAt(i)} onClick={() => choose(e)} className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ${i === sel ? 'bg-accent/10' : ''}`}>
            <e.icon className={`size-4 shrink-0 ${i === sel ? 'text-accent' : 'text-ink/50'}`} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-semibold">{e.label}</span>
              <span className="block truncate text-[12.5px] text-ink/60">{e.hint}</span>
            </span>
            {i === sel && <CornerDownLeft className="size-3.5 shrink-0 text-accent" />}
          </li>
        ))}
        {!entries.length && <li className="px-3 py-8 text-center text-[14px] text-ink/60">Nothing matches “{q}”.</li>}
      </ul>
    </dialog>
  )
}

/* ---------- page loading and failure ---------- */

function PageSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading the page" className="pt-12">
      <Skeleton className="h-4 w-40 rounded-md" />
      <Skeleton className="mt-5 h-12 w-[min(28rem,80%)]" />
      <Skeleton className="mt-5 h-4 w-[min(36rem,90%)] rounded-md" />
      <div className="mt-10 grid gap-5 md:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-40 rounded-3xl" />
        ))}
      </div>
      <Skeleton className="mt-5 h-72 rounded-3xl" />
    </div>
  )
}

class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="card mx-auto mt-20 max-w-lg rounded-3xl p-8 text-center">
        <h1 className="text-[24px] font-semibold tracking-[-0.02em]">This page stopped working</h1>
        <p className="mt-3 font-mono text-[12.5px] break-words text-ink/65">{this.state.error.message}</p>
        <p className="mt-3 text-[14px] text-ink/65">The other pages are not affected. Reloading usually fixes it.</p>
        <Button variant="primary" icon={RotateCcw} className="mt-6" onClick={() => window.location.reload()}>
          Reload the page
        </Button>
      </div>
    )
  }
}

/* ---------- shell ---------- */

export default function Console({ path }: { path: string }) {
  const { theme, toggle } = useTheme()
  const { health, down } = useHealth(5_000)
  const [palette, setPalette] = useState(false)
  const current = PAGES.find((p) => path.startsWith(p.to))
  const root = path === '/app' || path === '/app/'

  useEffect(() => {
    if (root) navigate(PAGES[0].to, true) // replace, so Back still leaves the console
  }, [root])

  useEffect(() => {
    document.title = current ? `${current.label} · Probaho` : 'Probaho'
  }, [current])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPalette((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const Page = current?.page
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent)

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-dvh bg-bg">
        <a href="#main" className="bg-brand pointer-events-none fixed top-3 left-3 z-[70] -translate-y-20 rounded-xl px-4 py-2.5 text-[14px] font-semibold opacity-0 transition focus:pointer-events-auto focus:translate-y-0 focus:opacity-100">
          Skip to the page content
        </a>
        <div className="grain" aria-hidden="true" />
        <div className="aurora pointer-events-none absolute inset-x-0 top-0 h-[560px]" aria-hidden="true" />
        <div className="dots pointer-events-none absolute inset-x-0 top-0 h-[560px]" aria-hidden="true" />

        <header className="sticky top-0 z-40 px-3 pt-3 md:px-6">
          <div className="header-veil" aria-hidden="true" />
          <div className="glass mx-auto flex h-14 max-w-[1480px] items-center gap-2 rounded-2xl pr-2 pl-3.5 lg:gap-4">
            <Wordmark to="/" />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => setPalette(true)} aria-label="Search pages and DMAs" aria-keyshortcuts="Control+K Meta+K" className="flex h-10 items-center gap-2 rounded-xl border border-ink/10 px-3 text-[13px] font-medium text-ink/65 transition-colors duration-200 hover:border-ink/25 hover:text-ink">
                <Search className="size-4" />
                <span className="hidden md:inline">Search</span>
                <kbd className="kbd hidden md:inline-grid">{mac ? '⌘K' : 'Ctrl K'}</kbd>
              </button>
              <StatusMenu health={health} down={down} />
              <ThemeButton theme={theme} toggle={toggle} />
            </div>
          </div>
          {/* the pages get a bar of their own, so search and status always have room; phones use the tab bar at the bottom */}
          <nav aria-label="Console pages" className="glass scroll-thin mx-auto mt-2 hidden h-12 max-w-[1480px] items-center gap-1 overflow-x-auto rounded-2xl px-1.5 lg:flex">
            {PAGES.map((p) => {
              const active = p === current
              return (
                <Link key={p.to} to={p.to} aria-current={active ? 'page' : undefined} title={p.hint} className={`relative flex h-9 shrink-0 items-center gap-2 rounded-xl px-3 text-[14px] font-semibold transition-colors duration-200 ${active ? 'text-accent' : 'text-ink/65 hover:text-ink'}`}>
                  {active && <motion.span layoutId="console-nav" className="absolute inset-0 rounded-xl bg-accent/10" transition={{ duration: 0.35, ease: EASE }} />}
                  <p.icon className="relative size-4" />
                  <span className="relative xl:hidden">{p.short}</span>
                  <span className="relative hidden xl:inline">{p.label}</span>
                </Link>
              )
            })}
            {/* a static page of its own (frontend/public/atlas), so a plain link, not a console route */}
            <a href={ATLAS} title={ATLAS_HINT} className="flex h-9 shrink-0 items-center gap-2 rounded-xl px-3 text-[14px] font-semibold text-ink/65 transition-colors duration-200 hover:text-ink">
              <Waypoints className="size-4" />
              <span className="xl:hidden">Atlas</span>
              <span className="hidden xl:inline">Signal Atlas</span>
              <ArrowUpRight className="size-3.5 text-ink/40" />
            </a>
            {current && <span className="ml-auto hidden shrink-0 pr-3 pl-4 text-[13px] text-ink/55 2xl:inline">{current.hint}</span>}
          </nav>
        </header>

        <main id="main" className="relative mx-auto max-w-[1480px] px-4 pb-32 md:px-8 lg:pb-16">
          {Page ? (
            <PageBoundary key={current.to}>
              <Suspense fallback={<PageSkeleton />}>
                <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE }}>
                  <Page health={health} />
                </motion.div>
              </Suspense>
            </PageBoundary>
          ) : root ? null : (
            <div className="card mx-auto mt-24 max-w-lg rounded-3xl p-10 text-center">
              <h1 className="text-[28px] font-semibold tracking-[-0.02em]">No page at this address</h1>
              <p className="mt-3 text-ink/65">
                <code className="font-mono text-[13px]">{path}</code> is not part of the console.
              </p>
              <Link to={PAGES[0].to} className="bg-brand mt-6 inline-flex h-11 items-center rounded-xl px-5 text-[14px] font-semibold">
                Go to the {PAGES[0].label}
              </Link>
            </div>
          )}
        </main>

        <footer className="relative mx-auto hidden max-w-[1480px] flex-wrap items-center justify-between gap-3 px-8 pb-8 text-[13px] text-ink/55 lg:flex">
          <p className="flex items-center gap-2.5 font-semibold text-ink/75">
            <span className="bg-brand grid size-6 place-items-center rounded-md">
              <Mark className="size-3.5" />
            </span>
            Probaho · Team GTA VII
          </p>
          <p>All data is synthetic. The platform recommends; a person decides and dispatches.</p>
        </footer>

        {/* phones and tablets: every page one thumb-reach away, with its name */}
        <nav aria-label="Console pages" className="glass fixed inset-x-2 bottom-2 z-40 grid grid-cols-7 rounded-2xl p-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] lg:hidden">
          {PAGES.map((p) => {
            const active = p === current
            return (
              <Link key={p.to} to={p.to} aria-current={active ? 'page' : undefined} aria-label={p.label} className={`relative flex h-13 min-w-0 flex-col items-center justify-center gap-1 rounded-xl transition-colors duration-200 ${active ? 'text-accent' : 'text-ink/60'}`}>
                {active && <motion.span layoutId="console-tab" className="absolute inset-0 rounded-xl bg-accent/10" transition={{ duration: 0.35, ease: EASE }} />}
                <p.icon className="relative size-[18px]" />
                <span className="relative text-[10px] leading-none font-semibold tracking-[-0.01em]">{p.short}</span>
              </Link>
            )
          })}
        </nav>

        <Palette open={palette} onClose={() => setPalette(false)} theme={theme} toggleTheme={toggle} />
        <Toaster />
      </div>
    </MotionConfig>
  )
}
