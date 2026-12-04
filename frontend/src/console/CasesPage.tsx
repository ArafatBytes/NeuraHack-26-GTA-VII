import { Check, ClipboardList, Clock3, FileJson, FileSpreadsheet, FolderOpen, History, ListTodo, ShieldAlert, UserCog, UserRound, X } from 'lucide-react'
import { AnimatePresence, LayoutGroup, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { EASE, tone, useQueryParam, type Health } from '../shared'
import { ago, useApi, type Dma } from './api'
import CaseActions, {
  ACTION_LABEL, ACTIVE, FIELD, nextFor, postJson, ReviewAck, RoleSwitcher, ROLES, ROLE_LABEL, STATUS_COLOR, STATUS_LABEL, STATUS_TONE, StatusPill, useActing,
  type Case, type CaseList, type CaseStatus, type Role,
} from './CaseActions'
import type { QueueItem } from './queue'
import { AnimatedNumber, Badge, Button, EmptyState, ErrorNote, PageHeader, Panel, Skeleton, toast } from './ui'

const COLUMNS: { key: string; title: string; statuses: CaseStatus[]; bar: string }[] = [
  { key: 'open', title: 'Open', statuses: ['open'], bar: STATUS_COLOR.open },
  { key: 'assigned', title: 'Assigned', statuses: ['assigned'], bar: STATUS_COLOR.assigned },
  { key: 'acknowledged', title: 'Acknowledged', statuses: ['acknowledged'], bar: STATUS_COLOR.acknowledged },
  { key: 'in_progress', title: 'In progress', statuses: ['in_progress'], bar: STATUS_COLOR.in_progress },
  { key: 'closed', title: 'Closed out', statuses: ['resolved', 'escalated', 'false_positive'], bar: `linear-gradient(90deg, ${STATUS_COLOR.resolved} 34%, ${STATUS_COLOR.escalated} 34% 67%, ${STATUS_COLOR.false_positive} 67%)` },
]
const RESOLUTIONS = [
  ['leak_repaired', 'Leak repaired'],
  ['no_leak_found_after_survey', 'No leak found after survey'],
  ['meter_or_billing_corrected', 'Meter or billing data corrected'],
  ['pressure_issue_resolved', 'Pressure issue resolved'],
  ['referred_to_zone_engineer', 'Referred to zone engineer'],
] as const
const ANALYST = 'NRW analyst' // a person, not a crew: assigning to them makes the analyst the owner
const ACTION_ORDER = ['assign', 'acknowledge', 'start', 'resolve', 'escalate', 'close', 'false_positive', 'reopen', 'note']
const pct = (x: number | null) => (x == null ? 'not set' : `${Math.round(x * 100)}%`)
const bstFmt = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Dhaka', hour12: false })
const bst = (iso: string | null) => (iso ? `${bstFmt.format(new Date(iso))} BST` : 'not available')
const LABEL_IN_FORM = 'block text-[13px] text-ink/65'
const GRID = 'grid grid-cols-1 items-start gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5'

/* ---------- board ---------- */

function CaseCard({ c, name, role, onPick, selected }: { c: Case; name?: string; role: Role; onPick: () => void; selected: boolean }) {
  const of = c.opened_from
  const mine = nextFor(c, role)
  return (
    <motion.div layout layoutId={c.case_id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: EASE }}>
      <button
        type="button"
        onClick={onPick}
        aria-haspopup="dialog"
        aria-label={`${c.case_id}, ${c.dma_id}, ${STATUS_LABEL[c.status]}`}
        className={`card card-lift block w-full rounded-2xl p-3.5 text-left ${selected ? 'card-on' : ''}`}
        style={{ ...tone(STATUS_TONE[c.status]), borderLeft: '4px solid var(--tone)' }}
      >
        <span className="block min-w-0">
          <span className="block font-mono text-[12px] text-ink/60">{c.case_id}</span>
          <span className="block text-[15px] leading-snug font-semibold">{c.dma_id}</span>
          {name && <span className="block truncate text-[13px] text-ink/60">{name}</span>}
        </span>
        <span className="mt-2.5 block text-[13px] leading-snug">
          <span className="flex items-center gap-1.5">
            <UserRound className="size-3.5 shrink-0 text-ink/55" />
            <span className="truncate font-medium">{c.owner}</span>
          </span>
          <span className="mt-1 block truncate text-ink/65">{c.sent_to ? `Sent to ${c.sent_to}` : 'Not sent yet'}</span>
          {c.next_step && <span className="mt-1 line-clamp-2 block text-ink/65">{c.next_step}</span>}
        </span>
        <span className="mt-2.5 flex flex-wrap items-center gap-1.5 font-mono text-[12px] text-ink/65">
          <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5">{of.rank != null ? `#${of.rank}` : 'unranked'}</span>
          <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5">{of.priority != null ? of.priority.toFixed(2) : 'no priority'}</span>
          <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5">{pct(of.confidence)}</span>
        </span>
        <span className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {(c.status === 'resolved' || c.status === 'escalated' || c.status === 'false_positive') && <StatusPill status={c.status} />}
          {c.needs_review_ack && (
            <Badge tone="warn" icon={ShieldAlert}>
              {c.review_acknowledged ? 'Review done' : 'Review required'}
            </Badge>
          )}
          {mine && <Badge tone="accent">You: {ACTION_LABEL[mine].toLowerCase()}</Badge>}
          <span className="ml-auto flex items-center gap-1 text-[12px] text-ink/60">
            <Clock3 className="size-3" />
            {ago(c.created_at)}
          </span>
        </span>
      </button>
    </motion.div>
  )
}

