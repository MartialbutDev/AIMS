import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest, apiRequestBlob } from '../../services/apiClient'
import './faculty-letters.css'

const base = '/api/v1/faculty-letters'
const pageSize = 25
type SigningStep = { role: string; name: string; label: string; signed_at: string | null }
type Letter = {
  id: string; company_name: string; academic_year: string; semester: string; created_at: string
  is_coordinator: boolean; can_sign: boolean; next_role: string | null; voided_at: string | null
  signed_file: boolean; uploaded_at: string | null; steps: SigningStep[]
}
type Detail = Letter & { students: { number: string; name: string }[]; forwarded_count: number; last_forwarded_at: string | null }

function date(value: string) {
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' }).format(new Date(value))
}

function status(letter: Letter) {
  if (letter.voided_at) return 'Voided'
  if (letter.signed_file) return 'Signed copy on file'
  if (letter.can_sign) return 'Ready for your signature'
  if (!letter.next_role) return 'Awaiting signed PDF'
  return 'With ' + letter.steps.find(step => step.role === letter.next_role)?.label
}

export function FacultyLettersPage() {
  const [params] = useSearchParams()
  const identifier = params.get('letter')
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<Letter[]>([])
  const [total, setTotal] = useState(0)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const url = identifier ? base + '/' + encodeURIComponent(identifier) : ''
  const selected = detail?.id === identifier ? detail : null

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const options = { signal: controller.signal }
    const request = url
      ? apiRequest<Detail>(url, options).then(setDetail)
      : apiRequest<{ items: Letter[]; total: number }>(base + '?offset=' + page * pageSize, options)
        .then(result => { setItems(result.items); setTotal(result.total) })
    request.catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load documents.')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [url, page, refresh])

  async function act(operation: () => Promise<unknown>, success = '') {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
      setNotice(success)
      if (success) setRefresh(value => value + 1)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the letter.') }
    finally { setBusy(false) }
  }

  function download(kind: 'word' | 'signed') {
    return act(async () => {
      const blob = await apiRequestBlob(url + '/' + kind)
      const file = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = file
      link.download = kind === 'word' ? 'group-letter-of-intent-and-endorsement.docx' : 'signed-letter-of-intent-and-endorsement.pdf'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(file), 1000)
    })
  }

  return <main className="faculty-page">
    <section className="panel faculty-panel">
      <div className="faculty-actions"><h1>Documents to Sign</h1>
        <button className="outline-button" type="button" disabled={busy || loading} onClick={() => setRefresh(value => value + 1)}>Refresh</button>
      </div>
      {error && <p className="faculty-alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading letters…</p>}
      {identifier ? <Link to=".">Back to documents</Link> : !loading && !items.length && !error && <p>No letters assigned to you yet.</p>}
      {!identifier && items.length > 0 && <ul className="faculty-list">
        {items.map(letter => <li key={letter.id}>
          <div><strong>{letter.company_name}</strong><span>{status(letter)} · AY {letter.academic_year}, Semester {letter.semester}</span></div>
          <Link className="outline-button" to={'?letter=' + encodeURIComponent(letter.id)}>View timeline</Link>
        </li>)}
      </ul>}
      {!identifier && (page > 0 || total > pageSize) && <nav className="faculty-actions" aria-label="Pages">
        <button className="outline-button" type="button" disabled={page === 0 || loading} onClick={() => setPage(value => value - 1)}>Previous</button>
        <span>Page {page + 1}</span>
        <button className="outline-button" type="button" disabled={loading || (page + 1) * pageSize >= total} onClick={() => setPage(value => value + 1)}>Next</button>
      </nav>}
    </section>
    {selected && <section className="panel faculty-panel">
      <h2>{selected.company_name}</h2>
      <p><strong>{selected.forwarded_count === selected.students.length ? 'Forwarded to company' : status(selected)}</strong></p>
      <p>Generated {date(selected.created_at)} · Philippine time</p>
      <ol className="faculty-timeline" aria-label="Signature timeline">
        {selected.steps.map(step => <li key={step.role} data-signed={!!step.signed_at}
          aria-current={step.role === selected.next_role ? 'step' : undefined}>
          <strong>{step.label} · {step.name}</strong>
          <span>{step.signed_at ? 'Signed ' + date(step.signed_at) : selected.voided_at ? 'Closed' :
            step.role === selected.next_role ? 'Awaiting signature' : 'Upcoming'}</span>
        </li>)}
        {selected.uploaded_at && <li data-signed="true"><strong>Signed PDF uploaded</strong><span>{date(selected.uploaded_at)}</span></li>}
        {selected.last_forwarded_at && <li data-signed="true"><strong>Forwarded to company · {selected.forwarded_count} of {selected.students.length} students</strong><span>{date(selected.last_forwarded_at)}</span></li>}
        {selected.voided_at && <li><strong>Voided</strong><span>{date(selected.voided_at)}</span></li>}
      </ol>
      <details><summary>Students included ({selected.students.length})</summary>
        <ul>{selected.students.map(student => <li key={student.number}>{student.name} · {student.number}</li>)}</ul>
      </details>
      <div className="faculty-actions">
        <button className="outline-button" type="button" disabled={busy} onClick={() => void download('word')}>Download Word letter</button>
        {selected.signed_file && <button className="outline-button" type="button" disabled={busy} onClick={() => void download('signed')}>Download signed PDF</button>}
        {selected.can_sign && <button className="primary-button" type="button" disabled={busy || loading} onClick={() => {
          if (window.confirm('Confirm that you personally signed the paper letter.')) {
            void act(() => apiRequest(url + '/sign', { method: 'POST', body: JSON.stringify({ role: selected.next_role }) }), 'Paper signature recorded.')
          }
        }}>Record my paper signature</button>}
        {selected.is_coordinator && !selected.voided_at && !selected.forwarded_count && <button className="outline-button" type="button" disabled={busy}
          onClick={() => {
            if (window.confirm('Void this letter? Its history will be kept.')) void act(() => apiRequest(url + '/void', { method: 'POST' }), 'Letter voided.')
          }}>Void letter</button>}
      </div>
      {selected.is_coordinator && !selected.next_role && !selected.voided_at && !selected.signed_file &&
        <form className="faculty-form" onSubmit={event => {
          event.preventDefault()
          const form = event.currentTarget
          const body = new FormData(form)
          void act(async () => { await apiRequest(url + '/signed', { method: 'POST', body }); form.reset() }, 'Signed PDF uploaded.')
        }}>
          <label>Signed PDF<input name="file" type="file" accept=".pdf,application/pdf" required disabled={busy} /></label>
          <button className="primary-button" disabled={busy || loading}>Upload signed PDF</button>
        </form>}
    </section>}
  </main>
}
