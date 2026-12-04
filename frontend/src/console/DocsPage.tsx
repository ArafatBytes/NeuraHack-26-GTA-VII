import { Activity, BookOpen, Boxes, Database, FileCode2, Gauge, Layers, Scale, ScrollText, Server, ShieldCheck, Siren, type LucideIcon } from 'lucide-react'
import { marked } from 'marked'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { tone } from '../shared'

/* The documentation lives in the repository as Markdown and is rendered here, so the Docs page and the
   files judges read on GitHub are the same text. import.meta.glob (not a static import) means a build whose
   context lacks the repo-level files still compiles and shows a notice instead of failing. */
const raw = (g: Record<string, string>) => Object.fromEntries(Object.entries(g).map(([k, v]) => [k.split('/').pop()!, v]))
const FILES: Record<string, string> = {
  ...raw(import.meta.glob<string>('../../../docs/*.md', { query: '?raw', import: 'default', eager: true })),
  ...raw(import.meta.glob<string>('../../../README.md', { query: '?raw', import: 'default', eager: true })),
}

const DOCS: { id: string; file: string; label: string; blurb: string; icon: LucideIcon; tone: string }[] = [
  { id: 'overview', file: 'README.md', label: 'Overview & setup', blurb: 'Run, configure, load data, test, deploy', icon: BookOpen, tone: 'flow' },
  { id: 'architecture', file: 'ARCHITECTURE.md', label: 'Architecture', blurb: 'Ingest, roles, fusion, app, monitoring', icon: Layers, tone: 'pressure' },
  { id: 'data', file: 'DATA_NOTE.md', label: 'Data note', blurb: 'Generated data, scenarios, protocol, limits', icon: Database, tone: 'ops' },
  { id: 'responsible', file: 'RESPONSIBLE_DESIGN.md', label: 'Responsible design', blurb: 'Human boundaries, caps, false positives', icon: ShieldCheck, tone: 'voice' },
  { id: 'demo', file: 'DEMO_SCRIPT.md', label: 'Demo script', blurb: 'Scenarios B and C, click by click', icon: ScrollText, tone: 'flow' },
  { id: 'ingest', file: 'INGEST.md', label: 'Ingest rules', blurb: 'Coercions, rejection codes, storage', icon: FileCode2, tone: 'pressure' },
  { id: 'contract', file: 'QUEUE_CONTRACT.md', label: 'Queue contract', blurb: 'The shape of /api/queue', icon: Boxes, tone: 'ops' },
]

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
    { title: 'Fusion policy F1–F12', sub: 'pattern · confidence · review_required', tone: 'accent' },
    { title: 'Ranking', sub: 'risk · impact · urgency · corroboration', tone: 'accent' },
    { title: 'Fallback ranker', sub: 'when a model is unavailable', tone: 'warn' },
    { title: 'Crew optimizer', sub: 'Hungarian assignment, suggestions only', tone: 'ops' },
  ],
  app: [
    { title: 'API', sub: '/api/queue · /api/intelligence · /api/health', tone: 'accent' },
    { title: 'Command Center', sub: 'queue · 3D map · evidence drawer', tone: 'flow' },
    { title: 'Cases', sub: 'owner · status · audit', tone: 'voice' },
    { title: 'Scenarios', sub: 'replay A–E, B + C', tone: 'pressure' },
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

function Box({ n }: { n: NodeT }) {
  return (
    <div
      style={{ ...tone(n.tone), borderLeftColor: 'var(--tone)', borderLeftStyle: 'solid' }}
      className="rounded-xl border border-l-[3px] border-ink/10 bg-surface px-3 py-2"
    >
      <p className="text-[13px] leading-tight font-semibold">{n.title}</p>
      {n.sub && <p className="mt-0.5 text-[11.5px] leading-snug text-ink/60">{n.sub}</p>}
    </div>
  )
}

function Stage({ step, title, icon: Icon, toneName, nodes }: { step: string; title: string; icon: LucideIcon; toneName: string; nodes: NodeT[] }) {
  return (
    <div className="flex min-w-0 flex-col" style={tone(toneName)}>
      <div className="mb-2.5 flex items-center gap-2">
        <span className="chip-icon size-8 shrink-0">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="label !text-[10px]">{step}</p>
          <p className="truncate text-[14px] leading-tight font-semibold tracking-[-0.01em]">{title}</p>
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 rounded-2xl border border-ink/10 bg-ink/[0.025] p-2">
        {nodes.map((n) => (
          <Box key={n.title} n={n} />
        ))}
      </div>
    </div>
  )
}

function Arrow() {
  return (
    <div className="hidden items-center self-center text-ink/35 xl:flex" aria-hidden>
      <svg width="22" height="14" viewBox="0 0 22 14" fill="none">
        <path d="M1 7h18m0 0-5-5m5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

function ArchitectureDiagram() {
  const stages: [string, string, LucideIcon, string, NodeT[]][] = [
    ['sources', 'Data in', Server, 'flow', NODES.sources],
    ['ingest', 'Ingest', FileCode2, 'pressure', NODES.ingest],
    ['state', 'State', Database, 'flow', NODES.state],
    ['roles', 'Four roles, each guarded', Activity, 'flow', NODES.roles],
    ['fusion', 'Fusion and ranking', Scale, 'accent', NODES.fusion],
    ['app', 'API and operator app', Gauge, 'voice', NODES.app],
    ['monitoring', 'Monitoring', Siren, 'ok', NODES.monitoring],
  ]
  return (
    <section className="card mb-6 rounded-3xl p-5 md:p-6" aria-label="Architecture diagram">
      <div className="mb-5">
        <div>
          <p className="label">Architecture</p>
          <h2 className="mt-1 text-[22px] font-semibold tracking-[-0.02em]">From a messy feed to an owned decision</h2>
          <p className="mt-1 max-w-3xl text-[13.5px] leading-relaxed text-ink/60">
            One process, four guarded roles, one policy layer. A role that fails is shown, not hidden, and the others carry on. The language model reads the finished ranking; it never changes it.
          </p>
        </div>
      </div>
      <div className="overflow-x-auto pb-1">
        <div className="grid min-w-[300px] grid-cols-1 gap-4 md:grid-cols-2 xl:flex xl:min-w-[1180px] xl:items-stretch xl:gap-2">
          {stages.map(([step, title, icon, t, nodes], i) => (
            <div key={step} className="contents xl:flex xl:flex-1 xl:gap-2">
              <div className="min-w-0 xl:flex-1">
                <Stage step={`${i + 1}`.padStart(2, '0')} title={title} icon={icon} toneName={t} nodes={nodes} />
              </div>
              {i < stages.length - 1 && <Arrow />}
            </div>
          ))}
        </div>
      </div>
      <p className="mt-4 text-[12.5px] text-ink/55">
        The Mermaid source of this diagram is in the Architecture document below and renders on GitHub.
      </p>
    </section>
  )
}

/* ---------- markdown ---------- */

marked.setOptions({ gfm: true, breaks: false })

const STYLE = `
.docs-md{font-size:15px;line-height:1.7;color:color-mix(in srgb,var(--color-ink) 86%,transparent);overflow-wrap:anywhere}
.docs-md>:first-child{margin-top:0}
.docs-md h1{font-family:var(--font-display);font-size:clamp(1.8rem,3vw,2.5rem);line-height:1.08;font-weight:700;letter-spacing:-.035em;color:var(--color-ink);margin:0 0 .6em}
.docs-md h2{font-family:var(--font-display);font-size:1.45rem;font-weight:650;letter-spacing:-.02em;color:var(--color-ink);margin:2.1em 0 .6em;padding-top:1.1em;border-top:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent)}
.docs-md h3{font-family:var(--font-display);font-size:1.1rem;font-weight:650;color:var(--color-ink);margin:1.6em 0 .4em}
.docs-md p{margin:.8em 0}
.docs-md a{color:var(--color-accent);text-decoration:underline;text-underline-offset:3px;text-decoration-thickness:1px}
.docs-md strong{color:var(--color-ink);font-weight:650}
.docs-md ul,.docs-md ol{margin:.8em 0;padding-left:1.4em}
.docs-md ul{list-style:disc}.docs-md ol{list-style:decimal}
.docs-md li{margin:.3em 0}.docs-md li::marker{color:color-mix(in srgb,var(--color-ink) 40%,transparent)}
.docs-md code{font-family:var(--font-mono);font-size:.86em;padding:.12em .4em;border-radius:6px;background:color-mix(in srgb,var(--color-ink) 7%,transparent);color:var(--color-ink)}
.docs-md pre{margin:1em 0;padding:14px 16px;border-radius:14px;overflow-x:auto;background:var(--color-panel);border:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent);line-height:1.55}
.docs-md pre code{padding:0;background:none;font-size:12.5px}
.docs-md blockquote{margin:1em 0;padding:.6em 1em;border-left:3px solid var(--color-accent);border-radius:0 12px 12px 0;background:color-mix(in srgb,var(--color-accent) 7%,transparent)}
.docs-md blockquote p{margin:.3em 0}
.docs-md hr{border:0;border-top:1px solid color-mix(in srgb,var(--color-ink) 12%,transparent);margin:2em 0}
.docs-md .tbl{margin:1em 0;overflow-x:auto;border-radius:14px;border:1px solid color-mix(in srgb,var(--color-ink) 10%,transparent)}
.docs-md table{width:100%;border-collapse:collapse;font-size:13.5px;line-height:1.5}
.docs-md th{position:sticky;top:0;text-align:left;font-family:var(--font-mono);font-size:11px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:color-mix(in srgb,var(--color-ink) 60%,transparent);background:color-mix(in srgb,var(--color-ink) 4%,var(--color-surface));padding:9px 12px;white-space:nowrap}
.docs-md td{padding:9px 12px;vertical-align:top;border-top:1px solid color-mix(in srgb,var(--color-ink) 8%,transparent)}
.docs-md td code{white-space:nowrap}
.docs-md tbody tr:hover td{background:color-mix(in srgb,var(--color-accent) 4%,transparent)}
.docs-md code.language-mermaid,.docs-md pre:has(.language-mermaid){font-size:12px}
`

/* The Markdown is repository-owned (never user input), so it is rendered as HTML directly.
   Tables get a scroll wrapper; links to other .md files switch tabs instead of leaving the app. */
function render(md: string): string {
  const html = marked.parse(md, { async: false }) as string
  return html.replace(/<table>/g, '<div class="tbl"><table>').replace(/<\/table>/g, '</table></div>')
}

function Markdown({ source, onOpen }: { source: string; onOpen: (file: string) => void }) {
  const html = useMemo(() => render(source), [source])
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelectorAll('a').forEach((a) => {
      const href = a.getAttribute('href') ?? ''
      if (/^https?:/.test(href)) {
        a.target = '_blank'
        a.rel = 'noreferrer'
      }
    })
  }, [html])
  return (
    <div
      ref={ref}
      className="docs-md"
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        const href = a?.getAttribute('href') ?? ''
        const file = href.split('#')[0].split('/').pop() ?? ''
        if (a && !/^https?:/.test(href) && !href.startsWith('#')) {
          e.preventDefault() // a repository path that is not a bundled page must not navigate the SPA
          if (file in FILES) onOpen(file)
        }
      }}
    />
  )
}

