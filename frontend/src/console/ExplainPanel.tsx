import { CheckCircle2, ChevronDown, Clock, FileText, Languages, Loader2, RefreshCw, ShieldAlert, Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { tone } from '../shared'

/** GET /api/explain/{dma_id} (backend/app/explain.py). */
type Brief = {
  dma_id: string
  en: string
  bn: string
  source: 'llm' | 'template'
  model: string | null
  reason: string | null
  numbers_checked: string[]
  rejected_numbers: string[]
  cached: boolean
  latency_ms: number
  payload_hash: string
}

/**
 * Grounded brief for the evidence drawer. On demand only: a free model can be slow or busy (the backend caps it) and each call costs quota.
 * Every number in an AI brief was checked against the evidence; if the model fails, a template built from the evidence card is shown instead.
 */
export function ExplainPanel({ dmaId }: { dmaId: string }) {
  const [brief, setBrief] = useState<Brief | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [secs, setSecs] = useState(0)
  const abort = useRef<AbortController | null>(null)

  // a new DMA in the drawer starts clean; an in-flight request for the old one is dropped
  useEffect(() => {
    abort.current?.abort()
    setBrief(null)
    setError(null)
    setBusy(false)
    setOpen(false)
  }, [dmaId])
  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => {
    if (!busy) return
    setSecs(0)
    const id = setInterval(() => setSecs((s) => s + 1), 1000)
    return () => clearInterval(id)
  }, [busy])

  async function generate(refresh: boolean) {
    abort.current?.abort()
    const ctl = (abort.current = new AbortController())
    setBusy(true)
    setError(null)
    try {
      const r = await fetch(`/api/explain/${encodeURIComponent(dmaId)}${refresh ? '?refresh=1' : ''}`, { signal: ctl.signal })
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`)
      const d: Brief = await r.json()
      if (!ctl.signal.aborted) setBrief(d)
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message)
    } finally {
      if (!ctl.signal.aborted) setBusy(false)
    }
  }

  const ai = brief?.source === 'llm'
  return (
    <section className="card p-4" aria-label="AI brief">
      <header className="flex flex-wrap items-center gap-2">
        <span className="chip-icon" style={tone('voice')}>
          <Sparkles className="size-4" />
        </span>
        <h3 className="font-display text-[15px] font-semibold">Brief in English and বাংলা</h3>
        <span className="ml-auto flex gap-2">
          {brief && (
            <button className="inline-flex items-center gap-1 rounded-lg border border-ink/15 px-2.5 py-1.5 text-[12px] font-semibold text-ink/70 hover:bg-ink/[0.05] disabled:opacity-50" disabled={busy} onClick={() => generate(true)} title="Ask the model again, skipping the cache">
              <RefreshCw className="size-3.5" /> Regenerate
            </button>
          )}
          {!brief && (
            <button className="bg-brand inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-semibold text-white disabled:opacity-60" disabled={busy} onClick={() => generate(false)}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Generate brief
            </button>
          )}
        </span>
      </header>

      {!brief && !busy && !error && <p className="mt-2 text-[12.5px] text-ink/55">Writes a short operator brief and a Bangla alert from this case&apos;s evidence only. Generated on request; the platform recommends, a person decides.</p>}
      {busy && (
        <p className="mt-3 flex items-center gap-2 text-[12.5px] text-ink/65" role="status">
          <Loader2 className="size-3.5 animate-spin" /> Writing the brief and checking every number… {secs}s <span className="text-ink/45">(free models can be slow or busy; if the model fails or times out, a checked template is shown)</span>
        </p>
      )}
      {error && (
        <p className="mt-3 flex items-start gap-2 rounded-lg bg-crit/10 px-3 py-2 text-[12.5px] text-crit" role="alert">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" /> Could not reach the brief service: {error}
        </p>
      )}

      {brief && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" style={tone(ai ? 'ok' : 'warn')}>
            <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11.5px] font-semibold" style={{ color: 'var(--tone)', background: 'color-mix(in srgb, var(--tone) 13%, transparent)' }}>
              {ai ? <CheckCircle2 className="size-3.5" /> : <FileText className="size-3.5" />}
              {ai
                ? `AI brief · every number checked against the evidence (model ${brief.model})`
                : brief.reason?.startsWith('AI draft rejected')
                  ? `Template brief · ${brief.reason}`
                  : `Template brief · LLM unavailable: ${brief.reason}`}
            </span>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <article>
              <div className="label mb-1 flex items-center gap-1.5">
                <Languages className="size-3.5" /> English
              </div>
              <p className="text-[13.5px] leading-relaxed text-ink/90">{brief.en}</p>
            </article>
            <article>
              <div className="label mb-1 flex items-center gap-1.5">
                <Languages className="size-3.5" /> বাংলা
              </div>
              <p lang="bn" className="font-bn text-[15px] leading-relaxed text-ink/90">
                {brief.bn}
              </p>
            </article>
          </div>

          <div className="border-t border-ink/10 pt-2 text-[11.5px] text-ink/55">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <button className="inline-flex items-center gap-1 font-semibold text-ink/70 hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
                <ChevronDown className={`size-3.5 transition-transform ${open ? 'rotate-180' : ''}`} /> {brief.numbers_checked.length} numbers and IDs checked
                {brief.rejected_numbers.length > 0 && <span className="text-warn"> · {brief.rejected_numbers.length} rejected</span>}
              </button>
              <span className="inline-flex items-center gap-1 font-mono">
                <Clock className="size-3" /> {brief.cached ? 'cached' : `${(brief.latency_ms / 1000).toFixed(1)} s`}
              </span>
              <span className="font-mono" title="sha256 of the evidence payload the brief was written from">
                evidence #{brief.payload_hash.slice(0, 8)}
              </span>
            </div>
            {open && (
              <div className="mt-2">
                <div className="flex flex-wrap gap-1.5">
                  {brief.numbers_checked.map((n) => (
                    <span key={n} className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[11px] text-ink/75">
                      {n}
                    </span>
                  ))}
                  {brief.rejected_numbers.map((n) => (
                    <span key={`x${n}`} className="rounded-md px-1.5 py-0.5 font-mono text-[11px] text-warn line-through" style={{ background: 'color-mix(in srgb, var(--color-warn) 12%, transparent)' }} title="In the AI draft but not in the evidence: the draft was discarded">
                      {n}
                    </span>
                  ))}
                </div>
                <p className="mt-1.5">Each was found in this case&apos;s evidence (allowing rounding). {ai ? 'A brief with any number not in the evidence is discarded and replaced by the template.' : 'The template is built directly from the evidence card.'}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
