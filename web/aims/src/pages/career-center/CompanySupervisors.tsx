import { useEffect, useState, type FormEvent } from 'react'
import {
  changeSupervisorAccess, getSupervisorAccess, inviteCompanySupervisor,
  type ExistingSupervisor, type SupervisorAccess, type SupervisorDraft, type SupervisorResult,
} from '../../services/companySupervisorService'

import './company-supervisors.css'

export const emptySupervisor: SupervisorDraft = { first_name: '', last_name: '', email: '' }

export function SupervisorFields({ draft, change, disabled }: {
  draft: SupervisorDraft; change: (value: SupervisorDraft) => void; disabled: boolean
}) {
  return <div className="cc-supervisor-fields">
    <label>First name<input autoComplete="off" required maxLength={100} value={draft.first_name} disabled={disabled}
      onChange={event => change({ ...draft, first_name: event.target.value })} /></label>
    <label>Last name<input autoComplete="off" required maxLength={100} value={draft.last_name} disabled={disabled}
      onChange={event => change({ ...draft, last_name: event.target.value })} /></label>
    <label>Work email<input type="email" autoComplete="off" required maxLength={255} value={draft.email} disabled={disabled}
      onChange={event => change({ ...draft, email: event.target.value })} /></label>
  </div>
}

export type InitialSupervisor = { draft: SupervisorDraft; result?: SupervisorResult; error?: string }

function resultNotice(result?: SupervisorResult) {
  if (!result) return ''
  switch (result.status) {
    case 'invited': return result.email_sent ? 'Invitation sent.' : 'Invitation saved. Email could not be sent. Use Resend invitation to try again.'
    case 'already_linked': return 'This supervisor already has access.'
    case 'already_pending': return 'An invitation is already pending for this email.'
    case 'linked': return 'Supervisor access granted.'
    case 'cancelled': return 'Invitation cancelled.'
    case 'removed': return 'Supervisor access removed.'
    default: return ''
  }
}

const historyLabels: Record<string, string> = {
  invitation_created: 'Invitation created', invitation_resent: 'Invitation resent',
  invitation_cancelled: 'Invitation cancelled', invitation_accepted: 'Invitation accepted',
  access_linked: 'Access granted', access_removed: 'Access removed',
}

const date = (value: string) => new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila',
}).format(new Date(value))

export function CompanySupervisors({ companyId, active, initial }: {
  companyId: string; active: boolean; initial?: InitialSupervisor
}) {
  const [data, setData] = useState<SupervisorAccess | null>(null)
  const [adding, setAdding] = useState(Boolean(initial?.error || initial?.result?.status === 'confirm_existing'))
  const [draft, setDraft] = useState(initial?.draft ?? emptySupervisor)
  const [existing, setExisting] = useState<ExistingSupervisor | null>(
    initial?.result?.status === 'confirm_existing' ? initial.result.supervisor : null,
  )
  const [notice, setNotice] = useState(resultNotice(initial?.result))
  const [error, setError] = useState(initial?.error ?? '')
  const [loadError, setLoadError] = useState('')
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadError('')
    void getSupervisorAccess(companyId, controller.signal).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : 'Could not load company supervisors.')
    })
    return () => controller.abort()
  }, [companyId, version])

  async function run(action: () => Promise<SupervisorResult>, close = false) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await action()
      if (result.status === 'confirm_existing') {
        setExisting(result.supervisor)
        return
      }
      setNotice(resultNotice(result))
      if (close) {
        setExisting(null)
        setAdding(false)
        setDraft(emptySupervisor)
      }
      setVersion(value => value + 1)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Supervisor access could not be updated.')
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(() => inviteCompanySupervisor(companyId, draft, existing?.id), true)
  }

  function change(id: string, action: 'resend' | 'cancel' | 'remove') {
    if (action === 'cancel' && !window.confirm('Cancel this invitation?')) return
    if (action === 'remove' && !window.confirm('Remove this supervisor’s access to this company?')) return
    void run(() => changeSupervisorAccess(companyId, id, action))
  }

  return <section className="cc-supervisors" aria-label="Company supervisors">
    <div className="cc-supervisors-header">
      <h3>Company supervisors</h3>
      {active && !adding && <button className="cc-button cc-button-secondary" type="button" disabled={busy}
        onClick={() => { setDraft(emptySupervisor); setAdding(true) }}>Add company supervisor</button>}
    </div>
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert" className="cc-alert cc-alert-error">{error}</p>}
    {loadError && <p role="alert">{loadError} <button type="button" onClick={() => setVersion(value => value + 1)}>Retry</button></p>}
    {!data && !loadError && <p role="status">Loading supervisors…</p>}
    {active && adding && <form className="cc-supervisor-add" onSubmit={submit}>
      {existing ? <p><strong>{existing.name}</strong> ({existing.email}) already has a Company Supervisor account. Confirm to grant access to this company.</p>
        : <SupervisorFields draft={draft} change={setDraft} disabled={busy} />}
      <div className="cc-supervisor-actions">
        <button className="cc-button cc-button-primary" disabled={busy}>{busy ? 'Saving…' : existing ? 'Confirm company link' : 'Send invitation'}</button>
        <button className="cc-button cc-button-secondary" type="button" disabled={busy} onClick={() => {
          setAdding(false); setExisting(null); setError('')
        }}>Cancel</button>
      </div>
    </form>}
    {data && !data.supervisors.length && !data.invitations.length && <p>No company supervisors or pending invitations.</p>}
    {data && (data.supervisors.length > 0 || data.invitations.length > 0) && <ul className="cc-supervisor-list">
      {data.supervisors.map(supervisor => <li key={supervisor.id}>
        <div><strong>{supervisor.name}</strong><small>{supervisor.email}</small>
          <small>{supervisor.status === 'active' ? 'Active' : 'Inactive account'}</small></div>
        <button className="cc-button cc-button-secondary" type="button" disabled={busy} onClick={() => change(supervisor.id, 'remove')}>Remove access</button>
      </li>)}
      {data.invitations.map(invitation => <li key={invitation.id}>
        <div><strong>{invitation.name}</strong><small>{invitation.email}</small>
          <small>{invitation.status === 'expired' ? 'Invitation expired' : 'Pending invitation · Expires ' + date(invitation.expires_at)}</small></div>
        <div className="cc-supervisor-actions">
          {active && <button className="cc-button cc-button-secondary" type="button" disabled={busy} onClick={() => change(invitation.id, 'resend')}>Resend invitation</button>}
          <button className="cc-button cc-button-secondary" type="button" disabled={busy} onClick={() => change(invitation.id, 'cancel')}>Cancel invitation</button>
        </div>
      </li>)}
    </ul>}
    {!!data?.history.length && <details>
      <summary>Recent access history</summary>
      <ul className="cc-supervisor-list">{data.history.map(event => <li key={event.id}>
        <div><strong>{historyLabels[event.action] ?? event.action} · {event.email}</strong>
          <small>{event.actor} · {date(event.at)}</small></div>
      </li>)}</ul>
    </details>}
  </section>
}
