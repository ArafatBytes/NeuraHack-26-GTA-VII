/* Pieces shared by the landing page and the operator console. */
import { Moon, Sun } from 'lucide-react'
import { useEffect, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react'

export const EASE = [0.16, 1, 0.3, 1] as const
export const tone = (name: string) => ({ '--tone': `var(--color-${name})` }) as CSSProperties

/* ---------- live backend status ---------- */

export type Health = {
  status: 'ok' | 'degraded'
  version: string
  phase: number
  uptime_s: number
  data_pack: { found: boolean; dmas: number; scenarios: number; schemas: number }
  db: { status: 'connected' | 'schema_missing' | 'unreachable' | 'disabled' | 'unknown'; detail: string; checked_at: string | null; pending_sync: boolean }
  clock: { now: string | null; local: string | null; basis: string | null }
  ingest: { accepted: number; rejected_rows: number; source_types: number; state_version: number; loaded_from: string }
  roles?: { role: string; title: string; status: string; error: string | null }[]
  global_ingest_status?: string
  policy_version?: string
  ranker?: string
}

export function useHealth(intervalMs = 10_000) {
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
    const id = setInterval(poll, intervalMs)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [intervalMs])
  return { health, down }
}

/* ---------- theme: light by default, remembered per browser ---------- */

type Theme = 'light' | 'dark'

export function useTheme() {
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

export function ThemeButton({ theme, toggle }: { theme: Theme; toggle: () => void }) {
  const label = theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <button type="button" onClick={toggle} aria-label={label} title={label} className="grid size-10 place-items-center rounded-xl border border-ink/10 text-ink/70 transition-colors duration-200 hover:border-ink/25 hover:text-ink">
      {theme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}
    </button>
  )
}

/* ---------- routing: the History API is enough for a handful of pages ---------- */

export function usePath() {
  const [path, setPath] = useState(window.location.pathname)
  useEffect(() => {
    const onPop = () => setPath(window.location.pathname)
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  return path
}

export function navigate(to: string, replace = false) {
  if (replace) window.history.replaceState(null, '', to)
  else window.history.pushState(null, '', to)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}

/** One query-string value kept in the URL (`?dma=DMA-GUL-014`), so a selection survives a reload and can be linked to. */
export function useQueryParam(name: string): [string | null, (value: string | null) => void] {
  const [value, setValue] = useState(() => new URLSearchParams(window.location.search).get(name))
  useEffect(() => {
    const onPop = () => setValue(new URLSearchParams(window.location.search).get(name))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [name])
  const set = (v: string | null) => {
    const url = new URL(window.location.href)
    if (v == null) url.searchParams.delete(name)
    else url.searchParams.set(name, v)
    window.history.replaceState(null, '', url) // replace: picking rows must not fill the Back history
    window.dispatchEvent(new PopStateEvent('popstate'))
  }
  return [value, set]
}

export function Link({ to, className, children, ...rest }: { to: string; className?: string; children: ReactNode; style?: CSSProperties; 'aria-current'?: 'page' | undefined; 'aria-label'?: string; title?: string; 'data-tip'?: string }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return // let the browser open a new tab
    e.preventDefault()
    navigate(to)
  }
  return (
    <a href={to} onClick={onClick} className={className} {...rest}>
      {children}
    </a>
  )
}

/* ---------- brand ---------- */

export function Mark({ className = 'size-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M16 4c4.6 5.4 7.6 9.3 7.6 13.2a7.6 7.6 0 0 1-15.2 0C8.4 13.3 11.4 9.4 16 4Z" strokeWidth="2" />
      <path d="M12 18.5h2.4l1.6-3.2 2 5.4 1.4-2.2H21" strokeWidth="1.6" />
    </svg>
  )
}

export function Wordmark({ to = '/', compact = false }: { to?: string; compact?: boolean }) {
  return (
    <Link to={to} className="flex items-center gap-2.5" aria-current={undefined} title="Probaho home">
      <span className="bg-brand grid size-8 place-items-center rounded-lg">
        <Mark className="size-5" />
      </span>
      <span className={`font-display text-[19px] font-bold tracking-[-0.03em] ${compact ? 'hidden sm:inline' : ''}`}>Probaho</span>
      <span lang="bn" className="hidden font-bn text-[15px] text-ink/45 sm:inline">
        প্রবাহ
      </span>
    </Link>
  )
}

export const Em = ({ children }: { children: ReactNode }) => <em className="text-brand pr-[0.08em] font-serif font-normal tracking-[-0.01em]">{children}</em>
