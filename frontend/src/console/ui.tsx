/* Building blocks shared by every console page, so the pages look and behave like one product.
   Colours come from the tokens in index.css; a `tone` is one of: accent, accent2, flow, pressure, ops, voice, ok, warn, crit, ink. */
import { LoaderCircle, type LucideIcon } from 'lucide-react'
import { animate, AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useId, useRef, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { EASE, Em, Link, tone } from '../shared'

/* ---------- page header: the same on every page ---------- */

/** `title` is plain; `accent` is the one word set in the serif italic, as on the landing page. */
export function PageHeader({ label, title, accent, children, actions, meta }: { label: string; title: string; accent?: string; children?: ReactNode; actions?: ReactNode; meta?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-10 gap-y-6 pt-9 pb-7 md:pt-12 md:pb-9">
      <div className="max-w-3xl min-w-0">
        <p className="label flex items-center gap-3">
          <span className="bg-brand h-0.5 w-8 rounded-full" />
          {label}
        </p>
        <h1 className="mt-4 text-[clamp(2.1rem,4.2vw,3.4rem)] leading-[1.02] font-bold tracking-[-0.04em]">
          {title}
          {accent && (
            <>
              {' '}
              <Em>{accent}</Em>
            </>
          )}
        </h1>
        {children && <p className="mt-4 max-w-2xl text-[15.5px] leading-[1.65] text-ink/65">{children}</p>}
        {meta && <div className="mt-4 flex flex-wrap items-center gap-2">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </header>
  )
}

/* ---------- surfaces ---------- */

/** A titled card: icon chip, heading, one line of context, optional controls on the right. */
export function Panel({ icon: Icon, tone: t = 'accent', title, sub, right, children, className = '', id }: { icon?: LucideIcon; tone?: string; title: ReactNode; sub?: ReactNode; right?: ReactNode; children?: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={`card scroll-mt-[calc(var(--header-h)_+_1.75rem)] rounded-3xl p-5 md:p-7 ${className}`} style={tone(t)}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 items-start gap-3.5">
          {Icon && (
            <span className="chip-icon size-10 shrink-0">
              <Icon className="size-[18px]" />
            </span>
          )}
          <div className="min-w-0">
            <h2 className="text-[19px] leading-tight font-semibold tracking-[-0.02em]">{title}</h2>
            {sub && <p className="mt-1 max-w-2xl text-[13.5px] leading-relaxed text-ink/60">{sub}</p>}
          </div>
        </div>
        {right && <div className="flex shrink-0 flex-wrap items-center gap-2">{right}</div>}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </section>
  )
}

/** One figure with its label. `to` makes the whole tile a link. The value must come from the API. */
export function StatTile({ icon: Icon, tone: t = 'accent', label, value, sub, to, tip }: { icon: LucideIcon; tone?: string; label: ReactNode; value: ReactNode; sub?: ReactNode; to?: string; tip?: string }) {
  const body = (
    <>
      <span className="chip-icon size-10 shrink-0">
        <Icon className="size-[18px]" />
      </span>
      <span className="min-w-0">
        <span className="block font-display text-[26px] leading-none font-semibold tracking-[-0.03em] tabular-nums">{value}</span>
        <span className="mt-1.5 block text-[12.5px] leading-snug text-ink/65">{label}</span>
        {sub && <span className="mt-0.5 block text-[12px] leading-snug text-ink/55">{sub}</span>}
      </span>
    </>
  )
  const cls = 'card flex items-center gap-3.5 rounded-2xl p-4'
  return to ? (
    <Link to={to} className={`${cls} card-lift`} style={tone(t)} data-tip={tip}>
      {body}
    </Link>
  ) : (
    <div className={cls} style={tone(t)} data-tip={tip}>
      {body}
    </div>
  )
}

/* ---------- controls ---------- */

const BUTTON = {
  primary: 'bg-brand shadow-[0_10px_24px_-12px_var(--color-accent)] hover:-translate-y-0.5',
  secondary: 'border border-ink/12 bg-surface text-ink/85 hover:border-accent/45 hover:text-ink',
  danger: 'border border-crit/35 bg-crit/[0.06] text-crit hover:bg-crit/[0.13]',
  ghost: 'text-ink/65 hover:bg-ink/[0.06] hover:text-ink',
} as const

/** `busy` shows a spinner and blocks a second click while a request is running. */
export function Button({ variant = 'secondary', size = 'md', icon: Icon, busy, children, className = '', disabled, ...rest }: { variant?: keyof typeof BUTTON; size?: 'sm' | 'md'; icon?: LucideIcon; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-xl font-semibold whitespace-nowrap transition duration-200 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 ${size === 'sm' ? 'h-9 px-3 text-[13px]' : 'h-11 px-4 text-[14px]'} ${BUTTON[variant]} ${className}`}
    >
      {busy ? <LoaderCircle className="size-4 animate-spin" /> : Icon && <Icon className="size-4" />}
      {children}
    </button>
  )
}

/** Pick one of a few options; the highlight slides to the chosen one. */
export function Segmented<T extends string>({ value, onChange, options, label, className = '' }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; icon?: LucideIcon; tip?: string }[]; label: string; className?: string }) {
  const id = useId()
  return (
    <div role="group" aria-label={label} className={`inline-flex max-w-full rounded-xl border border-ink/10 bg-ink/[0.04] p-1 ${className}`}>
      {options.map((o) => {
        const on = o.value === value
        return (
          <button key={o.value} type="button" aria-pressed={on} title={o.tip} onClick={() => onChange(o.value)} className={`relative flex h-8 items-center rounded-lg px-3 text-[13px] font-semibold whitespace-nowrap transition-colors duration-200 ${on ? 'text-ink' : 'text-ink/60 hover:text-ink'}`}>
            {on && <motion.span layoutId={id} className="absolute inset-0 rounded-lg bg-surface" style={{ boxShadow: 'var(--card-shadow)' }} transition={{ duration: 0.3, ease: EASE }} />}
            <span className="relative flex items-center gap-1.5">
              {o.icon && <o.icon className="size-3.5" />}
              {o.label}
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Small status label. The text is mixed toward the ink colour so it stays readable on its own tint in both themes. */
export function Badge({ tone: t = 'ink', children, dot, icon: Icon, tip }: { tone?: string; children: ReactNode; dot?: boolean; icon?: LucideIcon; tip?: string }) {
  const c = `var(--color-${t})`
  return (
    <span data-tip={tip} className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-semibold whitespace-nowrap" style={{ color: `color-mix(in srgb, ${c} 72%, var(--color-ink))`, background: `color-mix(in srgb, ${c} 12%, transparent)`, border: `1px solid color-mix(in srgb, ${c} 26%, transparent)` }}>
      {dot && <span className="size-1.5 rounded-full" style={{ background: c }} />}
      {Icon && <Icon className="size-3.5" />}
      {children}
    </span>
  )
}

/* ---------- states ---------- */

/** Nothing to show yet: say what is missing and how to get it. */
export function EmptyState({ icon: Icon, tone: t = 'accent', title, children, action }: { icon: LucideIcon; tone?: string; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center rounded-2xl border border-dashed border-ink/15 px-6 py-9 text-center" style={tone(t)}>
      <span className="chip-icon size-11">
        <Icon className="size-5" />
      </span>
      <p className="mt-4 text-[15px] font-semibold tracking-[-0.01em]">{title}</p>
      {children && <p className="mt-1.5 max-w-md text-[13.5px] leading-relaxed text-ink/60">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export const Skeleton = ({ className = '' }: { className?: string }) => <div className={`skeleton rounded-2xl ${className}`} aria-hidden="true" />

/** A request failed: what happened, in the API's own words, and that the page will try again. */
export function ErrorNote({ title, detail, children }: { title: string; detail?: string | null; children?: ReactNode }) {
  return (
    <div role="alert" className="rounded-2xl border border-crit/30 bg-crit/[0.05] p-5">
      <p className="text-[15px] font-semibold">{title}</p>
      {detail && <p className="mt-1.5 font-mono text-[12px] break-words text-ink/65">{detail}</p>}
      {children && <p className="mt-2 text-[13.5px] leading-relaxed text-ink/70">{children}</p>}
    </div>
  )
}

/** Shows a number and, when it changes, rolls from the old value to the new one so the change is noticed. */
export function AnimatedNumber({ value, format = (n) => String(Math.round(n)) }: { value: number; format?: (n: number) => string }) {
  const el = useRef<HTMLSpanElement>(null)
  const shown = useRef(value)
  const fmt = useRef(format)
  const reduce = useReducedMotion()
  useEffect(() => {
    fmt.current = format
  })
  useEffect(() => {
    const node = el.current
    const from = shown.current
    shown.current = value
    if (!node || from === value) return
    if (reduce) {
      node.textContent = fmt.current(value)
      return
    }
    const run = animate(from, value, { duration: 0.6, ease: EASE, onUpdate: (v) => (node.textContent = fmt.current(v)) })
    return () => run.stop()
  }, [value, reduce])
  return (
    <span ref={el} className="tabular-nums">
      {format(value)}
    </span>
  )
}

/* ---------- toasts: confirm what an action did ---------- */

type Toast = { id: number; text: string; tone: string }
let toasts: Toast[] = []
let lastId = 0
const listeners = new Set<() => void>()
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const emit = () => listeners.forEach((f) => f())

/** toast('Case opened for DMA-GUL-014') after an action succeeds; toast(message, 'crit') when it fails. */
export function toast(text: string, t: 'ok' | 'warn' | 'crit' | 'accent' = 'ok') {
  const id = ++lastId
  toasts = [...toasts, { id, text, tone: t }].slice(-3)
  emit()
  setTimeout(
    () => {
      toasts = toasts.filter((x) => x.id !== id)
      emit()
    },
    t === 'crit' ? 7000 : 4200,
  )
}

/** Mounted once by the console shell. */
export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts)
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6" role="status" aria-live="polite">
      <AnimatePresence>
        {list.map((t) => (
          <motion.div key={t.id} layout initial={{ opacity: 0, y: 16, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 8, scale: 0.98 }} transition={{ duration: 0.3, ease: EASE }} className="glass pointer-events-auto flex max-w-md items-center gap-2.5 rounded-xl px-4 py-3 text-[13.5px] font-medium">
            <span className="size-2 shrink-0 rounded-full" style={{ background: `var(--color-${t.tone})` }} />
            {t.text}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
