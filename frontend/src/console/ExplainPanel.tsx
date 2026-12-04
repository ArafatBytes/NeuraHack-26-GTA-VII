import { Check, ChevronDown, Copy, FileText, Languages, RefreshCw } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { EASE } from '../shared'
import { Badge, Button, ErrorNote, Panel, Segmented, Skeleton, toast } from './ui'

/** GET /api/explain/{dma_id} (backend/app/explain.py). `source` is 'llm' when a model wrote it and every number passed the check, else 'template' with the `reason`. */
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

type Lang = 'en' | 'bn'

/** The template writes its English as one line with these labels in it; start each on its own line. Model text without them stays as one paragraph. */
const SECTION = /\s(?=(?:Evidence|Impact|Safe next step|Caveat): )/

/**
 * Grounded brief for the evidence drawer. On demand only: a free model can be slow or busy (the backend caps it) and each call costs quota.
 * Every number in a model brief was checked against the evidence; if the model fails, a template built from the evidence card is shown instead.
 */
export function ExplainPanel({ dmaId }: { dmaId: string }) {
  const [brief, setBrief] = useState<Brief | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lang, setLang] = useState<Lang>('en')
  const [copied, setCopied] = useState<Lang | null>(null)
  const [secs, setSecs] = useState(0)
  const abort = useRef<AbortController | null>(null)

  // a new DMA in the drawer starts clean; an in-flight request for the old one is dropped
  useEffect(() => {
    abort.current?.abort()
    setBrief(null)
    setError(null)
    setBusy(false)
    setLang('en')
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
      if (ctl.signal.aborted) return
      setBrief(d)
      toast(d.source === 'llm' ? `Brief for ${dmaId} written and checked` : `Brief for ${dmaId} built from the evidence card`, d.source === 'llm' ? 'ok' : 'warn')
    } catch (e) {
      if (!ctl.signal.aborted) setError((e as Error).message)
    } finally {
      if (!ctl.signal.aborted) setBusy(false)
    }
  }

  async function copy(l: Lang) {
    try {
      await navigator.clipboard.writeText(brief![l])
      setCopied(l)
      setTimeout(() => setCopied((c) => (c === l ? null : c)), 1800)
      toast(l === 'en' ? 'English brief copied' : 'Bangla brief copied')
    } catch {
      toast('Could not copy. Select the text and copy it by hand.', 'crit')
    }
  }

  const llm = brief?.source === 'llm'
  const first = !brief
  const idle = first && !busy && !error
  return (
    <Panel
      icon={Languages}
      title="Brief in English and বাংলা"
      sub="A short operator brief and a Bangla alert, written from this case's evidence only. Generated on request; the platform recommends, a person decides."
      right={
        <Button
          variant={first ? 'primary' : 'secondary'}
          size={first ? 'md' : 'sm'}
          icon={first ? FileText : RefreshCw}
          busy={busy}
          onClick={() => generate(!first)}
          data-tip={first ? undefined : 'Ask the model again and skip the saved copy'}
        >
          {first ? (error ? 'Try again' : 'Generate brief') : 'Regenerate'}
        </Button>
      }
    >
      {idle ? null : (
        <>
          {busy && first && (
            <div role="status" aria-live="polite">
              <div className="space-y-2.5 rounded-2xl bg-ink/[0.035] p-4 md:p-5" aria-hidden="true">
                <Skeleton className="h-4 w-11/12 rounded-md" />
                <Skeleton className="h-4 w-full rounded-md" />
                <Skeleton className="h-4 w-9/12 rounded-md" />
              </div>
              <p className="mt-3 text-[13px] text-ink/65">
                Writing the brief and checking every number, <span className="font-mono tabular-nums">{secs} s</span>. If the model is slow or fails, a brief built from the evidence card is shown
                instead.
              </p>
            </div>
          )}

          {error && !busy && (
            <div>
              <ErrorNote title="Could not get the brief" detail={error}>
                Nothing was changed. Check that the API is running, then use Try again.
              </ErrorNote>
            </div>
          )}

          {brief && (
            <div className="space-y-4" aria-live="polite" aria-busy={busy}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Segmented
                  label="Brief language"
                  value={lang}
                  onChange={setLang}
                  options={[
                    { value: 'en', label: 'English' },
                    {
                      value: 'bn',
                      label: <span className="font-bn text-[14px]">বাংলা</span>,
                    },
                  ]}
                />
                <Button size="sm" icon={copied === lang ? Check : Copy} onClick={() => copy(lang)}>
                  {copied === lang ? 'Copied' : lang === 'en' ? 'Copy English' : 'Copy Bangla'}
                </Button>
              </div>

              <div className={`rounded-2xl border border-ink/8 bg-ink/[0.035] p-4 transition-opacity duration-200 md:p-5 ${busy ? 'opacity-50' : ''}`}>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div key={lang} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.2, ease: EASE }}>
                    {lang === 'en' ? (
                      <div className="space-y-1.5 text-[14.5px] leading-relaxed text-ink/90">
                        {brief.en.split(SECTION).map((part) => (
                          <p key={part}>{part}</p>
                        ))}
                      </div>
                    ) : (
                      <p lang="bn" className="font-bn text-[16px] leading-[1.75] text-ink/90">
                        {brief.bn}
                      </p>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>

              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <Badge tone={llm ? 'ok' : 'warn'} icon={llm ? Check : FileText}>
                  {llm ? 'Model brief' : 'Template brief'}
                </Badge>
                <p className="min-w-0 flex-1 basis-72 text-[13px] leading-relaxed text-ink/65">
                  {llm
                    ? `Written by ${brief.model}. Every number in it was found in this case's evidence, and a draft with a number that is not there is discarded. It only restates the evidence.`
                    : brief.reason?.startsWith('AI draft rejected')
                      ? `${brief.reason.replace(/\.$/, '')}. The template is shown instead. It is built from the evidence card and only restates it.`
                      : `The language model was not used (${brief.reason ?? 'no reason given'}). The template is built from the evidence card and only restates it.`}
                </p>
              </div>

              <details className="group border-t border-ink/10 pt-3 text-[13px] text-ink/65">
                <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg [&::-webkit-details-marker]:hidden">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-ink/75 group-hover:text-ink">
                    <ChevronDown className="size-4 transition-transform duration-200 group-open:rotate-180" />
                    {brief.numbers_checked.length} numbers and IDs checked
                    {brief.rejected_numbers.length > 0 && <span className="text-warn">, {brief.rejected_numbers.length} rejected</span>}
                  </span>
                  <span className="font-mono text-[12px]">{brief.cached ? 'saved copy' : `${(brief.latency_ms / 1000).toFixed(1)} s`}</span>
                  <span className="font-mono text-[12px]" title="Hash of the evidence payload the brief was written from">
                    evidence #{brief.payload_hash.slice(0, 8)}
                  </span>
                </summary>
                <div className="mt-3">
                  <div className="flex flex-wrap gap-1.5">
                    {brief.numbers_checked.map((n) => (
                      <span key={n} className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[12px] text-ink/75">
                        {n}
                      </span>
                    ))}
                    {brief.rejected_numbers.map((n) => (
                      <span
                        key={`x${n}`}
                        className="rounded-md px-1.5 py-0.5 font-mono text-[12px] text-warn line-through"
                        style={{
                          background: 'color-mix(in srgb, var(--color-warn) 12%, transparent)',
                        }}
                        data-tip="In the model draft but not in the evidence, so the draft was discarded"
                      >
                        {n}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2">
                    Each was found in this case's evidence, allowing for rounding.{' '}
                    {llm ? 'A brief with any number that is not in the evidence is discarded and replaced by the template.' : 'The template is built directly from the evidence card.'}
                  </p>
                </div>
              </details>
            </div>
          )}
        </>
      )}
    </Panel>
  )
}
