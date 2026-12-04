import { ArrowUpRight, ClipboardCheck, FolderOpen, ShieldAlert, UserRound } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, tone } from '../shared'
import { ago, useApi } from './api'
import type { QueueItem } from './queue'
import { Badge, Button, ErrorNote, Segmented, Skeleton, toast } from './ui'

/* ---------- shared case types and helpers (CasesPage imports these) ---------- */

export type Role = 'coordinator' | 'crew_lead' | 'nrw_analyst'
export type CaseStatus = 'open' | 'assigned' | 'acknowledged' | 'in_progress' | 'resolved' | 'escalated' | 'false_positive'
export type Audit = {
  case_id: string
  seq: number
  action: string
  from_status: CaseStatus | null
  to_status: CaseStatus
  actor_role: Role | 'system'
  actor: string
  at: string
  at_platform: string | null
  note: string | null
  detail: string | null
  evidence_hash: string
}
export type OpenedFrom = {
  rank: number | null
  priority: number | null
  confidence: number | null
  confidence_band: string
  pattern: string | null
  pattern_label: string | null
  next_step: { key?: string; label?: string } | null
  review_required: boolean
  review_reasons: string[]
  policy_version: string | null
  evidence_card: { header: string; pattern: string; evidence: string; impact: string; next_step: string; caveat: string } | null
  crew_suggestion: { crew_id: string; crew_name: string } | null
  source: 'queue' | 'role_summaries'
}
export type Case = {
  case_id: string
  dma_id: string
  status: CaseStatus
  owner_role: Role
  owner: string
  sent_to: string | null
  next_step: string | null
  resolution_code: string | null
  false_positive_reason: string | null
  review_acknowledged: boolean
  work_order_id: string | null
  opened_from: OpenedFrom
  notes: { at: string; actor: string; text: string }[]
  created_at: string
  updated_at: string
  created_at_platform: string | null
  updated_at_platform: string | null
  audit_count: number
  available_actions: Record<Role, string[]>
  needs_review_ack: boolean
  db_sync: 'synced' | 'pending' | 'memory_only'
  audit?: Audit[]
}
export type CaseList = { clock: { now: string | null; local: string | null }; total: number; counts: Record<CaseStatus, number>; cases: Case[] }

