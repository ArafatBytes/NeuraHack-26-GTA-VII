import { ClipboardCheck, FolderOpen, Loader2, ShieldAlert } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '../shared'
import { ago, useApi } from './api'
import type { QueueItem } from './queue'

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
const ROLE_DEFAULT_NAME: Record<Role, string> = { coordinator: 'Coordinator on duty', crew_lead: 'Crew lead on shift', nrw_analyst: 'NRW analyst' }
export const STATUS_LABEL: Record<CaseStatus, string> = { open: 'Open', assigned: 'Assigned', acknowledged: 'Acknowledged', in_progress: 'In progress', resolved: 'Resolved', escalated: 'Escalated', false_positive: 'False positive' }
export const STATUS_COLOR: Record<CaseStatus, string> = {
  open: 'var(--color-flow)',
  assigned: 'var(--color-voice)',
  acknowledged: 'var(--color-pressure)',
  in_progress: 'var(--color-ops)',
  resolved: 'var(--color-ok)',
  escalated: 'var(--color-crit)',
  false_positive: 'var(--color-ink)',
}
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

export function StatusPill({ status }: { status: CaseStatus }) {
  const c = STATUS_COLOR[status]
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap" style={{ color: 'var(--color-ink)', background: `color-mix(in srgb, ${c} 15%, transparent)`, border: `1px solid color-mix(in srgb, ${c} 40%, transparent)` }}>
      <span className="size-1.5 rounded-full" style={{ background: c }} />
      {STATUS_LABEL[status]}
    </span>
  )
}

export function RoleSwitcher({ acting }: { acting: ReturnType<typeof useActing> }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex rounded-xl border border-ink/10 bg-ink/[0.03] p-0.5" role="group" aria-label="Acting role">
        {ROLES.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={acting.role === r}
            onClick={() => acting.setRole(r)}
            className={`h-9 rounded-lg px-3 text-[13px] font-semibold transition-colors duration-200 ${acting.role === r ? 'bg-surface text-accent shadow-sm' : 'text-ink/60 hover:text-ink'}`}
          >
            {ROLE_LABEL[r]}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[12.5px] text-ink/60">
        Acting as
        <input
          value={acting.rawActor}
          onChange={(e) => acting.setActor(e.target.value)}
          maxLength={80}
          aria-label="Your name for the audit trail"
          className="h-9 w-48 rounded-lg border border-ink/12 bg-surface px-2.5 text-[13px] text-ink"
        />
      </label>
    </div>
  )
}

export function ReviewAck({ checked, onChange, reasons }: { checked: boolean; onChange: (v: boolean) => void; reasons: string[] }) {
  return (
    <label className="flex items-start gap-2.5 rounded-xl p-3 text-[13px]" style={{ background: 'color-mix(in srgb, var(--color-warn) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--color-warn) 35%, transparent)' }}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4 accent-[var(--color-accent)]" />
      <span>
        <b className="flex items-center gap-1.5">
          <ShieldAlert className="size-3.5 text-warn" />
          Human review required
        </b>
        <span className="mt-0.5 block text-ink/70">
          {reasons.length ? `${reasons.join('; ')}. ` : 'Low confidence. '}I have reviewed the evidence and I decide to proceed. Nothing is dispatched automatically.
        </span>
      </span>
    </label>
  )
}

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

  const open = async () => {
    setBusy(true)
    setErr(null)
    try {
      await postJson('/api/cases', { dma_id: dmaId, actor_role: acting.role, actor: acting.actor, note: note.trim() || null, review_acknowledged: ack })
      setRev((n) => n + 1)
      onChanged?.()
      setNote('')
      setAck(false)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  let body: ReactNode
  if (error) body = <p className="text-[13px] text-ink/60">Cases could not be loaded ({error}).</p>
  else if (!data) body = <p className="flex items-center gap-2 text-[13px] text-ink/55"><Loader2 className="size-3.5 animate-spin" /> Loading case</p>
  else if (current)
    body = (
      <div className="space-y-2 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <Link to={`/app/cases?case=${current.case_id}`} className="font-mono text-[13px] font-semibold text-accent hover:underline">{current.case_id}</Link>
          <StatusPill status={current.status} />
          <span className="text-ink/50">opened {ago(current.created_at)}</span>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
          <dt className="text-ink/50">Owner</dt>
          <dd className="font-medium">{current.owner} <span className="text-ink/50">({current.owner_role.replace('_', ' ')})</span></dd>
          <dt className="text-ink/50">Sent to</dt>
          <dd className="font-medium">{current.sent_to ?? 'Not sent yet: a coordinator assigns it'}</dd>
          <dt className="text-ink/50">Next step</dt>
          <dd>{current.next_step ?? '—'}</dd>
        </dl>
        <Link to={`/app/cases?case=${current.case_id}`} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-accent hover:underline">
          <ClipboardCheck className="size-3.5" /> Open in Cases to act and see the audit trail
        </Link>
      </div>
    )
  else if (acting.role !== 'coordinator')
    body = (
      <p className="text-[13px] text-ink/65">
        {compact ? 'Only a coordinator opens cases.' : 'No case yet. Only a coordinator opens cases.'}{' '}
        <button type="button" onClick={() => acting.setRole('coordinator')} className="font-semibold text-accent hover:underline">Switch to Coordinator</button>
      </p>
    )
  else
    body = (
      <div className="space-y-2.5">
        {!compact && <p className="text-[13px] text-ink/65">No case for this DMA. A coordinator opens one after reading the evidence; the platform never does it on its own.</p>}
        {needsAck && <ReviewAck checked={ack} onChange={setAck} reasons={item.review_reasons} />}
        {!compact && <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Optional note for the audit trail" aria-label="Note" className="h-9 w-full rounded-lg border border-ink/12 bg-surface px-2.5 text-[13px]" />}
        <button type="button" onClick={open} disabled={busy || (needsAck && !ack)} className="bg-brand flex h-10 items-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold transition duration-200 hover:-translate-y-0.5 disabled:cursor-not-allowed disabled:opacity-55">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <FolderOpen className="size-4" />}
          Open case
        </button>
        {err && <p role="alert" className="text-[12.5px] text-crit">{err}</p>}
      </div>
    )

  return (
    <div className={compact ? '' : 'card rounded-2xl p-4'}>
      {!compact && (
        <p className="label mb-2.5 flex items-center gap-2">
          <ClipboardCheck className="size-3.5" /> Case
        </p>
      )}
      {body}
    </div>
  )
}
