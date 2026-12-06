import { AttendanceAbsences } from '../shared/AttendanceAbsences'
import { AttendanceEvidence, type AttendanceReviewFields } from '../../components/AttendanceEvidence'
import { ActivityBadges, ActivityViewed } from '../../components/ActivityIndicators'
import { Link } from 'react-router-dom'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../components/Icons'
import { getCoordinatorStudentDetail, getCoordinatorStudentFile, reviewCoordinatorDtr, type CoordinatorStudentDetail, type RecordReviewStatus } from '../../services/coordinatorService'
import { getStudentReminderHistory, sendStudentReminder, type ReminderCategory, type ReminderDraft, type StudentReminderHistory } from '../../services/coordinatorReminderService'
import { DtrExport } from './DtrExport'
import './student-record-dialog.css'

export type StudentRecordCategory = Exclude<ReminderCategory, 'journals'>
const recordTitles = { documents: 'Required documents', dtr: 'DTR summary & photos' }
const documentLabels: Record<string, string> = { resume: 'Resume', application_letter: 'Application Letter', waiver: 'Waiver', medical_certificate: 'Medical certificate', internship_plan: 'Internship plan', internship_contract: 'Internship Contract', internship_plan_contract: 'Internship Plan & Internship Contract', requirements: 'Other', insurance: 'Insurance', endorsement_letter: 'Endorsement letter', acceptance_letter: 'Acceptance letter', certificate_of_completion: 'Certificate of completion' }
function dateLabel(value: string) { const d = new Date(value); return Number.isNaN(d.getTime()) ? value : d.toLocaleDateString('en-PH', { dateStyle: 'medium' }) }
function documentLabel(value: string) { return documentLabels[value] || value.replaceAll('_', ' ') }
function Status({ value, label }: { value: string; label?: string }) { return <span className={`sr-status sr-status--${value}`}>{label || value.replaceAll('_', ' ')}</span> }

function initialDraft(category: StudentRecordCategory, detail: CoordinatorStudentDetail): ReminderDraft {
  const rejected = category === 'documents' ? detail.document_statuses.some(item => item.status === 'rejected') : detail.dtr_records.some(item => item.status === 'rejected')
  let message = ''
  if (category === 'documents') {
    const lacking = detail.document_statuses.filter(item => !item.application_id && (item.status === 'missing' || item.status === 'rejected'))
    message = lacking.length ? `Please submit or correct these requirements:\n${lacking.map(item => `• ${documentLabel(item.type)} (${item.status})`).join('\n')}\n\nUpload the documents in your student Documents section.` : 'Please review your required documents and address the requirements discussed with your coordinator. Add the exact document names and corrections here before sending.'
  } else {
    const records = detail.dtr_records.filter(item => item.status === 'rejected')
    message = records.length ? `Please review and correct your rejected DTR records for: ${records.map(item => dateLabel(item.date)).join(', ')}. Check the review feedback in your DTR section and submit the required corrections.` : 'Please submit the missing DTR records required by your internship schedule. Specify the exact dates and required corrections here before sending.'
  }
  return { category, reason: rejected ? 'rejected' : 'missing', title: `${recordTitles[category]} reminder`, message, deadline: null }
}