function Board({ data, names, role, picked, onPick }: { data: CaseList; names: Map<string, string>; role: Role; picked: string | null; onPick: (id: string) => void }) {
  return (
    <LayoutGroup>
      <div className={GRID}>
        {COLUMNS.map((col) => {
          const rows = data.cases.filter((c) => col.statuses.includes(c.status))
          return (
            <section key={col.key} aria-label={`${col.title}, ${rows.length} cases`} className="min-w-0 rounded-2xl bg-ink/[0.03] p-2.5">
              <span className="mb-3 block h-1 rounded-full" style={{ background: col.bar }} />
              <div className="mb-2.5 flex items-center justify-between gap-2 px-1.5">
                <h3 className="text-[14px] font-semibold">{col.title}</h3>
                <span className="grid h-6 min-w-6 place-items-center rounded-full bg-ink/10 px-2 font-mono text-[12px] font-medium">
                  <AnimatedNumber value={rows.length} />
                </span>
              </div>
              <div className="space-y-2.5">
                {rows.map((c) => (
                  <CaseCard key={c.case_id} c={c} name={names.get(c.dma_id)} role={role} selected={picked === c.case_id} onPick={() => onPick(c.case_id)} />
                ))}
                {rows.length === 0 && <p className="hidden rounded-xl border border-dashed border-ink/12 px-3 py-5 text-center text-[13px] text-ink/55 md:block">No cases</p>}
              </div>
            </section>
          )
        })}
      </div>
    </LayoutGroup>
  )
}

/* ---------- queue items that have no active case ---------- */

function QueueList({ items, onChanged }: { items: QueueItem[]; onChanged: () => void }) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, 4)
  return (
    <>
      <ul className="space-y-3">
        {shown.map((i) => (
          <li key={i.dma_id} className="rounded-2xl border border-ink/10 bg-ink/[0.02] p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="font-mono text-[12.5px] text-ink/60">#{i.rank}</span>
                  <span className="text-[15.5px] font-semibold">{i.dma_id}</span>
                  {i.review_required && <Badge tone="warn" icon={ShieldAlert}>Review required</Badge>}
                </p>
                <p className="mt-0.5 text-[13.5px] text-ink/65">{i.name}: {i.pattern_label}</p>
                <p className="mt-1 font-mono text-[12px] text-ink/60">priority {i.priority.toFixed(2)} · confidence {pct(i.confidence)} ({i.confidence_band})</p>
              </div>
              <div className="w-full md:w-auto md:max-w-md">
                <CaseActions dmaId={i.dma_id} item={i} compact onChanged={onChanged} />
              </div>
            </div>
          </li>
        ))}
      </ul>
      {items.length > 4 && (
        <Button className="mt-3" size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? 'Show top 4' : `Show all ${items.length}`}
        </Button>
      )}
    </>
  )
}

