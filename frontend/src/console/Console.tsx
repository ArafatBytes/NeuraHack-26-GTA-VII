import { BookOpen, BrainCircuit, ClipboardList, Clock3, Database, DatabaseZap, FlaskConical, HeartPulse, LayoutDashboard, Server } from 'lucide-react'
import { useEffect } from 'react'
import { Link, navigate, ThemeButton, useHealth, useTheme, Wordmark, type Health } from '../shared'
import CasesPage from './CasesPage'
import CommandCenter from './CommandCenter'
import DocsPage from './DocsPage'
import HealthPage from './HealthPage'
import IngestPage from './IngestPage'
import IntelligencePage from './IntelligencePage'
import ScenariosPage from './ScenariosPage'

// Only pages that exist are listed; later phases add theirs.
const PAGES = [
  { to: '/app/command', label: 'Command center', short: 'Command', icon: LayoutDashboard, page: CommandCenter },
  { to: '/app/cases', label: 'Cases', short: 'Cases', icon: ClipboardList, page: CasesPage },
  { to: '/app/scenarios', label: 'Scenarios', short: 'Scenarios', icon: FlaskConical, page: ScenariosPage },
  { to: '/app/intelligence', label: 'Intelligence', short: 'Intel', icon: BrainCircuit, page: IntelligencePage },
  { to: '/app/ingest', label: 'Data & ingest', short: 'Data', icon: Database, page: IngestPage },
  { to: '/app/health', label: 'Health & resilience', short: 'Health', icon: HeartPulse, page: HealthPage },
  { to: '/app/docs', label: 'Docs', short: 'Docs', icon: BookOpen, page: DocsPage },
]

const DB_LABEL: Record<Health['db']['status'], { text: string; tone: string }> = {
  connected: { text: 'Supabase synced', tone: 'ok' },
  schema_missing: { text: 'Supabase: schema missing', tone: 'warn' },
  unreachable: { text: 'Supabase unreachable', tone: 'crit' },
  disabled: { text: 'Memory only', tone: 'warn' },
  unknown: { text: 'Checking database', tone: 'ink' },
}

function Pill({ tone, icon: Icon, children, title }: { tone: string; icon: typeof Server; children: React.ReactNode; title?: string }) {
  return (
    <span title={title} className="hidden h-9 items-center gap-2 rounded-xl border border-ink/10 bg-surface px-3 text-[12.5px] font-medium text-ink/80 lg:flex">
      <Icon className="size-3.5" style={{ color: `var(--color-${tone})` }} />
      {children}
    </span>
  )
}

export default function Console({ path }: { path: string }) {
  const { theme, toggle } = useTheme()
  const { health, down } = useHealth(5_000)
  const current = PAGES.find((p) => path.startsWith(p.to))

  useEffect(() => {
    if (path === '/app' || path === '/app/') navigate(PAGES[0].to, true) // replace, so Back still leaves the console
  }, [path])

  const db = !health ? DB_LABEL.unknown : health.db.status === 'connected' && health.db.pending_sync ? { text: 'Supabase: rows not yet synced', tone: 'warn' } : DB_LABEL[health.db.status]
  const Page = current?.page

  return (
    <div className="min-h-dvh bg-bg">
      <header className="glass sticky top-0 z-40 border-x-0 border-t-0">
        <div className="mx-auto flex h-16 max-w-[1480px] items-center gap-3 px-4 md:gap-6 md:px-8">
          <Wordmark to="/" compact />
          <nav aria-label="Console" className="-my-1 flex min-w-0 items-center gap-1 overflow-x-auto py-1">
            {PAGES.map((p) => {
              const active = p === current
              return (
                <Link
                  key={p.to}
                  to={p.to}
                  aria-current={active ? 'page' : undefined}
                  aria-label={p.label}
                  title={p.label}
                  className={`flex h-9 shrink-0 items-center gap-2 rounded-lg px-2.5 text-[14px] font-semibold transition-colors duration-200 ${active ? 'bg-accent/10 text-accent' : 'text-ink/60 hover:bg-ink/5 hover:text-ink'}`}
                >
                  <p.icon className="size-4" />
                  <span className="hidden xl:inline">{p.short}</span>
                </Link>
              )
            })}
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {health?.clock.now && (
              <Pill tone="accent" icon={Clock3} title={`Platform clock: the latest ingested event (${health.clock.basis}). The data is replayed, so this is not the wall clock.`}>
                <span className="font-mono text-[11px] tracking-wide text-ink/50 uppercase">platform</span>
                {health.clock.local?.replace(' (UTC+6)', '')}
              </Pill>
            )}
            <Pill tone={db.tone} icon={health?.db.status === 'connected' ? Database : DatabaseZap} title={`${db.text}${health?.db.detail ? ` · ${health.db.detail}` : ''}`}>
              <span className="hidden 2xl:inline">{db.text}</span>
            </Pill>
            <span title={down ? 'API unreachable' : health ? `API v${health.version} online` : 'Checking API'} className="flex h-9 items-center gap-2 rounded-xl border border-ink/10 bg-surface px-3 text-[12.5px] font-medium whitespace-nowrap text-ink/80">
              <span className="size-2 rounded-full" style={{ background: down ? 'var(--color-crit)' : health ? 'var(--color-ok)' : 'color-mix(in srgb, var(--color-ink) 40%, transparent)' }} />
              <span className="hidden 2xl:inline">{down ? 'API unreachable' : health ? `API v${health.version}` : 'Checking API'}</span>
            </span>
            <ThemeButton theme={theme} toggle={toggle} />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1480px] px-4 pb-24 md:px-8">
        {Page ? (
          <Page health={health} />
        ) : path === '/app' || path === '/app/' ? null : (
          <div className="card mx-auto mt-24 max-w-lg rounded-3xl p-10 text-center">
            <h1 className="text-[28px] font-semibold tracking-[-0.02em]">No page at this address</h1>
            <p className="mt-3 text-ink/60">
              <code className="font-mono text-[13px]">{path}</code> is not part of the console.
            </p>
            <Link to={PAGES[0].to} className="bg-brand mt-6 inline-flex h-11 items-center rounded-xl px-5 text-[14px] font-semibold">
              Go to {PAGES[0].label}
            </Link>
          </div>
        )}
      </main>
    </div>
  )
}
