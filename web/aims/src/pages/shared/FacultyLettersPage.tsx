import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest, apiRequestBlob } from '../../services/apiClient'
import { SignedPdfPreview } from './SignedPdfPreview'
import './faculty-letters.css'

const base = '/api/v1/faculty-letters'
const pageSize = 25
type SigningStep = { role: string; name: string; label: string; signed_at: string | null }
type Letter = {
  id: string; company_name: string; academic_year: string; semester: string; created_at: string
  is_coordinator: boolean; can_sign: boolean; signed_by_viewer?: boolean; next_role: string | null; voided_at: string | null
  signed_file: boolean; uploaded_at: string | null; steps: SigningStep[]
  signed_pdf_version?: string | null; signed_pdf_confirmed_at?: string | null; previous_signed_pdf_count?: number
}
type Detail = Letter & { students: { number: string; name: string }[]; forwarded_count: number; last_forwarded_at: string | null }

function date(value: string) {
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' }).format(new Date(value))
}

function roleLabel(step: SigningStep) {
  return step.role === 'department_head' ? 'Chairperson'
    : step.role === 'coordinator_department_head' ? 'Coordinator / Chairperson' : step.label
}

function status(letter: Letter) {
  if (letter.voided_at) return 'Voided'
  if (letter.signed_file) return letter.signed_pdf_confirmed_at ? 'Signed PDF confirmed' : 'Signed PDF awaiting confirmation'
  if (letter.can_sign) return 'Ready for your signature'
  if (!letter.next_role) return 'All signatures recorded'
  const next = letter.steps.find(step => step.role === letter.next_role)
  return next ? 'With ' + roleLabel(next) : 'Awaiting signature'
}