export const ROLES: Role[] = ['coordinator', 'crew_lead', 'nrw_analyst']
export const ROLE_LABEL: Record<Role, string> = { coordinator: 'Coordinator', crew_lead: 'Crew lead', nrw_analyst: 'NRW analyst' }
/** What each role may do, as the server enforces it. */
export const ROLE_CAN: Record<Role, string> = {
  coordinator: 'opens, assigns, escalates, closes and reopens cases',
  crew_lead: 'acknowledges, starts and resolves assigned cases',
  nrw_analyst: 'marks a case as a false positive',
}
const ROLE_DEFAULT_NAME: Record<Role, string> = { coordinator: 'Coordinator on duty', crew_lead: 'Crew lead on shift', nrw_analyst: 'NRW analyst' }
export const STATUS_LABEL: Record<CaseStatus, string> = { open: 'Open', assigned: 'Assigned', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved', escalated: 'Escalated', false_positive: 'False positive' }
export const STATUS_TONE: Record<CaseStatus, string> = { open: 'flow', assigned: 'voice', acknowledged: 'pressure', in_progress: 'ops', resolved: 'ok', escalated: 'crit', false_positive: 'ink' }
export const STATUS_COLOR = Object.fromEntries(Object.entries(STATUS_TONE).map(([k, t]) => [k, `var(--color-${t})`])) as Record<CaseStatus, string>
export const ACTIVE: CaseStatus[] = ['open', 'assigned', 'acknowledged', 'in_progress', 'escalated']
export const ACTION_LABEL: Record<string, string> = {
  open: 'Open case',
  assign: 'Assign',
  acknowledge: 'Acknowledge',
  start: 'Start work',
  resolve: 'Resolve',
  escalate: 'Escalate',
  close: 'Close as resolved',
  false_positive: 'Mark false positive',
  reopen: 'Reopen',
  note: 'Add note',
  work_order_closed: 'Work order closed',
}

/* ---------- who is acting: a role switcher stored in localStorage (probaho-role) ---------- */

const ROLE_KEY = 'probaho-role'
const EVT = 'probaho-acting'
const readRole = (): Role => {
  try {
    const r = localStorage.getItem(ROLE_KEY)
    return ROLES.includes(r as Role) ? (r as Role) : 'coordinator'
  } catch {
    return 'coordinator'
  }
}
const readActor = (role: Role) => {
  try {
    return localStorage.getItem(`probaho-actor:${role}`) || ROLE_DEFAULT_NAME[role]
  } catch {
    return ROLE_DEFAULT_NAME[role]
  }
}

export function useActing() {
  const [role, setRoleState] = useState<Role>(readRole)
  const [actor, setActorState] = useState(() => readActor(readRole()))
  useEffect(() => {
    const sync = () => {
      setRoleState(readRole())
      setActorState(readActor(readRole()))
    }
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(EVT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  const setRole = (r: Role) => {
    try {
      localStorage.setItem(ROLE_KEY, r)
    } catch { /* private mode: the choice just does not persist */ }
    window.dispatchEvent(new Event(EVT))
  }
  const setActor = (name: string) => {
    try {
      localStorage.setItem(`probaho-actor:${role}`, name)
    } catch { /* ignore */ }
    window.dispatchEvent(new Event(EVT))
  }
  return { role, actor: actor.trim() || ROLE_DEFAULT_NAME[role], rawActor: actor, setRole, setActor }
}

/** POST JSON; the API's readable `detail` becomes the error message. */
export async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) {
    let msg = `${r.status}`
    try {
      const j = await r.json()
      msg = typeof j.detail === 'string' ? j.detail : Array.isArray(j.detail) ? j.detail.map((d: { msg: string }) => d.msg).join('; ') : msg
    } catch { /* keep the status */ }
    throw new Error(msg)
  }
  return r.json()
}

/** Input styling shared by the case forms. */
export const FIELD = 'h-10 w-full rounded-xl border border-ink/12 bg-surface px-3 text-[14px] text-ink transition-colors duration-200 hover:border-ink/25 focus-visible:border-accent'

export const StatusPill = ({ status }: { status: CaseStatus }) => (
  <Badge tone={STATUS_TONE[status]} dot>
    {STATUS_LABEL[status]}
  </Badge>
)

/** Role buttons, the name that goes into the audit trail, and what the chosen role is allowed to do. */
export function RoleSwitcher({ acting }: { acting: ReturnType<typeof useActing> }) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Segmented label="Acting role" value={acting.role} onChange={acting.setRole} options={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))} />
        <label className="flex w-full flex-col items-start gap-1.5 text-[13px] text-ink/65 sm:w-auto sm:flex-row sm:items-center sm:gap-2.5">
          <span className="flex shrink-0 items-center gap-1.5">
            <UserRound className="size-3.5" />
            Name in the audit trail
          </span>
          <input value={acting.rawActor} onChange={(e) => acting.setActor(e.target.value)} maxLength={80} className={`${FIELD} sm:w-52`} />
        </label>
      </div>
      <p className="text-[13.5px] leading-relaxed text-ink/65" aria-live="polite">
        <b className="font-semibold text-ink">{ROLE_LABEL[acting.role]}</b> {ROLE_CAN[acting.role]}. Every role can add a note.
      </p>
    </div>
  )
}

/** Required before a case on a low-confidence item goes ahead: the person confirms they read the evidence. */
export function ReviewAck({ checked, onChange, reasons }: { checked: boolean; onChange: (v: boolean) => void; reasons: string[] }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-2xl p-3.5 text-[13.5px] leading-relaxed" style={{ background: 'color-mix(in srgb, var(--color-warn) 9%, transparent)', border: '1px solid color-mix(in srgb, var(--color-warn) 32%, transparent)' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-4 shrink-0 accent-[var(--color-accent)]" />
      <span>
        <b className="flex items-center gap-1.5 font-semibold">
          <ShieldAlert className="size-4 text-warn" />
          Review required
        </b>
        <span className="mt-1 block text-ink/70">
          {reasons.length ? `${reasons.join('; ')}.` : 'Confidence is below 50%.'} Tick this box to confirm you have read the evidence and decide to go ahead. Until then the case cannot proceed. Nothing is dispatched automatically.
        </span>
      </span>
    </label>
  )
}

/** The first working step the acting role can take (not a note or a reopen), for a "your action" hint. */
export const nextFor = (c: Case, role: Role) => c.available_actions[role].find((a) => a !== 'note' && a !== 'reopen')

/* ---------- the evidence-drawer component: the DMA's case, or a button to open one ---------- */

