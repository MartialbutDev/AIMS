import { ActivityViewed, ActivityBadges } from '../../components/ActivityIndicators'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { deploymentApprovalService as service, type DeploymentApprovalRecord, type StudentDeploymentApproval } from '../../services/deploymentApprovalService'
import { notificationChanged } from '../../hooks/useNotificationCount'
import './deployment-approval.css'

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const human = (value: string) => value.replaceAll('_', ' ')
const dateLabel = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(`${value}T00:00:00`))
function errorMessage(reason: unknown, fallback: string) {
  if (!(reason instanceof Error)) return fallback
  try {
    const detail = JSON.parse(reason.message) as { message?: unknown; blockers?: unknown }
    if (typeof detail.message === 'string' && Array.isArray(detail.blockers)) {
      return `${detail.message}: ${detail.blockers.filter(item => typeof item === 'string').join('; ')}.`
    }
  } catch { /* Plain HTTP errors already contain a readable message. */ }
  return reason.message
}

export function DeploymentApprovalPanel({ studentId, studentName, deploymentId, onChange }: {
  studentId: string; studentName: string; deploymentId?: string; onChange?: () => void
}) {
  const [data, setData] = useState<StudentDeploymentApproval | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [dates, setDates] = useState<Record<string, string>>({})
  const [decision, setDecision] = useState<{ record: DeploymentApprovalRecord; date: string } | null>(null)
  const [actionError, setActionError] = useState('')
  const [returning, setReturning] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [returnError, setReturnError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(true)

  const refresh = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true); setError('')
    try {
      const result = await service.get(studentId, controller.signal)
      if (!controller.signal.aborted) setData(result)
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason, 'Could not load deployment approval.'))
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [studentId])
  useEffect(() => { mounted.current = true; void refresh(); return () => { mounted.current = false; request.current?.abort() } }, [refresh])
  useEffect(() => {
    if (decision && !dialog.current?.open) dialog.current?.showModal()
    if (!decision && dialog.current?.open) dialog.current.close()
  }, [decision])

  function review(event: FormEvent, record: DeploymentApprovalRecord) {
    event.preventDefault()
    if (!record.approval.ready || busy || loading || error) return
    setActionError(''); setNotice('')
    const date = record.approval.company_proposal_required ? record.approval.start_schedule?.start_date : dates[record.id] ?? today()
    if (date) setDecision({ record, date })
  }
  async function confirm() {
    if (!decision || busy) return
    setBusy(true); setActionError('')
    try {
      await service.confirm(decision.record.id, decision.date)
      notificationChanged()
      if (!mounted.current) return
      setData(current => current ? { ...current, items: current.items.map(item => item.id === decision.record.id ? {
        ...item, status: 'deployed', deployment_date: decision.date, approval: { ...item.approval, ready: false },
      } : item) } : current)
      setDecision(null)
      setNotice(`Start confirmed for ${studentName} on ${dateLabel(decision.date)}. The student and company are notified.`)
      onChange?.()
      await refresh()
    } catch (reason) {
      if (mounted.current) {
        setActionError(errorMessage(reason, 'Could not confirm deployment.'))
        // Refresh eligibility after a server rejection; retain the exact decision for review.
        void refresh()
      }
    } finally { if (mounted.current) setBusy(false) }
  }

  async function returnDate(event: FormEvent, record: DeploymentApprovalRecord) {
    event.preventDefault()
    const date = record.approval.start_schedule?.start_date
    if (busy || !date || !reason.trim()) return
    setBusy(true); setReturnError(''); setNotice('')
    try {
      await service.returnStartDate(record.id, date, reason.trim())
      notificationChanged()
      if (!mounted.current) return
      setReturning(null); setReason(''); setNotice('Start date returned to the company for correction.')
      onChange?.()
      await refresh()
    } catch (failure) {
      if (mounted.current) { setReturnError(errorMessage(failure, 'Could not return the start date.')); void refresh() }
    } finally { if (mounted.current) setBusy(false) }
  }

  return <section className="panel da-panel" aria-labelledby="deployment-approval-heading">
    <div className="panel-heading"><div><h2 id="deployment-approval-heading">Deployment approval <ActivityBadges categories={['deployment']} studentId={studentId} /></h2><ActivityViewed categories={['deployment']} studentId={studentId} ready={Boolean(data) && !loading && !error} recordIds={data?.items.map(item => item.id) || []} /><p>Company acceptance prepares the placement. Your confirmation authorizes the internship to start.</p></div><button type="button" className="da-secondary" onClick={() => void refresh()} disabled={busy || loading}>Refresh eligibility</button></div>
    {notice && <p className="da-notice" role="status">{notice}</p>}
    {error && <p className="da-error" role="alert">{error} Use Refresh eligibility to try again.</p>}
    {loading && <p role="status">Checking current deployment requirements…</p>}
    {data && !error && !loading && <>
      <p className="da-term">AY {data.academic_year} · Semester {data.semester} · Current-term records</p>
      {!data.items.length && <p className="da-empty">{data.accepted_application_count
        ? 'An accepted application has no deployment record. Ask the administrator to investigate; do not create a duplicate application.'
        : 'Awaiting company acceptance. An accepted application creates the pre-deployment record automatically. For direct placements, student acknowledgement and partnership clearance come before company acceptance.'}</p>}
      {data.items.filter(record => !deploymentId || record.id === deploymentId).map(record => <article className="da-record" key={record.id}>
        <header className="da-record-heading"><div><span className="da-source">{record.approval.source === 'direct_placement' ? 'School-arranged placement' : 'Regular application'}</span><h3>{record.approval.company_name}</h3><p>{record.approval.position || 'Internship position'}</p></div><span className={`da-status da-status--${record.status}`}>{record.status === 'pre_deployment' && record.approval.ready ? 'Ready for deployment' : human(record.status)}</span></header>
        {['deployed', 'completed'].includes(record.status) ? <div className="da-approved"><strong>{record.status === 'completed' ? 'Internship completed' : 'Official deployment confirmed'}</strong><p>Confirmed start date: {record.deployment_date ? dateLabel(record.deployment_date) : 'Not recorded'}</p><p>Approved by: {record.approval.confirmed_by_name || 'Recorded coordinator'}{record.confirmed_at ? ` · ${new Date(record.confirmed_at.endsWith('Z') ? record.confirmed_at : record.confirmed_at + 'Z').toLocaleString()}` : ''}</p><p>{record.status === 'completed' ? 'View the final outcome under Completion & archive.' : record.attendance_available === false ? 'Attendance and journals open on the confirmed start date.' : 'Attendance and journals are available to the student.'}</p></div>
          : record.status === 'cancelled' ? <p className="da-empty">This deployment was cancelled. Its record is retained and cannot be confirmed.</p> : <>
          <ul className="da-checks" aria-label="Deployment eligibility checks">{record.approval.checks.filter(check => check.code !== 'documents').map((check, index) => <li key={`${check.code}-${index}`} className={check.passed ? 'da-passed' : 'da-pending'}><span aria-hidden="true">{check.passed ? '✓' : '○'}</span><span>{check.label}<small>{check.passed ? 'Passed' : 'Needs attention'}</small></span></li>)}</ul>
          <h4>Pre-deployment documents</h4><ul className="da-documents">{record.approval.checklist.items.map(item => <li key={item.document_type}><span>{item.label}</span><strong className={item.status === 'verified' ? 'da-passed' : 'da-pending'}>{human(item.status)}</strong></li>)}</ul>
          {record.approval.checklist.acceptance_letter_status && record.approval.checklist.acceptance_letter_status !== 'verified' && <p className="da-hint">Company Acceptance Letter to follow. The student can submit it before internship completion.</p>}
          <p className="da-hint">The latest submission sets each status. The Certificate of Completion and final clearance are required at completion.</p>
          {!record.approval.ready && <p className="da-blocked">Resolve the failed checks before approving. Review files in Required documents. Contact the Career Center about MOA issues.</p>}
          {record.approval.company_proposal_required && <div className="da-hint">
            {record.approval.start_schedule?.status === 'returned' ? <p>Awaiting a revised date from the company.</p>
              : record.approval.start_schedule ? <><p><strong>Company’s proposed start date</strong> · {dateLabel(record.approval.start_schedule.start_date)}</p>
                {record.approval.start_schedule.reporting_instructions && <p>{record.approval.start_schedule.reporting_instructions}</p>}</>
                : <p>Awaiting the company’s proposed start date.</p>}
          </div>}
          <form className="da-action" onSubmit={event => review(event, record)}>
            {!record.approval.company_proposal_required && <label>Start date<input aria-label={`Start date for ${record.approval.company_name}`} type="date" required min={record.approval.minimum_date ?? undefined} max={record.approval.maximum_date} value={dates[record.id] ?? today()} disabled={busy || !record.approval.ready} onChange={event => setDates(current => ({ ...current, [record.id]: event.target.value }))} /></label>}
            <button type="submit" className="primary-button" disabled={busy || !record.approval.ready}>Confirm deployment</button>
            {record.approval.start_schedule && record.approval.start_schedule.status !== 'returned' &&
              <button type="button" className="da-secondary" disabled={busy} onClick={() => { setReturning(record.id); setReason(''); setReturnError('') }}>Request date correction</button>}
          </form>
          {returning === record.id && record.approval.start_schedule?.status !== 'returned' && <form className="da-action" onSubmit={event => void returnDate(event, record)}>
            <label>Reason for date correction<input value={reason} onChange={event => setReason(event.target.value)} required maxLength={500} disabled={busy} /></label>
            <button type="submit" className="primary-button" disabled={busy || !reason.trim()}>Send to company</button>
            <button type="button" className="da-secondary" disabled={busy} onClick={() => setReturning(null)}>Cancel</button>
            {returnError && <p className="da-error" role="alert">{returnError}</p>}
          </form>}
        </>}
      </article>)}
    </>}
    <dialog ref={dialog} className="da-dialog" onCancel={event => { if (busy) event.preventDefault(); else setDecision(null) }}>
      {decision && <><h2>Confirm official deployment?</h2><p>Attendance and journals open on the confirmed start date.</p><dl><dt>Student</dt><dd>{studentName}</dd><dt>Company</dt><dd>{decision.record.approval.company_name}</dd><dt>Position</dt><dd>{decision.record.approval.position}</dd><dt>Start date</dt><dd>{dateLabel(decision.date)}</dd></dl>{decision.record.approval.checklist.acceptance_letter_status && decision.record.approval.checklist.acceptance_letter_status !== 'verified' && <p>The Company Acceptance Letter is still outstanding. It can be verified after deployment.</p>}<p>The server rechecks your authority, company acceptance, MOA and verified documents before saving. Deployment notifications go to the student and linked company representatives.</p>{actionError && <p className="da-error" role="alert">{actionError}</p>}<div className="da-dialog-actions"><button autoFocus type="button" className="da-secondary" disabled={busy} onClick={() => setDecision(null)}>Cancel</button><button type="button" className="primary-button" disabled={busy || loading || !!error || !data?.items.some(item => item.id === decision.record.id && item.approval.ready && (!item.approval.company_proposal_required || item.approval.start_schedule?.start_date === decision.date))} onClick={() => void confirm()}>{busy ? 'Confirming…' : 'Confirm deployment'}</button></div></>}
    </dialog>
  </section>
}
