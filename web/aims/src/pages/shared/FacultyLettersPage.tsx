import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { apiRequest, apiRequestBlob } from '../../services/apiClient'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { SignedPdfPreview } from './SignedPdfPreview'
import './faculty-letters.css'
import './faculty-letter-preview.css'

const base = '/api/v1/faculty-letters'
const pageSize = 25
type SigningStep = { role: string; name: string; label: string; signed_at: string | null }
type Letter = {
  id: string; company_name: string; academic_year: string; semester: string; created_at: string
  is_coordinator: boolean; can_sign: boolean; signed_by_viewer?: boolean; next_role: string | null; voided_at: string | null
  signed_file: boolean; uploaded_at: string | null; steps: SigningStep[]
  signed_pdf_version?: string | null; signed_pdf_confirmed_at?: string | null; previous_signed_pdf_count?: number
}
type SigningCoordinator = { id: string; name: string; awaiting: number; signed: number }
type SigningOverview = { items: SigningCoordinator[]; awaiting: number; signed: number }
type PreviewBlock = { text: string } | { rows: string[][] }
type Detail = Letter & { coordinator_id?: string; coordinator_name?: string; students: { number: string; name: string }[]; forwarded_count: number; awaiting_company_decision_count?: number; last_forwarded_at: string | null }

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