interface PreviewFile { url: string; contentType: string; title: string }
interface RecordDecision { id: string; label: string; status: RecordReviewStatus; review?: AttendanceReviewFields }
export function StudentRecordDialog({ detail: initialDetail, category, onClose, onRefresh }: { detail: CoordinatorStudentDetail; category: StudentRecordCategory; onClose: () => void; onRefresh: (detail: CoordinatorStudentDetail) => void }) {
  const [detail, setDetail] = useState(initialDetail)
  const [recordsLoading, setRecordsLoading] = useState(true), [recordsError, setRecordsError] = useState(''), [recordRetry, setRecordRetry] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const mounted = useRef(false)
  const fileRequest = useRef(0)
  const [view, setView] = useState<'records' | 'preview' | 'reminder' | 'review'>('records')
  const [decision, setDecision] = useState<RecordDecision | null>(null)
  const [overtimeDecision, setOvertimeDecision] = useState<'' | 'approved' | 'declined'>('')
  const needsOvertimeDecision = decision?.status === 'approved' && decision.review?.overtime?.company_decision === 'approved'
  const [files, setFiles] = useState<PreviewFile[]>([])
  const [loadingFile, setLoadingFile] = useState(false)
  const [fileError, setFileError] = useState('')
  const [history, setHistory] = useState<StudentReminderHistory | null>(null)
  const [historyError, setHistoryError] = useState('')
  const [retry, setRetry] = useState(0)
  const [draft, setDraft] = useState<ReminderDraft>(() => initialDraft(category, detail))
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    mounted.current = true
    const node = dialog.current
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (node && !node.open) node.showModal()
    return () => { mounted.current = false; fileRequest.current += 1; node?.close(); document.body.style.overflow = overflow }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    getCoordinatorStudentDetail(initialDetail.student.id).then(fresh => {
      if (!controller.signal.aborted) {
        setDetail(fresh)
        setDraft(initialDraft(category, fresh))
        onRefresh(fresh)
      }
    }).catch(reason => { if (!controller.signal.aborted) setRecordsError(reason instanceof Error ? reason.message : 'Could not refresh these records.') })
      .finally(() => { if (!controller.signal.aborted) setRecordsLoading(false) })
    return () => controller.abort()
  }, [initialDetail.student.id, category, onRefresh, recordRetry])
  useEffect(() => () => files.forEach(file => URL.revokeObjectURL(file.url)), [files])
  useEffect(() => {
    const controller = new AbortController()
    setHistoryError('')
    getStudentReminderHistory(detail.student.id, category, controller.signal).then(result => { if (!controller.signal.aborted) setHistory(result) }).catch((error: unknown) => { if (!controller.signal.aborted) setHistoryError(error instanceof Error ? error.message : 'Unable to load reminder history.') })
    return () => controller.abort()
  }, [detail.student.id, category, retry])

  async function openFiles(requests: Array<{ path: string; title: string }>) {
    const request = ++fileRequest.current
    setLoadingFile(true); setFileError('')
    const results = await Promise.allSettled(requests.map(async item => ({ ...await getCoordinatorStudentFile(detail.student.id, item.path), title: item.title })))
    const next = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    if (!mounted.current || request !== fileRequest.current) { next.forEach(file => URL.revokeObjectURL(file.url)); return }
    setLoadingFile(false)
    const failed = results.filter(result => result.status === 'rejected').length
    if (failed) setFileError(`${failed} file(s) could not be opened. Please try again.`)
    if (next.length) { setFiles(next); setView('preview') }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending || !history?.can_send) return
    setSending(true); setSendError('')
    try {
      const result = await sendStudentReminder(detail.student.id, draft)
      if (!mounted.current) return
      setHistory({ can_send: true, last: result })
      setNotice(result.duplicate ? 'This reminder was already sent recently. No duplicate was created.' : 'Reminder sent to the student’s in-app notifications.')
      setView('records')
    } catch (error: unknown) { if (mounted.current) setSendError(error instanceof Error ? error.message : 'Unable to send the reminder.') }
    finally { if (mounted.current) setSending(false) }
  }

  function openReview(next: RecordDecision) {
    setDecision(next)
    setOvertimeDecision('')
    setSendError('')
    setNotice('')
    setView('review')
  }

  async function submitReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!decision || sending || recordsLoading || recordsError || (needsOvertimeDecision && !overtimeDecision)) return
    setSending(true)
    setSendError('')
    try {
      await reviewCoordinatorDtr(decision.id, decision.status, overtimeDecision || undefined, decision.review?.attendance_revision)
      if (!mounted.current) return
      setNotice(`${decision.label} ${decision.status}.`)
      setDecision(null)
      setView('records')
      setRecordsLoading(true)
      setRecordRetry(value => value + 1)
    } catch (error: unknown) {
      if (mounted.current) setSendError(error instanceof Error ? error.message : 'Could not save your decision.')
    } finally {
      if (mounted.current) setSending(false)
    }
  }

  function reviewActions(id: string, label: string, review: AttendanceReviewFields, approvalBlocked = false) {
    const disabled = recordsLoading || Boolean(recordsError) || loadingFile
    return <div className="sr-review-actions">
      <div className="sr-form-actions">
        <button type="button" className="sr-send" disabled={disabled || approvalBlocked} onClick={() => openReview({ id, label, status: 'approved', review })}>Approve</button>
        <button type="button" className="sr-reject" disabled={disabled} onClick={() => openReview({ id, label, status: 'rejected' })}>Reject</button>
      </div>
      {approvalBlocked && <p>Company confirmation is required before approval.</p>}
    </div>
  }

  const fullName = `${detail.student.first_name} ${detail.student.last_name}`
  return createPortal(<dialog ref={dialog} className="sr-dialog" aria-labelledby="student-record-title" aria-describedby="student-record-subtitle" onCancel={event => { event.preventDefault(); if (!sending) onClose() }} onClick={event => { if (event.target === event.currentTarget && !sending) onClose() }}>
    <ActivityViewed ready={!recordsLoading && !recordsError} categories={[category === 'dtr' ? 'attendance' : category]} studentId={detail.student.id} academicYear={detail.academic_year} semester={detail.semester} recordIds={(category === 'documents' ? detail.documents : detail.dtr_records).map(item => item.id)} />
    <div className="sr-shell"><header className="sr-dialog-heading"><div><span className="stake-kicker">CITC / STUDENT REVIEW</span><h2 id="student-record-title">{view === 'reminder' ? 'Notify student' : view === 'preview' ? 'File preview' : view === 'review' ? 'Confirm review decision' : recordTitles[category]}</h2><p id="student-record-subtitle">{fullName} · {detail.student.student_id || 'Student number unavailable'}</p></div><button type="button" className="sr-close" aria-label="Close student details" disabled={sending} onClick={onClose}><Icon name="close" size={20} /></button></header>
    <div className="sr-toolbar">{view !== 'records' ? <button type="button" disabled={sending} onClick={() => { setView('records'); setFiles([]); setFileError(''); setDecision(null) }}>← Back to {recordTitles[category].toLowerCase()}</button> : <button type="button" className="sr-notify" onClick={() => { setView('reminder'); setNotice(''); setSendError('') }} disabled={loadingFile || recordsLoading || Boolean(recordsError)}><Icon name="bell" size={16} />Notify student</button>}<span>{history?.last ? `Last reminder: ${new Date(history.last.sent_at).toLocaleString('en-PH')}` : history ? 'No reminders sent for this section this term.' : historyError ? 'Reminder history unavailable.' : 'Checking reminder history…'}</span></div>
    <div className="sr-body">{recordsLoading && <p role="status">Refreshing the latest student records…</p>}{recordsError && <p className="sr-error" role="alert">{recordsError} <button onClick={() => { setRecordsLoading(true); setRecordsError(''); setRecordRetry(v => v + 1) }}>Retry</button></p>}<ActivityBadges categories={[category === 'dtr' ? 'attendance' : category]} studentId={detail.student.id} academicYear={detail.academic_year} semester={detail.semester} />
      {notice && <p className="sr-success" role="status">{notice}</p>}
      {fileError && <p className="sr-error" role="alert">{fileError}</p>}
      {view === 'preview' && <div className={`sr-previews${files.length > 1 ? ' sr-previews-paired' : ''}`}>{files.map(file => <section key={file.url}><h3>{file.title}</h3>{file.contentType === 'application/pdf' ? <iframe src={file.url} title={file.title} /> : file.contentType.startsWith('image/') ? <img src={file.url} alt={file.title} /> : <p>Preview is unavailable for this file type.</p>}</section>)}</div>}
      {view === 'reminder' && <form className="sr-reminder-form" onSubmit={event => void submit(event)}><div className="sr-recipient"><strong>To: {fullName}</strong><span>In-app notification · Opens the student’s {category === 'dtr' ? 'DTR' : category} section</span></div>{historyError && <p className="sr-error" role="alert">{historyError} <button type="button" onClick={() => setRetry(value => value + 1)}>Retry history</button></p>}{history && !history.can_send && <p className="sr-error" role="alert">An active administrator-approved designation for the current term is required to send reminders.</p>}<label>Reminder reason<select value={draft.reason} disabled={sending} onChange={event => setDraft(current => ({ ...current, reason: event.target.value as ReminderDraft['reason'] }))}><option value="missing">Missing requirement</option><option value="rejected">Correction after rejection</option><option value="overdue">Overdue submission</option></select></label><label>Title<input required minLength={2} maxLength={120} disabled={sending} value={draft.title} onChange={event => setDraft(current => ({ ...current, title: event.target.value }))} /></label><label>Message<textarea required minLength={5} maxLength={2000} rows={7} disabled={sending} value={draft.message} onChange={event => setDraft(current => ({ ...current, message: event.target.value }))} /></label><p className="sr-hint">Review the exact documents or dates before sending. Missing and overdue dates are based on the schedule you confirm with the student.</p><label>Requested submission date (optional)<input type="date" disabled={sending} value={draft.deadline || ''} onChange={event => setDraft(current => ({ ...current, deadline: event.target.value || null }))} /></label>{draft.deadline && <p className="sr-hint">“Requested submission date: {draft.deadline}” will be included in the notification.</p>}{sendError && <p className="sr-error" role="alert">{sendError}</p>}<div className="sr-form-actions"><button type="button" disabled={sending} onClick={() => setView('records')}>Cancel</button><button type="submit" className="sr-send" disabled={sending || !history?.can_send}>{sending ? 'Sending…' : 'Send reminder'}</button></div></form>}
      {view === 'review' && decision && <form className="sr-reminder-form" onSubmit={event => void submitReview(event)}>
        <p>{decision.status === 'approved' ? 'Approve' : 'Reject'} {decision.label}?</p>
        {needsOvertimeDecision && <label>Final overtime decision
          <select value={overtimeDecision} disabled={sending} required onChange={event => setOvertimeDecision(event.target.value as typeof overtimeDecision)}>
            <option value="">Choose a decision</option>
            <option value="approved">Approve overtime</option>
            <option value="declined">Decline overtime</option>
          </select>
        </label>}
        {sendError && <p className="sr-error" role="alert">{sendError}</p>}
        <div className="sr-form-actions">
          <button type="button" disabled={sending} onClick={() => { setDecision(null); setView('records') }}>Cancel</button>
          <button type="submit" className={decision.status === 'approved' ? 'sr-send' : 'sr-reject'} disabled={sending}>{sending ? 'Saving…' : decision.status === 'approved' ? 'Confirm approval' : 'Confirm rejection'}</button>
        </div>
      </form>}
      {view === 'records' && <>
        {category === 'documents' && detail.documents.some(item => item.status === 'pending') && <section className="sr-records"><h3>Uploads awaiting review</h3><p>Viewing these uploads clears new-activity dots. The pending count remains until a review decision is saved.</p>{detail.documents.filter(item => item.status === 'pending').map(file => <article className="sr-document-row" key={file.id}><div><h3>{documentLabel(file.type)}</h3><p>{file.filename || 'Uploaded document'} · {file.version_label || 'Pending review'}</p></div><button type="button" disabled={loadingFile} onClick={() => void openFiles([{ path: `documents/${file.id}/file`, title: documentLabel(file.type) }])}>View file</button></article>)}<Link to="/coordinator/document-verification">Open document review queue →</Link></section>}

        {category === 'documents' && <div className="sr-records">{detail.document_statuses.length ? detail.document_statuses.map(item => {
          const file = item.application_id ? undefined : item.document_id
            ? detail.documents.find(document => document.id === item.document_id)
            : detail.documents.find(document => document.type === item.type && document.is_current_approved)
          const title = item.label || documentLabel(item.type)
          const path = item.preview_path || (file ? `documents/${file.id}/file` : null)
          return <article className="sr-document-row" key={`${item.type}:${item.application_id || 'upload'}`}>
            <span className="sr-file-icon"><Icon name="file" size={21} /></span>
            <div><h3>{title}</h3><p>{item.application_id ? (item.company_name || 'Placement application') : (file?.filename || 'No document uploaded')}</p></div>
            <Status value={item.status} label={item.version_label} />
            {path && <button type="button" disabled={loadingFile} onClick={() => void openFiles([{ path, title }])}>{item.type === 'endorsement_letter' && item.application_id ? 'View signed PDF' : 'View file'}</button>}
          </article>
        }) : <p className="sr-empty">No document requirements are listed.</p>}</div>}
        {category === 'dtr' && <>
          <AttendanceAbsences role="coordinator" id={detail.student.id} />
          <DtrExport studentId={detail.student.id} />
          <div className="sr-totals">
            <span><strong>{detail.journey.approved_dtr_count}</strong>approved</span>
            <span><strong>{detail.journey.pending_dtr_count}</strong>awaiting review</span>
            <span><strong>{detail.journey.rejected_dtr_count}</strong>rejected</span>
          </div>
          {detail.dtr_records.length ? detail.dtr_records.map(record => {
            const date = dateLabel(record.date)
            const photos = [
              ...(record.image_in_available ? [{ path: `dtr/${record.id}/photo/in`, title: `${date} · Time-in` }] : []),
              ...(record.image_out_available ? [{ path: `dtr/${record.id}/photo/out`, title: `${date} · Time-out` }] : []),
            ]
            return <article className="sr-time-record" key={record.id}>
              <header><h3>{date}</h3><Status value={record.status} /></header>
              <dl className="sr-dtr-metrics">
                <div><dt>Clock-in</dt><dd>{record.time_in || '—'}</dd></div>
                <div><dt>Clock-out</dt><dd>{record.time_out || '—'}</dd></div>
                <div><dt>{record.overtime ? 'Regular work' : 'Worked time'}</dt><dd>{record.total_hours == null ? '—' : `${record.total_hours} h`}</dd></div>
              </dl>
              {record.company_status === 'disputed' && <p className="sr-dtr-company-note">Company disputed attendance</p>}
              {record.status === 'submitted' && record.time_out &&
                reviewActions(record.id, `DTR for ${date}`, record, record.company_status !== 'confirmed')}
              <details className="sr-dtr-evidence">
                <summary>Review details &amp; evidence</summary>
                <div className="sr-dtr-evidence-body">
                  {photos.length ? <button type="button" disabled={loadingFile} onClick={() => void openFiles(photos)}>
                    View attendance {photos.length === 1 ? 'photo' : 'photos'}
                  </button> : <p>No attendance photos recorded.</p>}
                  <AttendanceEvidence record={record} />
                  {record.tasks_completed && <div><strong>Tasks recorded</strong><p>{record.tasks_completed}</p></div>}
                </div>
              </details>
            </article>
          }) : <p className="sr-empty">No DTR records found for the current term.</p>}
        </>}
        {loadingFile && <p role="status">Opening file…</p>}
      </>}
    </div></div>
  </dialog>, document.body)
}
