import { Activity, ArrowRight, BookOpen, Boxes, ChevronDown, Clock, Database, FileCode2, Gauge, Layers, Link2, Scale, ScrollText, Server, ShieldCheck, Siren, type LucideIcon } from 'lucide-react'
import { marked } from 'marked'
import { motion } from 'motion/react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { EASE, tone, useQueryParam } from '../shared'
import { Badge, Button, EmptyState, PageHeader, Panel, toast } from './ui'

/* The documentation lives in the repository as Markdown and is rendered here, so the Docs page and the
   files judges read on GitHub are the same text. import.meta.glob (not a static import) means a build whose
   context lacks the repo-level files still compiles and shows a notice instead of failing. */
const raw = (g: Record<string, string>) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k.split('/').pop()!, v]))
const FILES: Record<string, string> = {
  ...raw(import.meta.glob<string>('../../../docs/*.md', { query: '?raw', import: 'default', eager: true })),
  ...raw(import.meta.glob<string>('../../../README.md', { query: '?raw', import: 'default', eager: true })),
}

const DOCS: { id: string; file: string; label: string; blurb: string; icon: LucideIcon; tone: string }[] = [
  { id: 'overview', file: 'README.md', label: 'Overview and setup', blurb: 'Run, configure, load data, test, deploy', icon: BookOpen, tone: 'flow' },
  { id: 'architecture', file: 'ARCHITECTURE.md', label: 'Architecture', blurb: 'Ingest, roles, fusion, app, monitoring', icon: Layers, tone: 'pressure' },
  { id: 'data', file: 'DATA_NOTE.md', label: 'Data note', blurb: 'Generated data, scenarios, protocol, limits', icon: Database, tone: 'ops' },
  { id: 'responsible', file: 'RESPONSIBLE_DESIGN.md', label: 'Responsible design', blurb: 'Human boundaries, caps, false positives', icon: ShieldCheck, tone: 'voice' },
  { id: 'demo', file: 'DEMO_SCRIPT.md', label: 'Demo script', blurb: 'Scenarios B and C, click by click', icon: ScrollText, tone: 'flow' },
  { id: 'ingest', file: 'INGEST.md', label: 'Ingest rules', blurb: 'Coercions, rejection codes, storage', icon: FileCode2, tone: 'pressure' },
  { id: 'contract', file: 'QUEUE_CONTRACT.md', label: 'Queue contract', blurb: 'The shape of /api/queue', icon: Boxes, tone: 'ops' },
]
const BY_FILE = Object.fromEntries(DOCS.map((d) => [d.file, d.id]))
const pathOf = (d: (typeof DOCS)[number]) => (d.file === 'README.md' ? d.file : `docs/${d.file}`)

/* ---------- the architecture, drawn with boxes (the Mermaid source is in ARCHITECTURE.md) ---------- */