/* ---------- drawer ---------- */

const STEPS: CaseStatus[] = ['open', 'assigned', 'acknowledged', 'in_progress']

function Stepper({ c }: { c: Case }) {
  // a reopened case starts its life again, so the steps count from the last reopen
  const reached = new Set<CaseStatus>()
  for (const a of c.audit ?? []) {
    if (a.action === 'reopen') reached.clear()
    reached.add(a.to_status)
  }
  const ended = c.status === 'resolved' || c.status === 'escalated' || c.status === 'false_positive'
  const steps = [...STEPS, ended ? c.status : 'resolved'] as CaseStatus[]
  const state = (s: CaseStatus) => (s === c.status ? (ended ? 'done' : 'now') : reached.has(s) ? 'done' : 'todo')
  return (
    <ol className="grid grid-cols-5" aria-label="Case progress">
      {steps.map((s, i) => {
        const st = state(s)
        const next = steps[i + 1]
        return (
          <li key={i} className="relative flex flex-col items-center px-0 text-center" style={tone(STATUS_TONE[s])} aria-current={st === 'now' ? 'step' : undefined}>
            {next && (
              <>
                <span className="absolute top-3.5 left-1/2 h-0.5 w-full bg-ink/12" />
                <motion.span className="absolute top-3.5 left-1/2 h-0.5 w-full bg-[var(--tone)]" style={{ originX: 0 }} initial={{ scaleX: 0 }} animate={{ scaleX: st === 'done' && state(next) !== 'todo' ? 1 : 0 }} transition={{ duration: 0.4, ease: EASE }} />
              </>
            )}
            <span
              className={`relative z-10 grid size-7 place-items-center rounded-full border-2 transition-colors duration-300 ${st === 'todo' ? 'border-ink/20 bg-surface' : 'border-[var(--tone)]'}`}
              style={st === 'done' ? { background: 'var(--tone)', color: 'var(--color-surface)' } : st === 'now' ? { background: 'color-mix(in srgb, var(--tone) 18%, var(--color-surface))' } : undefined}
            >
              {st === 'done' && <Check className="size-4" strokeWidth={3} />}
              {st === 'now' && <span className="size-2.5 rounded-full bg-[var(--tone)]" />}
            </span>
            <span className={`mt-1.5 text-[11.5px] leading-tight sm:text-[12px] ${st === 'now' ? '' : 'max-sm:sr-only'} ${st === 'now' ? 'font-semibold text-ink' : st === 'done' ? 'text-ink/75' : 'text-ink/55'}`}>{STATUS_LABEL[s]}</span>
          </li>
        )
      })}
    </ol>
  )
}