/* ---------- page ---------- */

function Missing({ file }: { file: string }): ReactNode {
  return (
    <div className="rounded-2xl border border-dashed border-ink/20 p-8 text-center">
      <p className="font-semibold">{file} is not bundled in this build.</p>
      <p className="mt-1 text-[13.5px] text-ink/60">The Docs page reads the repository’s Markdown at build time. Build the web image with the repository root as its context, or read the file in the repository.</p>
    </div>
  )
}

export default function DocsPage() {
  const initial = DOCS.find((d) => `#${d.id}` === window.location.hash)?.id ?? DOCS[0].id
  const [id, setId] = useState(initial)
  const doc = DOCS.find((d) => d.id === id)!
  const source = FILES[doc.file]
  const top = useRef<HTMLDivElement>(null)

  const open = (docId: string) => {
    setId(docId)
    history.replaceState(null, '', `#${docId}`)
    top.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <div className="pt-8 pb-16">
      <style>{STYLE}</style>
      <div className="max-w-3xl">
        <p className="label flex items-center gap-3">
          <span className="bg-brand rounded-full px-2.5 py-1 text-[11px] tracking-[0.1em]">DOCS</span>
          Documentation
        </p>
        <h1 className="mt-4 text-[clamp(1.9rem,3.4vw,2.8rem)] leading-[1.05] font-bold tracking-[-0.035em]">How Probaho is built, what it assumes, where it stops.</h1>
        <p className="mt-3 text-[15.5px] leading-relaxed text-ink/65">The architecture, the data note, the responsible-design note and the demo script, from the same Markdown files that sit in the repository.</p>
      </div>

      <div className="mt-8">
        <ArchitectureDiagram />
      </div>

      <div ref={top} className="grid scroll-mt-24 gap-6 lg:grid-cols-[250px_minmax(0,1fr)]">
        <nav aria-label="Documents" className="flex gap-2 overflow-x-auto pb-1 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:flex-col lg:self-start lg:overflow-y-auto lg:pb-0">
          {DOCS.map((d) => {
            const active = d.id === id
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => open(d.id)}
                aria-current={active ? 'page' : undefined}
                style={tone(d.tone)}
                className={`flex shrink-0 items-center gap-3 rounded-2xl border px-3 py-2.5 text-left transition-colors duration-200 lg:shrink ${active ? 'border-accent/40 bg-accent/[0.08]' : 'border-ink/10 bg-surface hover:border-ink/25'}`}
              >
                <span className="chip-icon size-9 shrink-0">
                  <d.icon className="size-4" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[13.5px] leading-tight font-semibold whitespace-nowrap lg:whitespace-normal">{d.label}</span>
                  <span className="mt-0.5 hidden text-[11.5px] leading-snug text-ink/55 lg:block">{d.blurb}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <article className="card min-w-0 rounded-3xl p-5 md:p-8" aria-label={doc.label}>
          <p className="label mb-5 flex items-center gap-2">
            <FileCode2 className="size-3.5" />
            {doc.file === 'README.md' ? doc.file : `docs/${doc.file}`}
          </p>
          {source ? <Markdown source={source} onOpen={(f) => open(DOCS.find((d) => d.file === f)!.id)} /> : <Missing file={doc.file} />}
        </article>
      </div>
    </div>
  )
}