type NodeT = { title: string; sub?: string; tone: string }
const NODES = {
  sources: [
    { title: 'Data_Pack', sub: 'CSV · JSON · GeoJSON', tone: 'flow' },
    { title: 'Upload · REST · CLI', sub: 'same pipeline', tone: 'flow' },
    { title: 'Generated history', sub: '60 normal days per DMA, marked generated', tone: 'ops' },
  ],
  ingest: [
    { title: 'Coerce quirks', sub: 'flags, null, timestamps', tone: 'pressure' },
    { title: 'Schema validation', sub: 'the organizers’ JSON Schemas', tone: 'pressure' },
    { title: 'Rejection log', sub: 'PII-redacted', tone: 'crit' },
    { title: 'Quarantine', sub: 'ground truth, validation only', tone: 'voice' },
  ],
  state: [
    { title: 'Working copy', sub: 'in memory, versioned', tone: 'flow' },
    { title: 'Supabase', sub: 'write-through, reload on boot', tone: 'flow' },
  ],
  roles: [
    { title: '1 Temporal / NRW', sub: 'baseline · CUSUM · boosting · IsolationForest', tone: 'flow' },
    { title: '2 Hydraulic stress', sub: 'pressure · work orders · feed state', tone: 'pressure' },
    { title: '3 Citizen reports', sub: 'BN / EN / Banglish · dedup · gazetteer', tone: 'voice' },
    { title: '4 Impact', sub: 'people · critical sites · SLA', tone: 'ops' },
  ],
  fusion: [
    { title: 'Fusion policy F1 to F12', sub: 'pattern · confidence · review_required', tone: 'accent' },
    { title: 'Ranking', sub: 'risk · impact · urgency · corroboration', tone: 'accent' },
    { title: 'Fallback ranker', sub: 'when a model is unavailable', tone: 'warn' },
    { title: 'Crew optimizer', sub: 'Hungarian assignment, suggestions only', tone: 'ops' },
  ],
  app: [
    { title: 'API', sub: '/api/queue · /api/intelligence · /api/health', tone: 'accent' },
    { title: 'Command Center', sub: 'queue · 3D map · evidence drawer', tone: 'flow' },
    { title: 'Cases', sub: 'owner · status · audit', tone: 'voice' },
    { title: 'Scenarios', sub: 'replay A to E, B and C', tone: 'pressure' },
    { title: 'Health', sub: 'chaos switches · events · load test', tone: 'ok' },
    { title: 'AI brief EN / BN', sub: 'grounded, off the ranking path', tone: 'voice' },
  ],
  monitoring: [
    { title: 'JSON logs', sub: 'PII redacted', tone: 'ok' },
    { title: '/metrics', sub: 'Prometheus', tone: 'ok' },
    { title: 'Grafana', sub: 'dashboards', tone: 'ok' },
    { title: 'k6 load test', sub: 'p50 · p95 · errors', tone: 'ok' },
  ],
} satisfies Record<string, NodeT[]>

/* Each stage opens the document that explains it. */
const STAGES: { step: string; title: string; icon: LucideIcon; tone: string; nodes: NodeT[]; doc: string }[] = [
  { step: '01', title: 'Data in', icon: Server, tone: 'flow', nodes: NODES.sources, doc: 'data' },
  { step: '02', title: 'Ingest', icon: FileCode2, tone: 'pressure', nodes: NODES.ingest, doc: 'ingest' },
  { step: '03', title: 'State', icon: Database, tone: 'flow', nodes: NODES.state, doc: 'architecture' },
  { step: '04', title: 'Four roles, each guarded', icon: Activity, tone: 'flow', nodes: NODES.roles, doc: 'architecture' },
  { step: '05', title: 'Fusion and ranking', icon: Scale, tone: 'accent', nodes: NODES.fusion, doc: 'architecture' },
  { step: '06', title: 'API and operator app', icon: Gauge, tone: 'voice', nodes: NODES.app, doc: 'contract' },
  { step: '07', title: 'Monitoring', icon: Siren, tone: 'ok', nodes: NODES.monitoring, doc: 'overview' },
]

function Box({ n }: { n: NodeT }) {
  return (
    <div style={{ ...tone(n.tone), borderLeftColor: 'var(--tone)', borderLeftStyle: 'solid' }} className="rounded-xl border border-l-[3px] border-ink/10 bg-surface px-3 py-2">
      <p className="text-[13.5px] leading-tight font-semibold">{n.title}</p>
      {n.sub && <p className="mt-0.5 text-[12px] leading-snug text-ink/60">{n.sub}</p>}
    </div>
  )
}

function ArchitectureDiagram({ onOpen }: { onOpen: (doc: string) => void }) {
  return (
    <Panel
      id="architecture"
      icon={Layers}
      tone="pressure"
      title="Architecture"
      sub="Data moves through seven stages. A role that fails is shown as failed and the others carry on. The language model reads the finished ranking and never changes it."
      right={
        <Button size="sm" icon={ArrowRight} onClick={() => onOpen('architecture')}>
          Read architecture notes
        </Button>
      }
    >
      <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Architecture stages in order">
        {STAGES.map((s) => {
          const target = DOCS.find((d) => d.id === s.doc)!
          return (
            <li key={s.step} className={`flex min-w-0 flex-col ${s.step === '07' ? 'lg:col-span-2' : ''}`} style={tone(s.tone)}>
              <button type="button" onClick={() => onOpen(s.doc)} aria-label={`${s.title}: open ${target.label}`} className="group mb-2.5 flex items-center gap-2.5 rounded-xl text-left">
                <span className="chip-icon size-9 shrink-0 transition-transform duration-200 group-hover:scale-105">
                  <s.icon className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="label block !text-[11.5px]">Stage {s.step}</span>
                  <span className="block text-[15px] leading-tight font-semibold tracking-[-0.01em]">{s.title}</span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-ink/45 transition duration-200 group-hover:translate-x-0.5 group-hover:text-ink" aria-hidden />
              </button>
              <div className={`flex flex-1 flex-col gap-2 rounded-2xl border border-ink/10 bg-ink/[0.025] p-2 ${s.step === '07' ? 'lg:grid lg:grid-cols-2' : ''}`}>
                {s.nodes.map((n) => (
                  <Box key={n.title} n={n} />
                ))}
              </div>
            </li>
          )
        })}
      </ol>
      <p className="mt-4 text-[13px] text-ink/60">Select a stage title to open the document that explains it. The Mermaid source of this diagram is in the Architecture document and renders on GitHub.</p>
    </Panel>
  )
}

