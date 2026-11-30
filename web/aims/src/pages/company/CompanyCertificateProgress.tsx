import { useEffect, useRef, useState } from 'react'
import { CompanyCompletionForm } from '../shared/CompanyCompletionForm'
import { completionService, type CompletionRecord } from '../../services/completionService'

export function CompanyCertificateProgress({ deploymentId }: { deploymentId: string }) {
  const [record, setRecord] = useState<CompletionRecord | null>(null)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const saving = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    void completionService.detail(deploymentId, controller.signal).then(result => {
      if (!controller.signal.aborted) setRecord(result)
    }).catch(reason => {
      if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : 'Could not load completion status.')
    })
    return () => controller.abort()
  }, [deploymentId, attempt])

  async function confirm(body: FormData) {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    try {
      setRecord(await completionService.confirm(deploymentId, body))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return <section className="company-progress company-certificate-progress" aria-label="Certificate of Completion">
    <h4>Certificate of Completion</h4>
    {loadError ? <p role="alert">{loadError} <button type="button" onClick={() => {
      setLoadError('')
      setAttempt(value => value + 1)
    }}>Retry</button></p>
      : !record ? <p role="status">Loading completion status…</p>
      : record.company_confirmation ? <p role="status">{record.status === 'completed'
        ? 'Certificate submitted. Internship completion approved.'
        : record.status === 'acknowledged' ? 'Certificate acknowledged. The student is ready to archive.'
          : 'Certificate submitted. Awaiting coordinator acknowledgment.'}</p>
      : record.can_write && record.status === 'requested' ? <>
        <CompanyCompletionForm record={record} busy={busy} onConfirm={confirm} />
      </> : <p>{record.status === 'completed_legacy'
        ? 'No certificate is attached to this historical record.'
        : 'Upload opens after the student requests completion.'}</p>}
  </section>
}
