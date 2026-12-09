import { useId, useState } from 'react'
import { FormDialog } from '../../components/FormDialog'
import { FilePreview } from '../student/StudentUI'
import type { CompletionRecord } from '../../services/completionService'
import './completion.css'

export function CompanyCompletionForm({ record, busy, onConfirm }: {
  record: CompletionRecord
  busy: boolean
  onConfirm: (body: FormData) => Promise<void>
}) {
  const scoreOptions = useId()
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)
  const target = record.checklist?.required_hours
  const approved = record.checklist?.approved_hours
  const minimum = target == null ? undefined : Math.max(target, approved ?? 0)
  return <><form className="completion-form" onSubmit={event => {
    event.preventDefault()
    if (busy || target == null) return
    const body = new FormData(event.currentTarget)
    body.set('version', String(record.version))
    void onConfirm(body).catch(reason => setError(reason instanceof Error ? reason.message : 'Could not submit the evaluation.'))
  }}>
    <label>Internship start<input type="date" name="start_date" required defaultValue={record.deployment_date ?? ''} readOnly={Boolean(record.deployment_date)} /></label>
    <label>Internship end<input type="date" name="end_date" min={record.deployment_date ?? undefined} required /></label>
    <label>Total hours confirmed<input name="hours" type="number" min={minimum} defaultValue={approved} step="0.01" max="10000" required /></label>
    <label>Workplace performance score (0–100)<input name="performance_score" type="number" min="0" max="100" step="1" list={scoreOptions} required /></label>
    <datalist id={scoreOptions}>{[60, 65, 70, 75, 80, 85, 90, 95, 100].map(score => <option value={score} key={score} />)}</datalist>
    <label>Performance comment<textarea name="evaluation_comment" maxLength={2000} required /></label>
    {record.student_certificate_submitted ? <div>
      <p>Certificate of Completion already submitted by the student.</p>
      <button type="button" className="outline-button" onClick={() => setPreview(true)}>View student certificate</button>
    </div> : <label>Certificate of Completion (PDF, JPG or PNG, up to 10 MB)<input type="file" name="certificate" accept=".pdf,.jpg,.jpeg,.png" required /></label>}
    <button className="primary-button" disabled={busy || target == null}>{busy ? 'Submitting…' : record.student_certificate_submitted ? 'Submit evaluation' : 'Upload certificate and confirm completion'}</button>
  </form>
    {error && <FormDialog title="Could not submit evaluation" className="completion-error-dialog" close={() => setError('')}>
      <p role="alert">{error}</p>
      <button type="button" className="primary-button" onClick={() => setError('')}>OK</button>
    </FormDialog>}
    {preview && <FilePreview path={`/completion/${encodeURIComponent(record.deployment_id)}/certificate`} name="Certificate of Completion.pdf" close={() => setPreview(false)} />}
  </>
}
