import { useEffect, useRef, useState } from 'react'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { completionService, type CompletionRecord } from '../../services/completionService'
import { FilePreview } from '../student/StudentUI'
import './deployment-approval.css'

export function StudentCompletionPanel({ deploymentId }: { deploymentId: string }) {
  const [record, setRecord] = useState<CompletionRecord | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState(false)
  const saving = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void completionService.detail(deploymentId, controller.signal).then(value => {
      if (!controller.signal.aborted) setRecord(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load internship completion.')
    })
    return () => controller.abort()
  }, [deploymentId, revision])

  async function save(action: 'acknowledge' | 'archive') {
    if (!record || saving.current) return
    if (action === 'archive' && !window.confirm('Archive this completed internship?')) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      setRecord(await completionService.action(deploymentId, action, { version: record.version }))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save your decision.')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const confirmation = record?.company_confirmation
  const hours = record?.checklist?.approved_hours ?? confirmation?.hours
  return <section className="panel da-panel" aria-label="Internship completion">
    <ActivityViewed categories={['completion']} ready={Boolean(record)} recordIds={[deploymentId]} revision={record?.version} />
    <div className="panel-heading"><h2>{hours == null ? 'Internship completion' : `Student completed their ${hours.toLocaleString()}-hour internship journey`}</h2></div>
    {error && <p className="da-error" role="alert">{error} <button type="button" onClick={() => {
      setError('')
      setRevision(value => value + 1)
    }}>Refresh</button></p>}
    {!record && !error && <p role="status">Loading internship completion…</p>}
    {confirmation && <div className="da-approved">
      <p><strong>Workplace performance score:</strong> {confirmation.performance_score != null ? `${confirmation.performance_score}/100` : 'Not recorded'}</p>
      <p><strong>Performance comment:</strong> {confirmation.evaluation_comment || 'No comment recorded.'}</p>
      <button type="button" className="outline-button" onClick={() => setPreview(true)}>View Certificate of Completion</button>
    </div>}
    {record?.status === 'company_confirmed' && record.can_write && <button type="button" className="primary-button"
      disabled={busy || !record.checklist?.ready_to_approve} onClick={() => void save('acknowledge')}>Acknowledge</button>}
    {record?.status === 'acknowledged' && <>
      <p role="status">Acknowledged. The company has been notified that the student is ready to archive.</p>
      {record.can_write && <button type="button" className="primary-button" disabled={busy} onClick={() => void save('archive')}>Archive student</button>}
    </>}
    {record?.status === 'completed' && <p role="status">Student archived.</p>}
    {preview && <FilePreview path={`/completion/${encodeURIComponent(deploymentId)}/certificate`} name="Certificate of Completion.pdf" close={() => setPreview(false)} />}
  </section>
}
