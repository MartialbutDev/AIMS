import { useRef, useState, type FormEvent } from 'react'
import { completionService, type CompletionRecord } from '../../services/completionService'
import { FilePreview } from '../student/StudentUI'
import './completion.css'

export function StudentCompletionCertificateUpload({ record, onSubmitted }: {
  record: CompletionRecord
  onSubmitted: (record: CompletionRecord) => void
}) {
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving.current || record.student_certificate_submitted) return
    const form = event.currentTarget
    const body = new FormData(form)
    body.set('version', String(record.version))
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const updated = await completionService.submitCertificate(record.deployment_id, body)
      form.reset()
      onSubmitted(updated)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not submit the certificate.')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return <>
    {record.student_certificate_submitted ? <p role="status">Certificate submitted. Your company supervisor will review it during evaluation.</p>
      : <p>If your company gave you a certificate, upload it here. Your company can also upload it during evaluation.</p>}
    {!record.student_certificate_submitted && <form className="completion-form" onSubmit={event => void submit(event)}>
      <label>Certificate of Completion (PDF, JPG or PNG, up to 10 MB)<input type="file" name="certificate" accept=".pdf,.jpg,.jpeg,.png" disabled={busy} required /></label>
      <button type="submit" className="primary-button" disabled={busy}>{busy ? 'Submitting…' : 'Submit certificate'}</button>
    </form>}
    {error && <p role="alert">{error} <button type="button" onClick={() => window.location.reload()}>Refresh status</button></p>}
    {record.student_certificate_submitted && <button type="button" onClick={() => setPreview(true)}>View submitted certificate</button>}
    {preview && <FilePreview path={`/completion/${encodeURIComponent(record.deployment_id)}/certificate`} name="Certificate of Completion.pdf" close={() => setPreview(false)} />}
  </>
}
