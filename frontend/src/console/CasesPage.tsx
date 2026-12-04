import { ArrowRight, Clock3, Download, FileJson, FileSpreadsheet, History, Loader2, ShieldAlert, UserRound, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { tone, type Health } from '../shared'
import { ago, useApi, type Dma } from './api'
import CaseActions, {
  ACTION_LABEL, ACTIVE, postJson, ReviewAck, RoleSwitcher, ROLE_LABEL, STATUS_COLOR, STATUS_LABEL, StatusPill, useActing,
  type Case, type CaseList, type CaseStatus, type Role,
} from './CaseActions'
import type { QueueItem } from './queue'

const COLUMNS: { key: string; title: string; statuses: CaseStatus[] }[] = [
  { key: 'open', title: 'Open', statuses: ['open'] },
  { key: 'assigned', title: 'Assigned', statuses: ['assigned'] },
  { key: 'acknowledged', title: 'Acknowledged', statuses: ['acknowledged'] },
  { key: 'in_progress', title: 'In progress', statuses: ['in_progress'] },
  { key: 'closed', title: 'Resolved / escalated / false positive', statuses: ['resolved', 'escalated', 'false_positive'] },
]
const RESOLUTIONS = [
  ['leak_repaired', 'Leak repaired'],
  ['no_leak_found_after_survey', 'No leak found after survey'],
  ['meter_or_billing_corrected', 'Meter or billing data corrected'],
  ['pressure_issue_resolved', 'Pressure issue resolved'],
  ['referred_to_zone_engineer', 'Referred to zone engineer'],
] as const
const pct = (x: number | null) => (x == null ? 'not set' : `${Math.round(x * 100)}%`)
const bstFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dhaka', hour12: false })
const bst = (iso: string | null) => (iso ? `${bstFmt.format(new Date(iso))} BST` : 'n/a')

/* ---------- board ---------- */

function CaseCard({ c, name, onPick, selected }: { c: Case; name?: string; onPick: () => void; selected: boolean }) {
  const of = c.opened_from
  return (
    <button
      type="button"
      onClick={onPick}
      aria-label={`${c.case_id} ${c.dma_id} ${STATUS_LABEL[c.status]}`}
      className={`card card-lift w-full rounded-2xl p-3.5 text-left ${selected ? 'ring-2 ring-accent' : ''}`}
      style={{ borderLeft: `4px solid ${STATUS_COLOR[c.status]}` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
        <div className="min-w-0">
          <p className="font-mono text-[11.5px] text-ink/50">{c.case_id}</p>
          <p className="text-[14.5px] font-semibold whitespace-nowrap">{c.dma_id}</p>
          {name && <p className="truncate text-[12px] text-ink/55">{name}</p>}
        </div>
        <StatusPill status={c.status} />
      </div>
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1 text-[12.5px]">
        <dt className="text-ink/50">Owner</dt>
        <dd className="truncate font-medium">{c.owner} <span className="font-normal text-ink/45">({c.owner_role.replace('_', ' ')})</span></dd>
        <dt className="text-ink/50">Sent to</dt>
        <dd className="truncate">{c.sent_to ?? 'not sent yet'}</dd>
        <dt className="text-ink/50">Next step</dt>
        <dd className="line-clamp-2">{c.next_step ?? '—'}</dd>
      </dl>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11.5px]">
        <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono">{of.rank != null ? `rank #${of.rank}` : 'unranked'}</span>
        <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono">priority {of.priority != null ? of.priority.toFixed(2) : 'not set'}</span>
        <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono">conf {pct(of.confidence)}</span>
        {c.needs_review_ack && (
          <span className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-semibold" style={{ background: 'color-mix(in srgb, var(--color-warn) 15%, transparent)' }}>
            <ShieldAlert className="size-3 text-warn" />
            review{c.review_acknowledged ? ' acknowledged' : ' required'}
          </span>
        )}
        <span className="ml-auto flex items-center gap-1 text-ink/50"><Clock3 className="size-3" />{ago(c.created_at)}</span>
      </div>
    </button>
  )
}

/* ---------- drawer ---------- */

function Timeline({ audit }: { audit: NonNullable<Case['audit']> }) {
  return (
    <ol className="relative ml-2 space-y-4 border-l border-ink/12 pl-5" aria-label="Audit timeline">
      {[...audit].reverse().map((a) => {
        const sys = a.actor_role === 'system'
        return (
          <li key={a.seq} className="relative">
            <span className="absolute top-1 -left-[27px] size-3 rounded-full border-2 border-surface" style={{ background: sys ? 'var(--color-warn)' : STATUS_COLOR[a.to_status] }} />
            <p className="flex flex-wrap items-center gap-x-2 text-[13px]">
              <span className="font-semibold">#{a.seq} {ACTION_LABEL[a.action] ?? a.action}</span>
              {a.from_status ? (
                <span className="inline-flex items-center gap-1 text-ink/60">{STATUS_LABEL[a.from_status]} <ArrowRight className="size-3" /> {STATUS_LABEL[a.to_status]}</span>
              ) : (
                <span className="text-ink/60">to {STATUS_LABEL[a.to_status]}</span>
              )}
            </p>
            <p className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-ink/70">
              <UserRound className="size-3" />
              {a.actor} <span className="text-ink/45">({sys ? 'automatic, recorded' : ROLE_LABEL[a.actor_role as Role]})</span>
            </p>
            {a.detail && <p className="mt-0.5 text-[12.5px] text-ink/70">{a.detail}</p>}
            {a.note && <p className="mt-1 rounded-lg bg-ink/[0.05] px-2.5 py-1.5 text-[12.5px]">“{a.note}”</p>}
            <p className="mt-1 font-mono text-[11px] leading-snug text-ink/50">
              {bst(a.at)} · platform clock {bst(a.at_platform)}
              <br />
              evidence hash {a.evidence_hash}
            </p>
          </li>
        )
      })}
    </ol>
  )
}

type CrewRow = { crew_id: string; crew_name: string; crew_type: string; status: string }

function ActionForm({ c, acting, onDone }: { c: Case; acting: ReturnType<typeof useActing>; onDone: () => void }) {
  const offered = c.available_actions[acting.role]
  const { data: crews } = useApi<CrewRow[]>('/api/data/crews')
  const [action, setAction] = useState<string | null>(null)
  const [owner, setOwner] = useState('')
  const [nextStep, setNextStep] = useState('')
  const [wo, setWo] = useState('')
  const [code, setCode] = useState<string>(RESOLUTIONS[0][0])
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const chosen = action && offered.includes(action) ? action : null
  const suggested = c.opened_from.crew_suggestion?.crew_id
  const ownerVal = owner || suggested || crews?.[0]?.crew_id || ''
  const needAck = chosen === 'assign' && c.needs_review_ack && !c.review_acknowledged

  const submit = async () => {
    if (!chosen) return
    setBusy(true)
    setErr(null)
    try {
      await postJson(`/api/cases/${c.case_id}/actions`, {
        action: chosen, actor_role: acting.role, actor: acting.actor, note: note.trim() || null,
        owner: chosen === 'assign' ? ownerVal : null, next_step: chosen === 'assign' ? nextStep.trim() || null : null,
        work_order_id: chosen === 'assign' ? wo.trim() || null : null, review_acknowledged: ack,
        resolution_code: chosen === 'resolve' || chosen === 'close' ? code : null, false_positive_reason: chosen === 'false_positive' ? reason.trim() : null,
      })
      setAction(null)
      setNote('')
      setReason('')
      setAck(false)
      onDone()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const input = 'h-9 w-full rounded-lg border border-ink/12 bg-surface px-2.5 text-[13px]'

  return (
    <section aria-label="Actions" className="rounded-2xl border border-ink/10 bg-ink/[0.025] p-4">
      <p className="label mb-2.5">Acting role (each role sees only its own actions)</p>
      <RoleSwitcher acting={acting} />
      <p className="label mt-4 mb-2.5">Actions for {ROLE_LABEL[acting.role]}</p>
      {offered.length === 0 && <p className="text-[13px] text-ink/60">Nothing this role can do while the case is {STATUS_LABEL[c.status].toLowerCase()}.</p>}
      <div className="flex flex-wrap gap-2">
        {offered.map((a) => (
          <button
            key={a}
            type="button"
            aria-pressed={chosen === a}
            onClick={() => (setAction(a), setErr(null))}
            className={`h-9 rounded-lg px-3 text-[13px] font-semibold transition duration-200 ${chosen === a ? 'bg-brand' : 'border border-ink/12 bg-surface text-ink/85 hover:border-ink/25'}`}
          >
            {ACTION_LABEL[a]}
          </button>
        ))}
      </div>
      {chosen && (
        <div className="mt-3 space-y-2.5">
          {chosen === 'assign' && (
            <>
              <label className="block text-[12.5px] text-ink/60">
                Send to (owner)
                <select value={ownerVal} onChange={(e) => setOwner(e.target.value)} className={`${input} mt-1`}>
                  {crews?.map((cr) => (
                    <option key={cr.crew_id} value={cr.crew_id}>
                      {cr.crew_id} · {cr.crew_name} ({cr.status.replace('_', ' ')}){cr.crew_id === suggested ? ' · suggested by the queue' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-[12.5px] text-ink/60">
                Next step (defaults to the queue’s recommendation)
                <input value={nextStep} onChange={(e) => setNextStep(e.target.value)} placeholder={c.next_step ?? ''} maxLength={300} className={`${input} mt-1`} />
              </label>
              <label className="block text-[12.5px] text-ink/60">
                Linked work order (optional)
                <input value={wo} onChange={(e) => setWo(e.target.value)} placeholder="e.g. WO-8831" maxLength={40} className={`${input} mt-1 font-mono`} />
              </label>
              {needAck && <ReviewAck checked={ack} onChange={setAck} reasons={c.opened_from.review_reasons} />}
            </>
          )}
          {(chosen === 'resolve' || chosen === 'close') && (
            <label className="block text-[12.5px] text-ink/60">
              Resolution
              <select value={code} onChange={(e) => setCode(e.target.value)} className={`${input} mt-1`}>
                {RESOLUTIONS.map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </select>
            </label>
          )}
          {chosen === 'false_positive' && (
            <label className="block text-[12.5px] text-ink/60">
              Reason (required)
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. meter fault explains the night-flow rise" className={`${input} mt-1`} />
            </label>
          )}
          <label className="block text-[12.5px] text-ink/60">
            Note{chosen === 'note' || chosen === 'escalate' ? ' (required)' : ' (optional)'}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} className="mt-1 w-full rounded-lg border border-ink/12 bg-surface px-2.5 py-1.5 text-[13px]" />
          </label>
          <button type="button" onClick={submit} disabled={busy || (needAck && !ack)} className="bg-brand flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-55">
            {busy && <Loader2 className="size-4 animate-spin" />}
            Confirm: {ACTION_LABEL[chosen]}
          </button>
          <p className="text-[11.5px] text-ink/50">Recorded in the audit trail as {acting.actor} ({ROLE_LABEL[acting.role]}). The platform dispatches nothing.</p>
        </div>
      )}
      {err && <p role="alert" className="mt-2.5 rounded-lg px-3 py-2 text-[13px] text-crit" style={{ background: 'color-mix(in srgb, var(--color-crit) 9%, transparent)' }}>{err}</p>}
    </section>
  )
}

function Drawer({ id, acting, rev, onChanged, onClose, name }: { id: string; acting: ReturnType<typeof useActing>; rev: number; onChanged: () => void; onClose: () => void; name?: string }) {
  const { data: c, error } = useApi<Case>(`/api/cases/${id}`, rev, 6000)
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const card = c?.opened_from.evidence_card
  const of = c?.opened_from

  return (
    <>
      <div className="fixed inset-0 z-40 bg-ink/30" onClick={onClose} aria-hidden />
      <aside role="dialog" aria-label={`Case ${id}`} className="card fixed inset-y-0 right-0 z-50 w-full max-w-[540px] space-y-5 overflow-y-auto rounded-none p-5 md:rounded-l-3xl md:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[12px] text-ink/50">{id}</p>
            <h2 className="text-[20px] font-semibold tracking-[-0.02em]">{c?.dma_id ?? '…'}</h2>
            {name && <p className="text-[13px] text-ink/60">{name}</p>}
          </div>
          <div className="flex items-center gap-2">
            {c && <StatusPill status={c.status} />}
            <button type="button" onClick={onClose} aria-label="Close" className="grid size-9 place-items-center rounded-lg border border-ink/12 hover:bg-ink/5">
              <X className="size-4" />
            </button>
          </div>
        </div>
        {error && !c && <p role="alert" className="text-[13px] text-crit">{error}</p>}
        {!c ? (
          !error && <Loader2 className="size-5 animate-spin text-ink/40" />
        ) : (
          <>
            <section aria-label="Ownership" className="rounded-2xl border border-ink/10 p-4">
              <p className="label mb-2.5">Ownership</p>
              <dl className="grid grid-cols-[7.5rem_1fr] gap-x-3 gap-y-1.5 text-[13.5px]">
                <dt className="text-ink/50">Status</dt><dd className="font-medium">{STATUS_LABEL[c.status]}</dd>
                <dt className="text-ink/50">Owner</dt><dd className="font-medium">{c.owner} <span className="font-normal text-ink/50">({ROLE_LABEL[c.owner_role]})</span></dd>
                <dt className="text-ink/50">Sent to</dt><dd className="font-medium">{c.sent_to ?? 'Not sent yet: a coordinator assigns it'}</dd>
                <dt className="text-ink/50">Next step</dt><dd>{c.next_step ?? '—'}</dd>
                {c.work_order_id && (<><dt className="text-ink/50">Work order</dt><dd className="font-mono">{c.work_order_id}</dd></>)}
                {c.resolution_code && (<><dt className="text-ink/50">Resolution</dt><dd>{c.resolution_code.replace(/_/g, ' ')}</dd></>)}
                {c.false_positive_reason && (<><dt className="text-ink/50">False positive</dt><dd>{c.false_positive_reason}</dd></>)}
                <dt className="text-ink/50">Opened</dt><dd className="text-[12.5px]">{bst(c.created_at)} · platform clock {bst(c.created_at_platform)}</dd>
                <dt className="text-ink/50">Database</dt><dd className="text-[12.5px]">{c.db_sync === 'synced' ? 'Stored in Supabase' : c.db_sync === 'pending' ? 'Waiting to sync to Supabase' : 'Memory only (Supabase not connected)'}</dd>
              </dl>
            </section>

            <ActionForm c={c} acting={acting} onDone={onChanged} />

            <section aria-label="Evidence at opening" className="rounded-2xl border border-ink/10 p-4">
              <p className="label mb-2.5">Evidence the decision rested on</p>
              {card ? (
                <div className="text-[13px]">
                  <p className="mb-1.5 font-semibold">{card.header}</p>
                  <dl className="grid grid-cols-[5rem_1fr] gap-x-2 gap-y-1.5">
                    {(['pattern', 'evidence', 'impact', 'next_step', 'caveat'] as const).map((k) => (
                      <div key={k} className="contents"><dt className="text-ink/50">{k.replace('_', ' ')}</dt><dd>{card[k]}</dd></div>
                    ))}
                  </dl>
                </div>
              ) : (
                <p className="text-[13px] text-ink/60">No evidence card was available.</p>
              )}
              <p className="mt-3 font-mono text-[11.5px] text-ink/55">
                {of?.rank != null ? `rank #${of.rank}` : 'unranked'} · priority {of?.priority != null ? of.priority.toFixed(2) : 'not set'} · confidence {pct(of?.confidence ?? null)} ({of?.confidence_band}) · policy {of?.policy_version ?? 'n/a'} · from {of?.source === 'queue' ? 'the fused queue' : 'role summaries'}
              </p>
              {of?.review_required && <p className="mt-1.5 text-[12.5px] text-warn">Review was required: {of.review_reasons.join('; ') || 'low confidence'}.</p>}
            </section>

            <section aria-label="Audit">
              <p className="label mb-3 flex items-center gap-2"><History className="size-3.5" /> Audit timeline · {c.audit?.length ?? 0} entries</p>
              {c.audit && <Timeline audit={c.audit} />}
            </section>
          </>
        )}
      </aside>
    </>
  )
}

/* ---------- page ---------- */

export default function CasesPage({ health }: { health?: Health | null }) {
  const acting = useActing()
  const [rev, setRev] = useState(0)
  const [picked, setPicked] = useState<string | null>(() => new URLSearchParams(window.location.search).get('case'))
  const { data, error } = useApi<CaseList>('/api/cases', `${rev}:${health?.ingest.state_version ?? 0}`, 5000)
  const { data: dmas } = useApi<Dma[]>('/api/dmas')
  const { data: queue } = useApi<{ items: QueueItem[] }>('/api/queue', rev, 20_000)
  const names = useMemo(() => new Map((dmas ?? []).map((d) => [d.dma_id, d.name])), [dmas])
  const bump = () => setRev((n) => n + 1)

  useEffect(() => {
    const sync = () => setPicked(new URLSearchParams(window.location.search).get('case'))
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])
  const close = () => {
    setPicked(null)
    if (window.location.search) window.history.replaceState(null, '', window.location.pathname)
  }

  const without = useMemo(() => {
    const busy = new Set((data?.cases ?? []).filter((c) => ACTIVE.includes(c.status)).map((c) => c.dma_id))
    return (queue?.items ?? []).filter((i) => !busy.has(i.dma_id)).slice(0, 4)
  }, [data, queue])

  return (
    <div className="pt-8 pb-16">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="max-w-2xl">
          <p className="label flex items-center gap-3">
            Cases
          </p>
          <h1 className="mt-4 text-[clamp(1.9rem,3.4vw,2.8rem)] leading-[1.05] font-bold tracking-[-0.035em]">Every recommendation ends in a named human decision.</h1>
          <p className="mt-3 text-[15.5px] leading-relaxed text-ink/65">
            A coordinator opens a case from a queue item, assigns it, a crew lead acts, and it ends resolved, escalated or marked a false positive. Each step is checked by the server and kept in an audit trail with the evidence it rested on.
          </p>
        </div>
        <div className="flex flex-col items-start gap-3 lg:items-end">
          <RoleSwitcher acting={acting} />
          <div className="flex flex-wrap gap-2">
            {[['csv', 'Export audit CSV', FileSpreadsheet], ['json', 'Export audit JSON', FileJson]].map(([f, label, Icon]) => {
              const I = Icon as typeof Download
              return (
                <a key={f as string} href={`/api/cases/export?format=${f}`} download className="flex h-9 items-center gap-2 rounded-lg border border-ink/12 bg-surface px-3 text-[13px] font-semibold text-ink/85 hover:border-ink/25">
                  <I className="size-4" />
                  {label as string}
                </a>
              )
            })}
          </div>
        </div>
      </div>

      {error && !data && <p role="alert" className="card mt-6 rounded-2xl p-5 text-[13.5px] text-crit">Cases could not be loaded: {error}</p>}

      {data && (
        <div className="mt-7 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {(Object.keys(STATUS_LABEL) as CaseStatus[]).map((s) => (
            <div key={s} className="card rounded-2xl p-3.5" style={tone('ink')}>
              <p className="flex items-center gap-1.5 text-[12px] text-ink/60"><span className="size-2 rounded-full" style={{ background: STATUS_COLOR[s] }} />{STATUS_LABEL[s]}</p>
              <p className="mt-1 text-[24px] leading-none font-bold tabular-nums">{data.counts[s]}</p>
            </div>
          ))}
        </div>
      )}

      {data && data.total === 0 && (
        <div className="card mt-6 rounded-2xl p-6">
          <p className="text-[15px] font-semibold">No cases yet</p>
          <p className="mt-1 text-[13.5px] text-ink/65">Cases are only ever opened by a person. Open one from the Command Center evidence drawer, or from the queue items below, while acting as Coordinator.</p>
        </div>
      )}

      {without.length > 0 && (
        <section className="mt-6" aria-label="Top queue items with no active case">
          <p className="label mb-2.5">Top queue items with no active case</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {without.map((i) => (
              <div key={i.dma_id} className="card min-w-0 rounded-2xl p-3.5">
                <p className="text-[13.5px] font-semibold">#{i.rank} {i.dma_id}</p>
                <p className="mb-2 truncate text-[12px] text-ink/55">{i.name} · {i.pattern_label}</p>
                <CaseActions dmaId={i.dma_id} item={i} compact onChanged={bump} />
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="mt-7 grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-5">
        {COLUMNS.map((col) => {
          const rows = (data?.cases ?? []).filter((c) => col.statuses.includes(c.status))
          return (
            <section key={col.key} aria-label={col.title} className="min-w-0 rounded-2xl bg-ink/[0.03] p-2.5">
              <p className="flex items-center justify-between px-1.5 pt-1 pb-2.5 text-[13px] font-semibold">
                {col.title}
                <span className="rounded-full bg-ink/10 px-2 py-0.5 font-mono text-[11.5px]">{rows.length}</span>
              </p>
              <div className="space-y-2.5">
                {rows.map((c) => (
                  <CaseCard key={c.case_id} c={c} name={names.get(c.dma_id)} selected={picked === c.case_id} onPick={() => setPicked(c.case_id)} />
                ))}
                {rows.length === 0 && <p className="px-2 py-4 text-center text-[12.5px] text-ink/40">None</p>}
              </div>
            </section>
          )
        })}
      </div>

      {picked && <Drawer id={picked} acting={acting} rev={rev} onChanged={bump} onClose={close} name={names.get(data?.cases.find((c) => c.case_id === picked)?.dma_id ?? '')} />}
    </div>
  )
}