function Timeline({ audit }: { audit: NonNullable<Case['audit']> }) {
  return (
    <ol className="relative ml-2 space-y-5 border-l border-ink/12 pl-6" aria-label="Audit timeline">
      {[...audit].reverse().map((a) => {
        const sys = a.actor_role === 'system'
        return (
          <motion.li key={a.seq} className="relative" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3, ease: EASE }}>
            <span className="absolute top-1.5 -left-[31px] size-3 rounded-full border-2 border-surface" style={{ background: STATUS_COLOR[a.to_status] }} />
            <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <span className="text-[14.5px] font-semibold">{ACTION_LABEL[a.action] ?? a.action}</span>
              <span className="font-mono text-[12px] text-ink/60">#{a.seq}</span>
              <StatusPill status={a.to_status} />
            </p>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13.5px] text-ink/75">
              <UserRound className="size-3.5 shrink-0" />
              <span className="font-medium text-ink">{a.actor}</span>
              <span className="text-ink/60">{sys ? '(automatic, recorded)' : `(${ROLE_LABEL[a.actor_role as Role]})`}</span>
            </p>
            {a.detail && <p className="mt-1 text-[13.5px] text-ink/70">{a.detail}</p>}
            {a.note && <p className="mt-1.5 rounded-xl bg-ink/[0.05] px-3 py-2 text-[13.5px]">“{a.note}”</p>}
            <p className="mt-1.5 font-mono text-[12px] leading-relaxed text-ink/60">
              {bst(a.at)}, platform clock {bst(a.at_platform)}
              <br />
              evidence {a.evidence_hash}
            </p>
          </motion.li>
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
  const actions = ACTION_ORDER.filter((a) => ROLES.some((r) => c.available_actions[r].includes(a)))
  const whoCan = (a: string) => ROLES.filter((r) => c.available_actions[r].includes(a)).map((r) => ROLE_LABEL[r].toLowerCase()).join(' or ')
  const others = ROLES.filter((r) => r !== acting.role && c.available_actions[r].some((a) => a !== 'note'))
  const noStep = !offered.some((a) => a !== 'note')

  const blocked =
    needAck && !ack ? 'Tick the review box first.'
    : (chosen === 'note' || chosen === 'escalate') && !note.trim() ? 'A note is required.'
    : chosen === 'false_positive' && !reason.trim() ? 'A reason is required.'
    : chosen === 'assign' && !ownerVal ? 'Choose who to send it to.'
    : null

  const submit = async () => {
    if (!chosen) return
    setBusy(true)
    setErr(null)
    try {
      const res = await postJson<Case>(`/api/cases/${c.case_id}/actions`, {
        action: chosen, actor_role: acting.role, actor: acting.actor, note: note.trim() || null,
        owner: chosen === 'assign' ? ownerVal : null, owner_role: chosen === 'assign' && ownerVal === ANALYST ? 'nrw_analyst' : null, next_step: chosen === 'assign' ? nextStep.trim() || null : null,
        work_order_id: chosen === 'assign' ? wo.trim() || null : null, review_acknowledged: ack,
        resolution_code: chosen === 'resolve' || chosen === 'close' ? code : null, false_positive_reason: chosen === 'false_positive' ? reason.trim() : null,
      })
      toast(chosen === 'note' ? `Note added to ${c.case_id}` : `${c.case_id} is now ${STATUS_LABEL[res.status].toLowerCase()}`)
      setAction(null)
      setNote('')
      setReason('')
      setNextStep('')
      setWo('')
      setOwner('')
      setAck(false)
      onDone()
    } catch (e) {
      setErr((e as Error).message)
      toast(`Not recorded: ${(e as Error).message}`, 'crit')
      onDone()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Actions" className="space-y-4 rounded-2xl border border-ink/10 bg-ink/[0.025] p-4 md:p-5">
      <RoleSwitcher acting={acting} />
      <div>
        <h3 className="label mb-2.5">Step for this case</h3>
        <div className="flex flex-wrap gap-2">
          {actions.map((a) => {
            const ok = offered.includes(a)
            return (
              <Button key={a} size="sm" variant={chosen === a ? 'primary' : 'secondary'} aria-pressed={chosen === a} disabled={!ok} onClick={() => (setAction(a), setErr(null))}>
                {ACTION_LABEL[a]}
                {!ok && <span className="font-mono text-[12px] font-medium text-ink/60">{whoCan(a)}</span>}
              </Button>
            )
          })}
        </div>
        {noStep && others.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px] text-ink/70">
            <span>
              While this case is {STATUS_LABEL[c.status].toLowerCase()}, {others.map((r) => `a ${ROLE_LABEL[r].toLowerCase()} can ${c.available_actions[r].filter((a) => a !== 'note').map((a) => ACTION_LABEL[a].toLowerCase()).join(' or ')}`).join(', and ')}.
            </span>
            {others.map((r) => (
              <Button key={r} size="sm" variant="ghost" icon={UserCog} onClick={() => acting.setRole(r)}>
                Act as {ROLE_LABEL[r].toLowerCase()}
              </Button>
            ))}
          </div>
        )}
      </div>
      {chosen && (
        <motion.div className="space-y-3" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: EASE }}>
          {chosen === 'assign' && (
            <>
              <label className={LABEL_IN_FORM}>
                Send to
                <select value={ownerVal} onChange={(e) => setOwner(e.target.value)} className={`${FIELD} mt-1`}>
                  {crews?.map((cr) => (
                    <option key={cr.crew_id} value={cr.crew_id}>
                      {cr.crew_id}, {cr.crew_name} ({cr.status.replace('_', ' ')}){cr.crew_id === suggested ? ', suggested' : ''}
                    </option>
                  ))}
                  <option value={ANALYST}>{ANALYST}, meter and billing data review</option>
                </select>
              </label>
              <label className={LABEL_IN_FORM}>
                Next step (the queue’s recommendation if left empty)
                <input value={nextStep} onChange={(e) => setNextStep(e.target.value)} placeholder={c.next_step ?? ''} maxLength={300} className={`${FIELD} mt-1`} />
              </label>
              <label className={LABEL_IN_FORM}>
                Linked work order (optional)
                <input value={wo} onChange={(e) => setWo(e.target.value)} maxLength={40} className={`${FIELD} mt-1 font-mono`} />
              </label>
              {needAck && <ReviewAck checked={ack} onChange={setAck} reasons={c.opened_from.review_reasons} />}
            </>
          )}
          {(chosen === 'resolve' || chosen === 'close') && (
            <label className={LABEL_IN_FORM}>
              Resolution
              <select value={code} onChange={(e) => setCode(e.target.value)} className={`${FIELD} mt-1`}>
                {RESOLUTIONS.map(([k, l]) => (
                  <option key={k} value={k}>{l}</option>
                ))}
              </select>
            </label>
          )}
          {chosen === 'false_positive' && (
            <label className={LABEL_IN_FORM}>
              Reason (required)
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className={`${FIELD} mt-1`} />
            </label>
          )}
          <label className={LABEL_IN_FORM}>
            Note{chosen === 'note' || chosen === 'escalate' ? ' (required)' : ' (optional)'}
            <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} className="mt-1 w-full rounded-xl border border-ink/12 bg-surface px-3 py-2 text-[14px] text-ink transition-colors duration-200 hover:border-ink/25 focus-visible:border-accent" />
          </label>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="primary" icon={Check} busy={busy} disabled={!!blocked} onClick={submit}>
              {ACTION_LABEL[chosen]}
            </Button>
            {blocked && <span className="text-[13px] text-ink/65">{blocked}</span>}
          </div>
          <p className="text-[12.5px] text-ink/60">Recorded in the audit trail as {acting.actor} ({ROLE_LABEL[acting.role]}). The platform dispatches nothing.</p>
        </motion.div>
      )}
      {err && (
        <ErrorNote title="The server refused this step" detail={err}>
          The case view has been refreshed. Check the role and the case status, then try again.
        </ErrorNote>
      )}
    </section>
  )
}