/* ---------- markdown ---------- */

marked.setOptions({ gfm: true, breaks: false })

const STYLE = `
.docs-md{font-size:15px;line-height:1.72;color:color-mix(in srgb,var(--color-ink) 86%,transparent);overflow-wrap:anywhere}
.docs-md>:first-child{margin-top:0}
.docs-md :is(h2,h3,h4,h5){scroll-margin-top:9.5rem}
@media(min-width:1024px){.docs-md :is(h2,h3,h4,h5){scroll-margin-top:calc(var(--header-h) + 2.75rem)}}
.docs-md>:is(p,ul,ol,blockquote,h2,h3,h4,h5){max-width:72ch}
.docs-md h2{font-family:var(--font-display);font-size:clamp(1.8rem,3vw,2.4rem);line-height:1.08;font-weight:700;letter-spacing:-.035em;color:var(--color-ink);margin:0 0 .6em}
.docs-md h3{font-family:var(--font-display);font-size:1.45rem;font-weight:650;letter-spacing:-.02em;color:var(--color-ink);margin:2.1em 0 .6em;padding-top:1.1em;border-top:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent)}
.docs-md h4{font-family:var(--font-display);font-size:1.1rem;font-weight:650;color:var(--color-ink);margin:1.6em 0 .4em}
.docs-md h5{font-weight:650;color:var(--color-ink);margin:1.4em 0 .3em}
.docs-md p{margin:.8em 0}
.docs-md a{color:var(--color-accent);text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px;border-radius:3px}
.docs-md a:hover{text-decoration-thickness:2px}
.docs-md strong{color:var(--color-ink);font-weight:650}
.docs-md ul,.docs-md ol{margin:.8em 0;padding-left:1.4em}
.docs-md ul{list-style:disc}.docs-md ol{list-style:decimal}
.docs-md li{margin:.3em 0}.docs-md li::marker{color:color-mix(in srgb,var(--color-ink) 50%,transparent)}
.docs-md code{font-family:var(--font-mono);font-size:.86em;padding:.12em .4em;border-radius:6px;background:color-mix(in srgb,var(--color-ink) 7%,transparent);color:var(--color-ink)}
.docs-md .pre{position:relative;margin:1em 0}
.docs-md pre{margin:0;padding:14px 16px;border-radius:14px;overflow-x:auto;background:var(--color-panel);border:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent);line-height:1.55}
.docs-md pre code{padding:0;background:none;font-size:12.5px;white-space:pre;overflow-wrap:normal}
.docs-md .copy{position:absolute;top:8px;right:8px;display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border-radius:9px;font:600 12px var(--font-sans);color:color-mix(in srgb,var(--color-ink) 70%,transparent);background:var(--color-surface);border:1px solid color-mix(in srgb,var(--color-ink) 12%,transparent);opacity:0;transition:opacity .2s,color .2s,border-color .2s}
.docs-md .pre:hover .copy,.docs-md .copy:focus-visible{opacity:1}
.docs-md .copy:hover{color:var(--color-ink);border-color:color-mix(in srgb,var(--color-accent) 45%,transparent)}
@media(hover:none){.docs-md .copy{opacity:1;height:40px}}
.docs-md blockquote{margin:1em 0;padding:.6em 1em;border-left:3px solid var(--color-accent);border-radius:0 12px 12px 0;background:color-mix(in srgb,var(--color-accent) 7%,transparent)}
.docs-md blockquote p{margin:.3em 0}
.docs-md hr{border:0;border-top:1px solid color-mix(in srgb,var(--color-ink) 12%,transparent);margin:2em 0}
.docs-md .tbl{margin:1em 0;overflow-x:auto;border-radius:14px;border:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent)}
.docs-md table{width:100%;min-width:560px;border-collapse:collapse;font-size:13.5px;line-height:1.5}
.docs-md th{text-align:left;font-family:var(--font-mono);font-size:11.5px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:color-mix(in srgb,var(--color-ink) 65%,transparent);background:color-mix(in srgb,var(--color-ink) 4%,var(--color-surface));padding:9px 12px;white-space:nowrap}
.docs-md td:first-child{min-width:7rem}
.docs-md td{padding:9px 12px;vertical-align:top;border-top:1px solid color-mix(in srgb,var(--color-ink) 8%,transparent)}
.docs-md td code{white-space:nowrap}
.docs-md tbody tr:hover td{background:color-mix(in srgb,var(--color-accent) 4%,transparent)}
.docs-md :is(.tbl,pre):focus-visible{outline:2px solid var(--color-accent);outline-offset:2px}
`

