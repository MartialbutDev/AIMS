import { useEffect, useRef, useState } from 'react'
import { downloadForm, getReceivedForms, setContractDefault, type ReceivedForms } from '../../services/documentTemplateService'

export function ReceivedFormsPanel() {
  const [data, setData] = useState<ReceivedForms | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const requestInProgress = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    getReceivedForms(controller.signal)
      .then(result => { if (!controller.signal.aborted) setData(result) })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load received forms.') })
    return () => controller.abort()
  }, [attempt])

  async function saveDefault(seriesId: string) {
    if (requestInProgress.current) return
    requestInProgress.current = true
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await setContractDefault(seriesId)
      setData(current => current ? { ...current, ...result } : current)
      setNotice('Default saved. Your accepted students can download this template from Pre-deployment.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the default template.')
    } finally {
      requestInProgress.current = false
      setSaving(false)
    }
  }

  return <section className="forms-workspace" aria-labelledby="received-forms-heading">
    <div className="forms-toolbar"><div>
      <h2 id="received-forms-heading">Received from Career Center</h2>
      <p>Set the contract template your students will receive after company acceptance.</p>
    </div></div>
    {notice && <p className="forms-success" role="status">{notice}</p>}
    {error && <div className="forms-error" role="alert">{error}{!data && <button type="button" onClick={() => { setError(''); setAttempt(value => value + 1) }}>Retry</button>}</div>}
    {!data && !error && <p role="status">Loading received forms…</p>}
    {data && !data.items.length && <p className="forms-empty">Career Center has yet to publish a contract template.</p>}
    {!!data?.items.length && !data.can_set_default && <p className="forms-info">Setting a default requires an active designation and an up-to-date database.</p>}
    {!!data?.items.length && <div className="forms-grid">{data.items.map(form => {
      const isDefault = form.series_id === data.default_series_id
      return <article key={form.series_id} className="forms-card">
        <div className="forms-card-top"><span className="forms-category">Internship Contract</span>{isDefault && <span className="forms-badge">{data.default_is_automatic ? 'Automatic default' : 'Default'}</span>}</div>
        <h3>{form.title}</h3>
        <p className="forms-version">Word · Version {form.version}</p>
        <p className="forms-instructions">{form.instructions}</p>
        <div className="forms-actions">
          <button type="button" className="forms-secondary" onClick={() => void downloadForm(form).catch(err => setError(err instanceof Error ? err.message : 'Could not download the template.'))}>Download template</button>
          {(!isDefault || data.default_is_automatic) && data.can_set_default && <button type="button" className="forms-primary" disabled={saving} onClick={() => void saveDefault(form.series_id)}>Set as default</button>}
        </div>
      </article>
    })}</div>}
  </section>
}