function Drawer({ id, acting, rev, onChanged, onClose, names }: { id: string; acting: ReturnType<typeof useActing>; rev: number; onChanged: () => void; onClose: () => void; names: Map<string, string> }) {
  const { data: c, error } = useApi<Case>(`/api/cases/${id}`, rev, 6000)
  const closeBtn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    closeBtn.current?.focus()
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const card = c?.opened_from.evidence_card
  const of = c?.opened_from
  const name = c ? names.get(c.dma_id) : undefined

  return (
    <>
      <motion.div className="fixed inset-0 z-[55] bg-ink/35" onClick={onClose} aria-hidden initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }} />
      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-label={`Case ${id}`}
        className="card fixed inset-y-0 right-0 z-[56] w-full max-w-[580px] space-y-6 overflow-y-auto overscroll-contain rounded-none p-5 pb-10 md:rounded-l-3xl md:p-7"
        initial={{ x: 48, opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: 48, opacity: 0 }}
        transition={{ duration: 0.3, ease: EASE }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[12.5px] text-ink/60">{id}</p>
            <h2 className="text-[24px] leading-tight font-bold tracking-[-0.03em]">{c?.dma_id ?? 'Loading case'}</h2>
            {name && <p className="text-[14px] text-ink/65">{name}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            {c && <StatusPill status={c.status} />}
            <button ref={closeBtn} type="button" onClick={onClose} aria-label="Close case" className="grid size-10 place-items-center rounded-xl border border-ink/12 transition duration-200 hover:border-ink/25 hover:bg-ink/5 active:scale-95">
              <X className="size-4" />
            </button>
          </div>
        </div>
        {error && !c && <ErrorNote title={`${id} could not be loaded`} detail={error}>Close this panel and pick the case again from the board.</ErrorNote>}
        {!c ? (
          !error && (
            <div className="space-y-4" aria-busy="true">
              <Skeleton className="h-16" />
              <Skeleton className="h-48" />
              <Skeleton className="h-40" />
            </div>
          )
        ) : (
          <>
            <section aria-label="Progress">
              <Stepper c={c} />
            </section>

            <ActionForm c={c} acting={acting} onDone={onChanged} />

            <section aria-label="Ownership" className="rounded-2xl border border-ink/10 p-4 md:p-5">
              <h3 className="label mb-3">Where it stands</h3>
              <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-[14px]">
                <dt className="text-ink/60">Owner</dt><dd className="font-medium">{c.owner} <span className="font-normal text-ink/60">({ROLE_LABEL[c.owner_role]})</span></dd>
                <dt className="text-ink/60">Sent to</dt><dd className="font-medium">{c.sent_to ?? 'Not sent yet, a coordinator assigns it'}</dd>
                <dt className="text-ink/60">Next step</dt><dd>{c.next_step ?? 'not set'}</dd>
                {c.work_order_id && (<><dt className="text-ink/60">Work order</dt><dd className="font-mono">{c.work_order_id}</dd></>)}
                {c.resolution_code && (<><dt className="text-ink/60">Resolution</dt><dd>{c.resolution_code.replace(/_/g, ' ')}</dd></>)}
                {c.false_positive_reason && (<><dt className="text-ink/60">False positive</dt><dd>{c.false_positive_reason}</dd></>)}
                <dt className="text-ink/60">Opened</dt><dd className="text-[13px]">{bst(c.created_at)}, platform clock {bst(c.created_at_platform)}</dd>
                <dt className="text-ink/60">Storage</dt><dd className="text-[13px]">{c.db_sync === 'synced' ? 'Stored in Supabase' : c.db_sync === 'pending' ? 'Waiting to sync to Supabase' : 'Memory only, Supabase is not connected'}</dd>
              </dl>
            </section>

            <section aria-label="Audit trail">
              <h3 className="label mb-4 flex items-center gap-2"><History className="size-3.5" /> Audit trail, {c.audit?.length ?? 0} {c.audit?.length === 1 ? 'entry' : 'entries'}</h3>
              {c.audit && <Timeline audit={c.audit} />}
            </section>

            <details className="group rounded-2xl border border-ink/10 p-4 md:p-5">
              <summary className="label flex cursor-pointer list-none items-center justify-between gap-3 [&::-webkit-details-marker]:hidden">
                Evidence at opening
                <span className="text-ink/55 transition-transform duration-200 group-open:rotate-45">+</span>
              </summary>
              {card ? (
                <div className="mt-3 text-[14px]">
                  <p className="mb-2 font-semibold">{card.header}</p>
                  <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2">
                    {(['pattern', 'evidence', 'impact', 'next_step', 'caveat'] as const).map((k) => (
                      <div key={k} className="contents"><dt className="text-ink/60">{k.replace('_', ' ')}</dt><dd>{card[k]}</dd></div>
                    ))}
                  </dl>
                </div>
              ) : (
                <p className="mt-3 text-[14px] text-ink/65">No evidence card was available when the case was opened.</p>
              )}
              <p className="mt-3 font-mono text-[12px] leading-relaxed text-ink/60">
                {of?.rank != null ? `rank #${of.rank}` : 'unranked'} · priority {of?.priority != null ? of.priority.toFixed(2) : 'not set'} · confidence {pct(of?.confidence ?? null)} ({of?.confidence_band}) · policy {of?.policy_version ?? 'not available'} · from {of?.source === 'queue' ? 'the fused queue' : 'role summaries'}
              </p>
              {of?.review_required && <p className="mt-2 text-[13.5px] text-warn">Review was required: {of.review_reasons.join('; ') || 'low confidence'}.</p>}
            </details>
          </>
        )}
      </motion.aside>
    </>
  )
}