type Heading = { id: string; text: string; sub: boolean }
const compiled = new Map<string, { html: string; heads: Heading[] }>()

/* The Markdown is repository-owned (never user input), so it is rendered as HTML directly.
   Headings move down one level (the page already has its h1 and the panel h2), get GitHub-style ids so
   in-document links work, and feed the contents list. Tables and code get scroll wrappers; code gets a copy button. */
function compile(md: string) {
  const hit = compiled.get(md)
  if (hit) return hit
  const heads: Heading[] = []
  const seen = new Map<string, number>()
  // the README's screenshot block is for GitHub; inside the app it would show the app to itself
  const html = (marked.parse(md.replace(/<!-- showcase:start -->[\s\S]*?<!-- showcase:end -->/g, ''), { async: false }) as string)
    .replace(/<h([1-5])[^>]*>([\s\S]*?)<\/h\1>/g, (_, n: string, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-') || 'section'
      const k = seen.get(base) ?? 0
      seen.set(base, k + 1)
      const id = k ? `${base}-${k}` : base
      if (n === '2' || n === '3') heads.push({ id, text, sub: n === '3' })
      return `<h${+n + 1} id="${id}">${inner}</h${+n + 1}>`
    })
    .replace(/<table>/g, '<div class="tbl" tabindex="0" role="region" aria-label="Table, scrolls sideways when wide"><table>')
    .replace(/<\/table>/g, '</table></div>')
    .replace(/<pre>/g, '<div class="pre"><button type="button" class="copy" data-copy aria-label="Copy code">Copy</button><pre tabindex="0">')
    .replace(/<\/pre>/g, '</pre></div>')
    .replace(/<a href="(https?:)/g, '<a target="_blank" rel="noreferrer" href="$1')
  const out = { html, heads }
  compiled.set(md, out)
  return out
}

function Markdown({ html, onOpen }: { html: string; onOpen: (doc: string, hash?: string) => void }) {
  return (
    <div
      className="docs-md"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const t = e.target as HTMLElement
        const copy = t.closest<HTMLElement>('[data-copy]')
        if (copy) {
          const text = copy.parentElement?.querySelector('pre')?.textContent ?? ''
          navigator.clipboard.writeText(text).then(
            () => toast('Code copied'),
            () => toast('Could not copy. Select the code and copy it by hand.', 'crit'),
          )
          return
        }
        const a = t.closest('a')
        const href = a?.getAttribute('href') ?? ''
        if (!a || /^(https?:|mailto:)/.test(href)) return
        e.preventDefault() // a repository path must not navigate the SPA
        const [path, hash] = href.split('#')
        if (!path) return void document.getElementById(decodeURIComponent(hash ?? ''))?.scrollIntoView()
        const file = path.split('/').pop() ?? ''
        if (file in BY_FILE) onOpen(BY_FILE[file], hash ? decodeURIComponent(hash) : undefined)
        else toast(`${path} is in the repository and is not part of this page`, 'accent')
      }}
    />
  )
}

/* ---------- contents list with the current section highlighted ---------- */