export function FacultyLettersPage({ embeddedLetterId, onLetterChange, collapsibleTimeline = false }: {
  embeddedLetterId?: string; onLetterChange?: () => void; collapsibleTimeline?: boolean
} = {}) {
  const [params] = useSearchParams()
  const identifier = embeddedLetterId ?? params.get('letter')
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<Letter[]>([])
  const [total, setTotal] = useState(0)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [previewVersion, setPreviewVersion] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const actionInFlight = useRef(false)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const url = identifier ? base + '/' + encodeURIComponent(identifier) : ''
  const selected = detail?.id === identifier ? detail : null
  const canEditCopy = selected?.is_coordinator && !selected.next_role && !selected.voided_at && !selected.forwarded_count
  const reviewNext = canEditCopy && selected?.signed_pdf_version && !selected.signed_pdf_confirmed_at
  const signaturesComplete = selected && !selected.voided_at && !selected.next_role && !selected.signed_file
  const actionsDisabled = busy || loading || !!loadError

  function reload() {
    setLoading(true)
    setRefresh(value => value + 1)
  }

  useEffect(() => {
    setPreviewVersion(null)
    setError('')
    setNotice('')
  }, [url])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    const options = { signal: controller.signal }
    const request = url
      ? apiRequest<Detail>(url, options).then(result => { if (!controller.signal.aborted) setDetail(result) })
      : apiRequest<{ items: Letter[]; total: number }>(base + '?offset=' + page * pageSize, options)
        .then(result => {
          if (controller.signal.aborted) return
          setItems(result.items)
          setTotal(result.total)
        })
    request.catch(cause => {
      if (!controller.signal.aborted) setLoadError(cause instanceof Error ? cause.message : 'Could not load documents.')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [url, page, refresh])

  async function act(operation: () => Promise<unknown>, success = '') {
    if (actionsDisabled || actionInFlight.current) return
    actionInFlight.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
      setNotice(success)
      if (success) {
        reload()
        onLetterChange?.()
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the letter.') }
    finally {
      actionInFlight.current = false
      setBusy(false)
    }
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

  const uploadForm = canEditCopy && selected && <form className="faculty-form" onSubmit={event => {
    event.preventDefault()
    const form = event.currentTarget
    const body = new FormData(form)
    void act(async () => { await apiRequest(url + '/signed', { method: 'POST', body }); form.reset() },
      selected.signed_file ? 'Signed PDF replaced. Preview the new copy.' : 'Signed PDF uploaded. Preview it before forwarding.')
  }}>
    <label>Signed PDF<input name="file" type="file" accept=".pdf,application/pdf" required disabled={actionsDisabled} /></label>
    <button className={selected.signed_file ? 'outline-button' : 'primary-button'} disabled={actionsDisabled}>
      {selected.signed_file ? 'Replace signed PDF' : 'Upload signed PDF'}
    </button>
  </form>

  const timeline = selected && <ol className="faculty-timeline faculty-signing-steps" aria-label="Signature timeline">
    {selected.steps.map(step => <li key={step.role} data-signed={!!step.signed_at}
      aria-current={step.role === selected.next_role ? 'step' : undefined}>
      <strong>{roleLabel(step)}</strong>
      <span>{step.name}</span>
      <small>{step.signed_at ? 'Signed ' + date(step.signed_at) : selected.voided_at ? 'Closed' :
        step.role === selected.next_role ? 'Awaiting signature' : 'Upcoming'}</small>
    </li>)}
  </ol>

  return <div className={embeddedLetterId ? 'faculty-page faculty-page--embedded' : 'faculty-page'}>
    {!embeddedLetterId && <section className="panel faculty-panel">
      <div className="faculty-actions"><h1>Documents to Sign</h1>
        <button className="outline-button" type="button" disabled={busy || loading} onClick={reload}>Refresh</button>
      </div>
      {loadError && <p className="faculty-alert" role="alert">{loadError} Refresh to try again.</p>}
      {error && <p className="faculty-alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading letters…</p>}
      {identifier ? <Link to=".">Back to documents</Link> : !loading && !items.length && !loadError && <p>No letters assigned to you yet.</p>}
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
    </section>}
    {embeddedLetterId && <>
      {loadError && <div className="faculty-actions">
        <p className="faculty-alert" role="alert">{loadError}</p>
        {!selected && <button className="outline-button" type="button" disabled={loading} onClick={reload}>Refresh letter</button>}
      </div>}
      {error && <p className="faculty-alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading letter timeline…</p>}
    </>}
    {selected && <section className="panel faculty-panel faculty-letter-detail">
      <header className="faculty-letter-header">
        <div>
          {!embeddedLetterId && <h2>{selected.company_name}</h2>}
          <span className="faculty-letter-status" role="status"
            data-state={selected.voided_at ? 'closed' : signaturesComplete || selected.signed_pdf_confirmed_at || selected.last_forwarded_at ? 'done' : 'pending'}>
            {selected.forwarded_count && selected.forwarded_count === selected.students.length ? 'Forwarded to company' : status(selected)}
          </span>
        </div>
        {embeddedLetterId && <button className="faculty-quiet-button" type="button" disabled={busy || loading}
          onClick={reload}>Refresh timeline</button>}
      </header>
      {(selected.can_sign || selected.signed_by_viewer || reviewNext) && <div className="faculty-actions faculty-letter-primary">
        {selected.can_sign && <button className="primary-button" type="button" disabled={actionsDisabled} onClick={() => {
          if (window.confirm('Confirm that you personally signed the paper letter.')) {
            void act(async () => {
              const signed = await apiRequest<Letter>(url + '/sign', { method: 'POST', body: JSON.stringify({ role: selected.next_role }) })
              setDetail(current => current?.id === signed.id ? { ...current, ...signed } : current)
            }, 'Paper signature recorded.')
          }
        }}>Done signing the letter</button>}
        {reviewNext && <button className="primary-button" type="button" disabled={actionsDisabled}
          onClick={() => setPreviewVersion(selected.signed_pdf_version ?? null)}>Preview signed PDF</button>}
        {!selected.can_sign && selected.signed_by_viewer && <button className="faculty-signed-button" type="button" disabled>
          {selected.next_role ? 'Done signing! Wait for other stakeholders to sign.' : 'Done signing!'}
        </button>}
      </div>}
      {collapsibleTimeline ? <details className="faculty-disclosure">
        <summary>Track Letter of Intent</summary>
        {timeline}
      </details> : timeline}
      {signaturesComplete && selected.is_coordinator && <p>Ready for pickup at the Dean’s Office.</p>}
      {canEditCopy && !selected.signed_file && uploadForm}
      {!embeddedLetterId && <details className="faculty-disclosure"><summary>Students included ({selected.students.length})</summary>
        <ul>{selected.students.map(student => <li key={student.number}>{student.name} · {student.number}</li>)}</ul>
      </details>}
      <details className="faculty-disclosure">
        <summary>Letter files</summary>
        <div className="faculty-actions">
          <button className="outline-button" type="button" disabled={actionsDisabled} onClick={() => void download('word')}>Download Word letter</button>
          {selected.signed_pdf_version && !reviewNext && <button className="outline-button" type="button" disabled={actionsDisabled}
            onClick={() => setPreviewVersion(selected.signed_pdf_version ?? null)}>Preview signed PDF</button>}
          {selected.signed_file && <button className="outline-button" type="button" disabled={actionsDisabled}
            onClick={() => void download('signed')}>Download signed PDF</button>}
        </div>
        {selected.signed_file && uploadForm}
      </details>
      <details className="faculty-disclosure">
        <summary>Letter history</summary>
        <ul className="faculty-letter-history">
          <li><strong>Generated</strong><span>{date(selected.created_at)}</span></li>
          {selected.uploaded_at && <li><strong>Signed PDF uploaded</strong><span>{date(selected.uploaded_at)}</span></li>}
          {selected.signed_pdf_confirmed_at && <li><strong>Signed PDF confirmed</strong><span>{date(selected.signed_pdf_confirmed_at)}</span></li>}
          {!!selected.previous_signed_pdf_count && <li><strong>Previous uploads retained</strong><span>{selected.previous_signed_pdf_count}</span></li>}
          {selected.last_forwarded_at && <li><strong>Forwarded · {selected.forwarded_count} of {selected.students.length} students</strong><span>{date(selected.last_forwarded_at)}</span></li>}
          {selected.voided_at && <li><strong>Voided</strong><span>{date(selected.voided_at)}</span></li>}
        </ul>
        {selected.is_coordinator && !selected.voided_at && !selected.forwarded_count && <button className="outline-button" type="button" disabled={actionsDisabled}
          onClick={() => {
            if (window.confirm('Void this letter? Its history will be kept.')) void act(() => apiRequest(url + '/void', { method: 'POST' }), 'Letter voided.')
          }}>Void letter</button>}
      </details>
      {previewVersion && previewVersion === selected.signed_pdf_version && <SignedPdfPreview key={previewVersion}
        signedPath={url + '/signed'} version={previewVersion}
        company={selected.company_name} students={selected.students} busy={actionsDisabled}
        onClose={() => setPreviewVersion(null)}
        onConfirm={canEditCopy && !selected.signed_pdf_confirmed_at ? () => void act(
          () => apiRequest(url + '/signed/confirm', { method: 'POST', body: JSON.stringify({ version: previewVersion }) }),
          'Signed PDF confirmed. It can now be forwarded from Applications.',
        ) : undefined} />}
    </section>}
  </div>
}