/* ---------- page ---------- */

const exportLink = 'inline-flex h-11 items-center gap-2 rounded-xl border border-ink/12 bg-surface px-4 text-[14px] font-semibold whitespace-nowrap text-ink/85 transition duration-200 hover:border-accent/45 hover:text-ink active:scale-[0.97]'

export default function CasesPage({ health }: { health?: Health | null }) {
  const acting = useActing()
  const [rev, setRev] = useState(0)
  const [picked, setPicked] = useQueryParam('case')
  const { data, error } = useApi<CaseList>('/api/cases', `${rev}:${health?.ingest.state_version ?? 0}`, 5000)
  const { data: dmas } = useApi<Dma[]>('/api/dmas')
  const { data: queue } = useApi<{ items: QueueItem[] }>('/api/queue', rev, 20_000)
  const names = useMemo(() => new Map((dmas ?? []).map((d) => [d.dma_id, d.name])), [dmas])
  const bump = () => setRev((n) => n + 1)

  const without = useMemo(() => {
    const busy = new Set((data?.cases ?? []).filter((c) => ACTIVE.includes(c.status)).map((c) => c.dma_id))
    return (queue?.items ?? []).filter((i) => !busy.has(i.dma_id))
  }, [data, queue])
  const waiting = data ? data.cases.filter((c) => nextFor(c, acting.role)).length : 0
  const active = data ? data.cases.filter((c) => ACTIVE.includes(c.status)).length : 0
  const showQueue = !queue || without.length > 0
  const queueList = queue ? <QueueList items={without} onChanged={bump} /> : <Skeleton className="h-28" />

  return (
    <div className="pb-16">
      <PageHeader
        label="Operations"
        title="Cases"
        actions={['csv', 'json'].map((f) => (
          <a key={f} href={`/api/cases/export?format=${f}`} download className={exportLink} onClick={() => toast(`Audit ${f.toUpperCase()} download started`)}>
            {f === 'csv' ? <FileSpreadsheet className="size-4" /> : <FileJson className="size-4" />}
            Export audit {f.toUpperCase()}
          </a>
        ))}
        meta={
          data && data.total > 0 && (
            <>
              <Badge tone="accent" icon={ClipboardList}>{data.total} {data.total === 1 ? 'case' : 'cases'}, {active} active</Badge>
              {waiting > 0 && <Badge tone="ops" icon={UserRound}>{waiting} waiting on a {ROLE_LABEL[acting.role].toLowerCase()}</Badge>}
            </>
          )
        }
      >
        Open a case from a queue item, assign it to a crew and follow it to resolution. The server checks which role may take each step and records every step in an audit trail.
      </PageHeader>

      <div className="space-y-6">
        <Panel icon={UserCog} title="Acting as" sub="The role you pick decides which steps the server accepts. Your name goes into the audit trail with every step.">
          <RoleSwitcher acting={acting} />
        </Panel>

        {error && !data && <ErrorNote title="Cases could not be loaded" detail={error}>The page asks again every few seconds.</ErrorNote>}

        {!data && !error && (
          <Panel icon={ClipboardList} title="Case board" sub="Loading cases.">
            <div className={GRID} aria-busy="true">
              {COLUMNS.map((c) => (
                <Skeleton key={c.key} className="h-44" />
              ))}
            </div>
          </Panel>
        )}

        {data && data.total === 0 && (
          <Panel icon={ClipboardList} title="Case board" sub="Cases appear here once a coordinator opens one.">
            <EmptyState icon={FolderOpen} title="No cases yet">
              A coordinator opens a case from a ranked queue item, after reading its evidence. Choose an item below and select Open case. The case then moves across this board as it is assigned, acknowledged, worked and closed.
            </EmptyState>
            {showQueue && (
              <div className="mt-6">
                <h3 className="label mb-3 flex items-center gap-2"><ListTodo className="size-3.5" /> Top queue items without a case</h3>
                {queueList}
              </div>
            )}
          </Panel>
        )}

        {data && data.total > 0 && (
          <Panel icon={ClipboardList} title="Case board" sub="Each column is a stage. Select a card to see its steps, audit trail and evidence.">
            <Board data={data} names={names} role={acting.role} picked={picked} onPick={setPicked} />
          </Panel>
        )}

        {data && data.total > 0 && showQueue && (
          <Panel icon={ListTodo} tone="ops" title="Queue items without a case" sub="Ranked by priority. A DMA can have one active case at a time.">
            {queueList}
          </Panel>
        )}
      </div>

      <AnimatePresence>{picked && <Drawer key={picked} id={picked} acting={acting} rev={rev} onChanged={bump} onClose={() => setPicked(null)} names={names} />}</AnimatePresence>
    </div>
  )
}