export function FacultyLettersPage({ embeddedLetterId, onLetterChange, collapsibleTimeline = false, showSigningTotals = false }: {
  embeddedLetterId?: string; onLetterChange?: () => void; collapsibleTimeline?: boolean; showSigningTotals?: boolean
} = {}) {
  const [params] = useSearchParams()
  const identifier = embeddedLetterId ?? params.get('letter')
  const coordinatorId = params.get('coordinator')
  const documentType = params.get('type') === 'intent'
  const groupPath = coordinatorId ? '?' + new URLSearchParams({ coordinator: coordinatorId }) : '.'
  const [overview, setOverview] = useState<SigningOverview | null>(null)
  const [page, setPage] = useState(0)
  const [items, setItems] = useState<Letter[]>([])
  const [total, setTotal] = useState(0)
  const [preview, setPreview] = useState<{ id: string; blocks?: PreviewBlock[]; error?: string } | null>(null)
  const [previewAttempt, setPreviewAttempt] = useState(0)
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
  const coordinator = overview?.items.find(group => group.id === coordinatorId)
  const backCoordinator = coordinatorId || selected?.coordinator_id
  const backToLetters = backCoordinator ? '?' + new URLSearchParams({ coordinator: backCoordinator, type: 'intent' }) : '.'
  const activeCoordinators = overview?.items.filter(group => group.awaiting > 0) ?? []
  const canEditCopy = !!embeddedLetterId && selected?.is_coordinator && !selected.next_role && !selected.voided_at && !selected.forwarded_count
  const signaturesComplete = selected && !selected.voided_at && !selected.next_role && !selected.signed_file
  const canForward = !!embeddedLetterId && !!selected?.is_coordinator && !!selected.signed_pdf_version
    && !selected.voided_at && !selected.next_role && selected.forwarded_count < selected.students.length
  const allForwarded = !!selected?.forwarded_count && selected.forwarded_count === selected.students.length
  const previewOpen = !!previewVersion && previewVersion === selected?.signed_pdf_version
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
      : !coordinatorId || !documentType
        ? apiRequest<SigningOverview>(base + '/coordinators', options).then(result => { if (!controller.signal.aborted) setOverview(result) })
        : apiRequest<{ items: Letter[]; total: number }>(base + '?' + new URLSearchParams({ coordinator_id: coordinatorId, offset: String(page * pageSize) }), options)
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
  }, [url, coordinatorId, documentType, page, refresh])

  useEffect(() => {
    if (!identifier || embeddedLetterId) return
    const controller = new AbortController()
    setPreview(null)
    void apiRequest<{ blocks: PreviewBlock[] }>(url + '/preview', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setPreview({ id: identifier, blocks: value.blocks }) })
      .catch(error => { if (!controller.signal.aborted) setPreview({ id: identifier, error: error instanceof Error ? error.message : 'Could not load the preview.' }) })
    return () => controller.abort()
  }, [identifier, embeddedLetterId, url, previewAttempt])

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

  function openSignedPreview(version: string) {
    setError('')
    setPreviewVersion(version)
  }

  function confirmAndSend(version: string) {
    return act(async () => {
      await apiRequest(url + '/signed/confirm-and-forward', { method: 'POST', body: JSON.stringify({ version }) })
      setPreviewVersion(null)
    }, 'Letter of Intent sent to the company.')
  }

  const uploadForm = canEditCopy && selected && <form className="faculty-form" onSubmit={event => {
    event.preventDefault()
    const form = event.currentTarget
    const body = new FormData(form)
    void act(async () => {
      const uploaded = await apiRequest<Letter>(url + '/signed', { method: 'POST', body })
      setDetail(current => current?.id === uploaded.id ? { ...current, ...uploaded } : current)
      if (uploaded.signed_pdf_version) openSignedPreview(uploaded.signed_pdf_version)
      form.reset()
    }, 'Signed PDF uploaded.')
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
    {selected && <ActivityViewed categories={['signing']} recordIds={[selected.id]}
      ready={!loading && !loadError} revision={selected.next_role ?? 'complete'} />}
    {!embeddedLetterId && <section className="panel faculty-panel">
      <div className="faculty-actions"><h1>Documents to Sign</h1>
        <button className="outline-button" type="button" disabled={busy || loading} onClick={reload}>Refresh</button>
      </div>
      {loadError && <p className="faculty-alert" role="alert">{loadError} Refresh to try again.</p>}
      {error && <p className="faculty-alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading letters…</p>}
      {identifier ? <Link to={backToLetters}>Back to letters</Link> : coordinatorId &&
        <Link to={documentType ? groupPath : '.'} onClick={() => setPage(0)}>{documentType ? 'Back to document types' : 'Back to coordinators'}</Link>}
      {!identifier && !coordinatorId && overview && <>
        {showSigningTotals && <dl className="faculty-signing-totals">
          <div><dt>Awaiting your signature</dt><dd>{overview.awaiting}</dd></div>
          <div><dt>Signed by you</dt><dd>{overview.signed}</dd></div>
        </dl>}
        <h2>Coordinators</h2>
        {activeCoordinators.length ? <ul className="faculty-list">
          {activeCoordinators.map(group => <li key={group.id}>
            <div><strong>{group.name}</strong><span>{group.awaiting} awaiting your signature · {group.signed} signed</span></div>
            <Link className="outline-button" to={'?' + new URLSearchParams({ coordinator: group.id })} onClick={() => setPage(0)}
              aria-label={'View document types from ' + group.name}>View document types</Link>
          </li>)}
        </ul> : <p>No letters are awaiting your signature.</p>}
      </>}
      {!identifier && coordinatorId && !documentType && coordinator && <>
        <h2>{coordinator.name}</h2>
        <ul className="faculty-list"><li>
          <div><strong>Letter of Intent &amp; Endorsement</strong><span>{coordinator.awaiting} awaiting your signature</span></div>
          <Link className="outline-button" to={'?' + new URLSearchParams({ coordinator: coordinatorId, type: 'intent' })} onClick={() => setPage(0)}>View documents</Link>
        </li></ul>
      </>}
      {!identifier && coordinatorId && documentType && <>
        {coordinator && <p>Coordinator {coordinator.name}</p>}
        <h2>Letter of Intent &amp; Endorsement</h2>
      </>}
      {!identifier && coordinatorId && documentType && !loading && !items.length && !loadError && <p>No letters from this coordinator.</p>}
      {!identifier && coordinatorId && documentType && items.length > 0 && <ul className="faculty-list">
        {items.map(letter => <li key={letter.id}>
          <div><strong>{letter.company_name}</strong><span>{status(letter)} · AY {letter.academic_year}, Semester {letter.semester}</span></div>
          <Link className="outline-button" to={'?' + new URLSearchParams({ coordinator: coordinatorId, type: 'intent', letter: letter.id })}>View document</Link>
        </li>)}
      </ul>}
      {!identifier && coordinatorId && documentType && (page > 0 || total > pageSize) && <nav className="faculty-actions" aria-label="Pages">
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
      {error && !(previewOpen && canForward) && <p className="faculty-alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">Loading letter…</p>}
    </>}
    {selected && <section className="panel faculty-panel faculty-letter-detail">
      <header className="faculty-letter-header">
        <div>
          {!embeddedLetterId && <><h2>{selected.company_name}</h2>{selected.coordinator_name && <p>Coordinator {selected.coordinator_name}</p>}</>}
          <span className="faculty-letter-status" role="status"
            data-state={selected.voided_at ? 'closed' : signaturesComplete || selected.signed_pdf_confirmed_at || selected.last_forwarded_at ? 'done' : 'pending'}>
            {allForwarded
              ? (selected.awaiting_company_decision_count ?? selected.forwarded_count) > 0 ? 'Waiting for company decision' : 'Forwarded to company'
              : status(selected)}
          </span>
        </div>
        {embeddedLetterId && <button className="faculty-quiet-button" type="button" disabled={busy || loading}
          onClick={reload}>Refresh timeline</button>}
      </header>
      {(!embeddedLetterId || selected.can_sign || (selected.signed_by_viewer && selected.next_role) || (canForward && !previewOpen)) && <div className="faculty-actions faculty-letter-primary">
        {!embeddedLetterId && <button className="outline-button" type="button" disabled={actionsDisabled} onClick={() => void download('word')}>Download Word letter</button>}
        {selected.can_sign && <button className="primary-button" type="button" disabled={actionsDisabled} onClick={() => {
          if (window.confirm('Confirm that you personally signed the paper letter.')) {
            void act(async () => {
              const signed = await apiRequest<Letter>(url + '/sign', { method: 'POST', body: JSON.stringify({ role: selected.next_role }) })
              setDetail(current => current?.id === signed.id ? { ...current, ...signed } : current)
            }, 'Paper signature recorded.')
          }
        }}>Done signing the letter</button>}
        {canForward && !previewOpen && selected.signed_pdf_version && <button className="primary-button" type="button" disabled={actionsDisabled}
          onClick={() => openSignedPreview(selected.signed_pdf_version!)}>Review &amp; send</button>}
        {!selected.can_sign && selected.signed_by_viewer && (!embeddedLetterId || selected.next_role) && <button className="faculty-signed-button" type="button" disabled>
          Done signing!
        </button>}
      </div>}
      {embeddedLetterId && collapsibleTimeline && <details className="faculty-disclosure">
        <summary>{selected.students.length} {selected.students.length === 1 ? 'student' : 'students'}</summary>
        <ul>{selected.students.map(student => <li key={student.number}>{student.name} · {student.number}</li>)}</ul>
      </details>}
      {!embeddedLetterId && <section className="faculty-doc-preview" aria-label="Document preview">
        <h3>Document preview</h3>
        {preview?.id !== identifier ? <p role="status">Loading preview…</p> : preview?.error ? <>
          <p role="alert">{preview.error}</p><button type="button" className="outline-button" onClick={() => setPreviewAttempt(value => value + 1)}>Retry preview</button>
        </> : preview?.blocks?.map((block, index) => 'text' in block ? <p key={index}>{block.text}</p>
          : <div key={index} className="faculty-preview-table"><table><thead><tr>{block.rows[0]?.map((cell, col) => <th key={col} scope="col">{cell}</th>)}</tr></thead>
            <tbody>{block.rows.slice(1).map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, col) => <td key={col}>{cell}</td>)}</tr>)}</tbody></table></div>)}
      </section>}
      {signaturesComplete && selected.is_coordinator && <p>Ready for pickup at the Dean’s Office.</p>}
      {canEditCopy && !selected.signed_file && uploadForm}
      {previewOpen && previewVersion && <SignedPdfPreview key={previewVersion}
        signedPath={url + '/signed'} version={previewVersion}
        company={selected.company_name} students={selected.students} busy={actionsDisabled}
        onClose={() => setPreviewVersion(null)}
        onConfirm={canForward ? () => void confirmAndSend(previewVersion) : undefined}
        confirmLabel="Confirm & send to company" confirmError={error} />}
      {embeddedLetterId && (collapsibleTimeline ? <details className="faculty-disclosure">
        <summary>Track Letter of Intent</summary>
        {timeline}
      </details> : timeline)}
      {embeddedLetterId && <details className="faculty-disclosure">
        <summary>Letter files</summary>
        <div className="faculty-actions">
          <button className="outline-button" type="button" disabled={actionsDisabled} onClick={() => void download('word')}>Download Word letter</button>
          {selected.signed_pdf_version && !canForward && <button className="outline-button" type="button" disabled={actionsDisabled}
            onClick={() => openSignedPreview(selected.signed_pdf_version!)}>Preview signed PDF</button>}
          {selected.signed_file && <button className="outline-button" type="button" disabled={actionsDisabled}
            onClick={() => void download('signed')}>Download signed PDF</button>}
        </div>
        {selected.signed_file && uploadForm}
      </details>}
      <details className="faculty-disclosure">
        <summary>Letter history</summary>
        {!embeddedLetterId && timeline}
        <ul className="faculty-letter-history">
          <li><strong>Generated</strong><span>{date(selected.created_at)}</span></li>
          {selected.uploaded_at && <li><strong>Signed PDF uploaded</strong><span>{date(selected.uploaded_at)}</span></li>}
          {selected.signed_pdf_confirmed_at && <li><strong>Signed PDF confirmed</strong><span>{date(selected.signed_pdf_confirmed_at)}</span></li>}
          {!!selected.previous_signed_pdf_count && <li><strong>Previous uploads retained</strong><span>{selected.previous_signed_pdf_count}</span></li>}
          {selected.last_forwarded_at && <li><strong>Forwarded · {selected.forwarded_count} of {selected.students.length} students</strong><span>{date(selected.last_forwarded_at)}</span></li>}
          {selected.voided_at && <li><strong>Voided</strong><span>{date(selected.voided_at)}</span></li>}
        </ul>
        {embeddedLetterId && selected.is_coordinator && !selected.voided_at && !selected.forwarded_count && <button className="outline-button" type="button" disabled={actionsDisabled}
          onClick={() => {
            if (window.confirm('Void this letter? Its history will be kept.')) void act(() => apiRequest(url + '/void', { method: 'POST' }), 'Letter voided.')
          }}>Void letter</button>}
      </details>
    </section>}
  </div>
}