function Contents({ heads, active }: { heads: Heading[]; active: string }) {
  const bar = useId()
  return (
    <ul className="relative flex flex-col border-l border-ink/10">
      {heads.map((h) => {
        const on = h.id === active
        return (
          <li key={h.id}>
            <button
              type="button"
              aria-current={on ? 'location' : undefined}
              onClick={() => document.getElementById(h.id)?.scrollIntoView()}
              className={`relative block w-full py-1.5 pr-2 text-left text-[13.5px] leading-snug transition-colors duration-200 ${h.sub ? 'pl-7' : 'pl-4'} ${on ? 'font-semibold text-ink' : 'text-ink/60 hover:text-ink'}`}
            >
              {on && <motion.span layoutId={bar} className="bg-brand absolute top-1 bottom-1 -left-px w-0.5 rounded-full" transition={{ duration: 0.3, ease: EASE }} />}
              {h.text}
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/* ---------- page ---------- */

export default function DocsPage() {
  const [param, setParam] = useQueryParam('doc')
  const legacy = DOCS.find((d) => `#${d.id}` === window.location.hash)?.id // links from before the document moved to ?doc=
  const doc = DOCS.find((d) => d.id === param) ?? DOCS.find((d) => d.id === legacy) ?? DOCS[0]
  const index = DOCS.indexOf(doc)
  const source = FILES[doc.file]
  const { html, heads } = useMemo(() => (source ? compile(source) : { html: '', heads: [] }), [source])
  const minutes = source ? Math.max(1, Math.round(source.split(/\s+/).length / 200)) : 0

  const reader = useRef<HTMLDivElement>(null)
  const after = useRef<string | null | undefined>(undefined) // set by open(): where to land once the new document is on screen
  const listBar = useId()
  const [active, setActive] = useState('')

  const open = (id: string, hash?: string) => {
    if (id === doc.id && hash) return void document.getElementById(hash)?.scrollIntoView()
    after.current = hash ?? null
    setParam(id)
  }

  useEffect(() => {
    if (after.current === undefined) return
    const el = after.current ? document.getElementById(after.current) : reader.current
    el?.scrollIntoView()
    after.current = undefined
  }, [doc.id])

  useEffect(() => {
    let raf = 0
    const spy = () => {
      raf = 0
      let cur = ''
      for (const h of heads) {
        const el = document.getElementById(h.id)
        if (el && el.getBoundingClientRect().top <= 160) cur = h.id
      }
      setActive(cur)
    }
    const onScroll = () => void (raf ||= requestAnimationFrame(spy))
    spy()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(raf)
    }
  }, [heads])

  const copyLink = () =>
    navigator.clipboard.writeText(window.location.href).then(
      () => toast(`Link to ${doc.label} copied`),
      () => toast('Could not copy the link. Copy it from the address bar.', 'crit'),
    )
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView()
  const prev = DOCS[index - 1]
  const next = DOCS[index + 1]

  return (
    <div className="pb-16">
      <style>{STYLE}</style>
      <PageHeader
        label="Documentation"
        title="Project"
        accent="docs"
        meta={<Badge icon={FileCode2}>{DOCS.filter((d) => FILES[d.file]).length} documents from the repository</Badge>}
        actions={
          <>
            <Button size="sm" onClick={() => jump('architecture')}>
              Architecture
            </Button>
            <Button size="sm" onClick={() => jump('documents')}>
              Documents
            </Button>
          </>
        }
      >
        The architecture diagram, then the setup guide, data note, responsible design note, demo script, ingest rules and queue contract. They are the Markdown files that sit in the repository.
      </PageHeader>

      <ArchitectureDiagram onOpen={(id) => open(id)} />

      <div id="documents" className="mt-6 grid scroll-mt-[calc(var(--header-h)_+_1.75rem)] gap-5 lg:grid-cols-[250px_minmax(0,1fr)] xl:grid-cols-[250px_minmax(0,1fr)_220px]">
        {/* phones and tablets: one select that stays under the bar */}
        <div className="glass sticky top-[4.75rem] z-30 -mx-1 rounded-2xl p-2 lg:hidden">
          <label className="flex items-center gap-3">
            <span className="label shrink-0 pl-2">Document</span>
            <span className="relative min-w-0 flex-1">
              <select value={doc.id} onChange={(e) => open(e.target.value)} className="h-11 w-full appearance-none rounded-xl border border-ink/12 bg-surface pr-9 pl-3 text-[14px] font-semibold">
                {DOCS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink/60" aria-hidden />
            </span>
          </label>
        </div>

        {/* wide screens: a list that stays in view while reading */}
        <nav aria-label="Documents" className="card scroll-thin hidden rounded-3xl p-2 lg:sticky lg:top-[calc(var(--header-h)_+_1.75rem)] lg:block lg:max-h-[calc(100dvh_-_var(--header-h)_-_2.75rem)] lg:self-start lg:overflow-y-auto">
          {DOCS.map((d) => {
            const on = d.id === doc.id
            return (
              <button key={d.id} type="button" onClick={() => open(d.id)} aria-current={on ? 'page' : undefined} style={tone(d.tone)} className="relative flex w-full items-center gap-3 rounded-2xl px-2.5 py-2.5 text-left">
                {on && <motion.span layoutId={listBar} className="absolute inset-0 rounded-2xl border border-accent/30 bg-accent/[0.08]" transition={{ duration: 0.3, ease: EASE }} />}
                <span className="chip-icon relative size-9 shrink-0">
                  <d.icon className="size-4" />
                </span>
                <span className="relative min-w-0">
                  <span className={`block text-[14px] leading-tight font-semibold ${on ? 'text-ink' : 'text-ink/80'}`}>{d.label}</span>
                  <span className="mt-0.5 block text-[12.5px] leading-snug text-ink/60">{d.blurb}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <article ref={reader} className="card min-w-0 scroll-mt-44 rounded-3xl p-5 md:p-8 lg:scroll-mt-[calc(var(--header-h)_+_1.75rem)]" aria-label={doc.label} style={tone(doc.tone)}>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-ink/10 pb-5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="chip-icon size-10 shrink-0">
                <doc.icon className="size-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="label break-all">{pathOf(doc)}</p>
                <p className="mt-0.5 flex items-center gap-1.5 text-[13px] text-ink/60">
                  {source ? (
                    <>
                      <Clock className="size-3.5" />
                      {minutes} min read
                    </>
                  ) : (
                    'not available'
                  )}
                </p>
              </div>
            </div>
            <Button size="sm" icon={Link2} onClick={copyLink}>
              Copy link
            </Button>
          </div>

          {source ? (
            <>
              {heads.length > 1 && (
                <details className="group mb-6 rounded-2xl border border-ink/10 xl:hidden">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-[14px] font-semibold [&::-webkit-details-marker]:hidden">
                    On this page
                    <ChevronDown className="size-4 text-ink/60 transition-transform duration-200 group-open:rotate-180" aria-hidden />
                  </summary>
                  <div className="px-4 pb-3">
                    <Contents heads={heads} active={active} />
                  </div>
                </details>
              )}
              <Markdown html={html} onOpen={open} />
              {(prev || next) && (
                <nav aria-label="Neighbouring documents" className="mt-10 grid gap-3 border-t border-ink/10 pt-6 sm:grid-cols-2">
                  {[prev, next].map((d, i) =>
                    d ? (
                      <button key={d.id} type="button" onClick={() => open(d.id)} className={`card card-lift flex min-h-14 flex-col rounded-2xl px-4 py-3 text-left ${i ? 'sm:col-start-2 sm:items-end sm:text-right' : ''}`}>
                        <span className="label">{i ? 'Next' : 'Previous'}</span>
                        <span className="mt-0.5 text-[14.5px] font-semibold">{d.label}</span>
                      </button>
                    ) : null,
                  )}
                </nav>
              )}
            </>
          ) : (
            <EmptyState icon={FileCode2} tone="warn" title={`${doc.file} is not in this build`}>
              This page reads the repository Markdown when the web image is built. Build the image with the repository root as its context, or read the file in the repository.
            </EmptyState>
          )}
        </article>

        {/* very wide screens: contents beside the text */}
        <aside aria-label="Contents of this document" className="hidden xl:sticky xl:top-[calc(var(--header-h)_+_1.75rem)] xl:block xl:max-h-[calc(100dvh_-_var(--header-h)_-_2.75rem)] xl:self-start xl:overflow-y-auto">
          {heads.length > 1 && (
            <>
              <p className="label mb-2 pl-4">On this page</p>
              <Contents heads={heads} active={active} />
            </>
          )}
        </aside>
      </div>
    </div>
  )
}