/** Mount in the Command Center drawer: `<CaseActions dmaId={item.dma_id} item={item} />`. */
export default function CaseActions({ dmaId, item, compact, onChanged }: { dmaId: string; item: QueueItem; compact?: boolean; onChanged?: () => void }) {
  const acting = useActing()
  const [rev, setRev] = useState(0)
  const [ack, setAck] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const { data, error } = useApi<CaseList>(`/api/cases?dma_id=${dmaId}`, rev, 8000)

  const needsAck = item.review_required || item.confidence < 0.5
  const current = data?.cases.find((c) => ACTIVE.includes(c.status)) ?? null
  const isCoordinator = acting.role === 'coordinator'

  const open = async () => {
    setBusy(true)
    setErr(null)
    try {
      const c = await postJson<Case>('/api/cases', { dma_id: dmaId, actor_role: acting.role, actor: acting.actor, note: note.trim() || null, review_acknowledged: ack })
      toast(`Case ${c.case_id} opened for ${dmaId}`)
      setRev((n) => n + 1)
      onChanged?.()
      setNote('')
      setAck(false)
    } catch (e) {
      setErr((e as Error).message)
      toast(`Case not opened: ${(e as Error).message}`, 'crit')
    } finally {
      setBusy(false)
    }
  }

  let body: ReactNode
  if (error) body = <ErrorNote title="Cases could not be loaded" detail={error}>The page asks again every few seconds.</ErrorNote>
  else if (!data) body = <Skeleton className={compact ? 'h-11 w-36' : 'h-24 w-full'} />
  else if (current) {
    const mine = nextFor(current, acting.role)
    body = (
      <div className="space-y-3 text-[13.5px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <Link to={`/app/cases?case=${current.case_id}`} className="font-mono text-[13px] font-semibold text-accent hover:underline">{current.case_id}</Link>
          <StatusPill status={current.status} />
          <span className="text-[12.5px] text-ink/60">opened {ago(current.created_at)}</span>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          <dt className="text-ink/60">Owner</dt>
          <dd className="font-medium">{current.owner} <span className="font-normal text-ink/60">({ROLE_LABEL[current.owner_role]})</span></dd>
          <dt className="text-ink/60">Sent to</dt>
          <dd className="font-medium">{current.sent_to ?? 'Not sent yet, a coordinator assigns it'}</dd>
          <dt className="text-ink/60">Next step</dt>
          <dd>{current.next_step ?? 'not set'}</dd>
        </dl>
        {mine && (
          <p className="text-[13px] text-ink/70">
            As {ROLE_LABEL[acting.role].toLowerCase()} you can <b className="font-semibold text-ink">{ACTION_LABEL[mine].toLowerCase()}</b>.
          </p>
        )}
        <Link to={`/app/cases?case=${current.case_id}`} className="inline-flex h-10 items-center gap-1.5 text-[13px] font-semibold text-accent hover:underline">
          <ArrowUpRight className="size-4" /> Open in Cases to act and read the audit trail
        </Link>
      </div>
    )
  } else
    body = (
      <div className="space-y-3">
        {!compact && <p className="text-[13.5px] leading-relaxed text-ink/65">No case for this DMA. A coordinator opens one after reading the evidence. The platform never opens one by itself.</p>}
        {isCoordinator && needsAck && <ReviewAck checked={ack} onChange={setAck} reasons={item.review_reasons} />}
        {isCoordinator && !compact && (
          <label className="block text-[13px] text-ink/65">
            Note for the audit trail (optional)
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} className={`${FIELD} mt-1`} />
          </label>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button variant="primary" icon={FolderOpen} busy={busy} onClick={open} disabled={!isCoordinator || (needsAck && !ack)}>
            Open case
          </Button>
          {!isCoordinator && (
            <>
              <span className="text-[13px] text-ink/65">Only a coordinator opens cases.</span>
              <button type="button" onClick={() => acting.setRole('coordinator')} className="inline-flex h-10 items-center text-[13px] font-semibold text-accent hover:underline">Switch to Coordinator</button>
            </>
          )}
          {isCoordinator && needsAck && !ack && <span className="text-[13px] text-ink/65">Tick the review box to open this case.</span>}
        </div>
        {err && <ErrorNote title="Case not opened" detail={err} />}
      </div>
    )

  if (compact) return <div>{body}</div>
  return (
    <div className="card rounded-2xl p-4" style={tone('accent')}>
      <p className="label mb-3 flex items-center gap-2.5">
        <span className="chip-icon size-7 rounded-lg">
          <ClipboardCheck className="size-3.5" />
        </span>
        Case
      </p>
      {body}
    </div>
  )
}
