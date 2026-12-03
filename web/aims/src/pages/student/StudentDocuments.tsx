import { deadlineDate, deadlineStatus, type DocumentDeadline } from '../../services/documentDeadlines'
import { documentLabel, uploadFileError } from '../../services/applicationFlow'
import { LocalFilePreview } from './LocalFilePreview'
import { DocumentUploadDialog } from './DocumentUploadDialog'
import './student-flow.css'
import { StudentDocumentFeedback } from '../../components/StudentDocumentFeedback'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { useEffect, useRef, useState } from 'react'
import { FormDialog } from '../../components/FormDialog'
import { useSearchParams } from 'react-router-dom'
import { downloadForm, formTypes, type PublishedForm } from '../../services/documentTemplateService'
import { filePath, studentApi, studentWrite, SubmissionUnconfirmedError, type StudentDocument, type StudentFeedback } from '../../services/studentService'
import { Empty, FilePreview, Heading, Loading, Notice, StudentLink, Term } from './StudentUI'
import { human, useStudentAction, useStudentLoad, type DocumentUploadOutcome } from './studentHooks'

const studentDocumentType = (type: string) => type === 'orientation' ? 'Orientation Certificate' : formTypes[type as keyof typeof formTypes] ?? human(type)

const documentGroups = [
  { title: 'Application', types: ['resume', 'application_letter'] },
  { title: 'Pre-deployment', types: ['orientation', 'waiver', 'medical_certificate', 'internship_plan', 'internship_contract'] },
  { title: 'Placement and completion records', types: ['endorsement_letter', 'acceptance_letter', 'certificate_of_completion'] },
] as const;
const groupFor = (type: string) => documentGroups.find(group => group.types.some(value => value === type))?.title || 'Other documents';

const uploadGroups = [
  ...documentGroups.slice(0, 2),
  { title: 'Other documents', types: ['requirements'] },
]
type DraftUpload = { file: File; type: string }
type UploadReport = { name: string; status: string }
type PendingUploads = Partial<Record<string, { id: string; filename: string | null }>>

const standardUploads = new Set<string>(uploadGroups.flatMap(group => [...group.types]))

export function StudentDocuments({ email }: { email: string }) {
  const [params] = useSearchParams()
  const requestedType = params.get('type')
  const legacyEndorsement = requestedType === 'endorsement_letter'
  const canUpload = (value: string) => standardUploads.has(value) || (legacyEndorsement && value === 'endorsement_letter')
  const state = useStudentLoad(() => studentApi<StudentDocument[]>('/documents/'))
  const pending = useStudentLoad(() => studentApi<PendingUploads>('/documents/pending-uploads'), [state.data])
  const deadlines = useStudentLoad(() => studentApi<{ items: DocumentDeadline[] }>('/document-deadlines/my'), [state.data])
  const [queued, setQueued] = useState<DraftUpload[]>([])
  const [report, setReport] = useState<UploadReport[]>([])
  const [outcome, setOutcome] = useState<DocumentUploadOutcome | null>(null)
  const [uploadOpen, setUploadOpen] = useState(() => !!requestedType && canUpload(requestedType))
  const action = useStudentAction(state.refresh, result => {
    setOutcome(result)
    if (result.status !== 'rejected') {
      setFile(null); setSuggestion(''); ++identifyRequest.current
      if (input.current) input.current.value = ''
    }
  })
  const [type, setType] = useState(requestedType && canUpload(requestedType) ? requestedType : 'resume'), [suggestion, setSuggestion] = useState(''), [identifying, setIdentifying] = useState(false)
  const [file, setFile] = useState<File | null>(null), [localPreview, setLocalPreview] = useState(false)
  const pendingFile = pending.data?.[type]
  const typeQueued = queued.some(item => item.type === type)
  const contractFileInvalid = type === 'internship_contract' && !!file && !/\.pdf$/i.test(file.name)
  const fileTypeBlocked = Boolean(pendingFile || typeQueued || contractFileInvalid)
  const queuedBlocked = queued.some(item => Boolean(pending.data?.[item.type]))
  const input = useRef<HTMLInputElement>(null), typeLocked = useRef(params.has('type'))
  const [preview, setPreview] = useState<Pick<StudentDocument, 'id' | 'type' | 'original_filename'> | null>(null), [showHidden, setShowHidden] = useState(false)
  const key = `aims-hidden-documents:${email.toLowerCase()}`
  const [hidden, setHidden] = useState<string[]>(() => { try { const value: unknown = JSON.parse(localStorage.getItem(key) || '[]'); return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [] } catch { return [] } })
  const identifyRequest = useRef(0)
  const lastRequestedType = useRef(requestedType)
  useEffect(() => {
    if (lastRequestedType.current === requestedType) return
    lastRequestedType.current = requestedType
    if (requestedType && (standardUploads.has(requestedType) || requestedType === 'endorsement_letter')) {
      typeLocked.current = true
      setType(requestedType)
      setUploadOpen(true)
    }
  }, [requestedType])

  function openUpload(documentType?: string) {
    if (documentType) { typeLocked.current = true; setType(documentType) }
    action.setError('')
    pending.refresh()
    setUploadOpen(true)
  }

  function closeUpload() {
    setUploadOpen(false)
    if (action.retrySubmission) return
    ++identifyRequest.current
    setIdentifying(false)
    setQueued([])
    setReport([])
    setFile(null)
    setSuggestion('')
    action.setError('')
  }
  function hide(id: string, value: boolean) { const next = value ? [...new Set([...hidden, id])] : hidden.filter(item => item !== id); setHidden(next); localStorage.setItem(key, JSON.stringify(next)) }
  async function choose(next?: File) {
    if (!next) return
    const invalid = uploadFileError(next)
    if (invalid) { action.setError(invalid); if (input.current) input.current.value = ''; return }
    const request = ++identifyRequest.current
    setFile(next); setSuggestion(''); setIdentifying(true); action.setError('')
    try {
      const body = new FormData(); body.set('file', next)
      const result = await studentApi<{ suggested_type: string | null }>('/documents/identify', { method: 'POST', body, signal: AbortSignal.timeout(35000) })
      if (request === identifyRequest.current) {
        const suggested = Object.entries(formTypes).find(([key]) => key === result.suggested_type)?.[1]
        if (suggested && result.suggested_type && canUpload(result.suggested_type)) { if (!typeLocked.current) setType(result.suggested_type!); setSuggestion(`Suggested type: ${suggested}.`) }
        else setSuggestion('Select the document type below.')
      }
    } catch { if (request === identifyRequest.current) setSuggestion('Select the document type to continue.') }
    finally { if (request === identifyRequest.current) setIdentifying(false) }
  }
  function addAnother() {
    if (!file || !canUpload(type) || identifying || action.busy || fileTypeBlocked) return
    setQueued(current => [...current, { file, type }])
    setFile(null)
    setSuggestion('')
    if (input.current) input.current.value = ''
  }

  async function send(item: DraftUpload) {
    const body = new FormData()
    body.set('file', item.file)
    body.set('document_type', item.type)
    try {
      return await studentWrite<{ status: string; student_feedback?: StudentFeedback }>('/documents/upload', body)
    } catch (error) {
      pending.refresh()
      throw error
    }
  }

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (identifying || action.busy || pending.loading || queuedBlocked || (file && (!canUpload(type) || fileTypeBlocked))) return
    const items = file ? [...queued, { file, type }] : queued
    if (!items.length) return
    if (items.length === 1 && !queued.length) {
      await action.run(() => send(items[0]), 'Upload saved. Check its status below.', 'documents')
      return
    }

    setQueued(items)
    setFile(null)
    setSuggestion('')
    setReport([])
    if (input.current) input.current.value = ''

    let index = 0
    async function drain(retry?: () => Promise<unknown>): Promise<void> {
      for (; index < items.length; index++) {
        const item = items[index]
        let response: Awaited<ReturnType<typeof send>>
        try { response = retry ? await retry() as Awaited<ReturnType<typeof send>> : await send(item) }
        catch (error) {
          if (error instanceof SubmissionUnconfirmedError) throw new SubmissionUnconfirmedError(() => drain(error.retry))
          throw error
        }
        retry = undefined
        setReport(current => [...current, { name: item.file.name, status: response.student_feedback?.status_label || documentLabel(response.status) }])
        setQueued(current => current.slice(1))
      }
    }

    const complete = await action.run(() => drain(), 'Upload queue finished.', 'documents')
    if (!complete && index > 0) state.refresh()
  }
  const visible = (state.data ?? []).filter(doc => showHidden || !hidden.includes(doc.id))
  const groups = [...documentGroups.map(group => group.title), 'Other documents']
  return <><ActivityViewed categories={['documents']} revision={state.data?.map(doc => `${doc.id}:${doc.verification_status}:${doc.version_status}`).join('|')} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.filter(doc => showHidden || !hidden.includes(doc.id)).map(doc => doc.id) || []} />
    <Heading title="Your documents" description="Find your files by internship stage." /><Notice error={state.error || (!uploadOpen ? action.error : '')} message={action.message} retry={!uploadOpen ? action.retrySubmission : undefined} retrying={action.retrying} />
    {!!deadlines.data?.items.length && <section className="sw-card">
      <h2>Submission deadlines</h2>
      <ul className="sw-checklist">{deadlines.data.items.map(item => <li key={item.document_type}>
        <div><strong>{item.label}</strong><small>Due {deadlineDate(item.due_date)} · Philippine time</small></div>
        <span className={`sw-badge ${item.urgency === 'overdue' ? 'bad' : item.status === 'verified' ? 'good' : 'neutral'}`}>{deadlineStatus(item)}</span>
        {['missing', 'rejected', 'approval_revoked'].includes(item.status) && (item.document_type === 'acceptance_letter'
          ? <StudentLink to="pre-deployment">Open Acceptance Letter</StudentLink>
          : <button type="button" disabled={action.busy || identifying} onClick={() => {
            openUpload(item.document_type)
          }}>Go to upload</button>)}
      </li>)}</ul>
    </section>}
    <section className="sw-card">
      <h2>Placement and completion documents</h2>
      <div className="sw-two-col">
        <div><h3>Application</h3><p>Your coordinator prepares the signed placement letter. Upload the Acceptance Letter in Applications if the company sends it to you directly.</p><StudentLink to="applications">View application documents and status</StudentLink></div>
        <div><h3>Completion</h3><p>Upload the certificate your company issued after requesting completion.</p><StudentLink to="completion">Open completion and certificate upload</StudentLink></div>
      </div>
    </section>
    {uploadOpen && <FormDialog title="Upload a document" busy={action.retrying} close={closeUpload}>
    <Notice error={action.error} message={action.message} retry={action.retrySubmission} retrying={action.retrying} />
    <form className="sw-form" onSubmit={event => void upload(event)}>
      <label>Document type<select aria-label="Document type" value={type} onChange={e => { typeLocked.current = true; setType(e.target.value) }} disabled={action.busy}>{uploadGroups.map(group => <optgroup key={group.title} label={group.title}>{group.types.map(value => <option key={value} value={value}>{studentDocumentType(value)}</option>)}</optgroup>)}{legacyEndorsement && <option value="endorsement_letter">Endorsement Letter (earlier application)</option>}</select></label>
      {pendingFile && <div className="sw-notice" role="status"><strong>{pendingFile.filename || studentDocumentType(type)}</strong><p>Your document is awaiting review. You can upload a new copy if it’s returned.</p><button type="button" onClick={() => setPreview({ id: pendingFile.id, original_filename: pendingFile.filename || undefined, type })}>View submitted document</button> <button type="button" onClick={pending.refresh}>Refresh status</button></div>}
      {pending.error && <div><p role="status">Could not check pending uploads. AIMS will check when you submit.</p><button type="button" onClick={pending.refresh}>Refresh status</button></div>}
      {file && typeQueued && <p role="status">You already added this document type. Choose a different type or remove the queued file.</p>}
      <input ref={input} className="student-file-input" type="file" aria-label="Choose document file" accept={type === 'internship_contract' ? '.pdf' : '.pdf,.jpg,.jpeg,.png'} disabled={action.busy || Boolean(pendingFile)} onChange={e => void choose(e.target.files?.[0])} />
      <p className="student-upload-hint">{type === 'internship_contract' ? 'Signed PDF' : 'PDF, JPG or PNG'} · Up to 10 MB</p>
      {contractFileInvalid && <p role="alert">Choose a signed PDF for the Internship Contract.</p>}
      {file && <div className="student-upload-file"><strong>{file.name}</strong><span>{(file.size / 1024 / 1024).toFixed(2)} MB</span><div className="sw-actions"><button type="button" disabled={action.busy} onClick={() => setLocalPreview(true)}>View</button><button type="button" disabled={action.busy || Boolean(pendingFile)} onClick={() => input.current?.click()}>Change</button></div></div>}
      {identifying && <p role="status">Checking document type…</p>}{!identifying && suggestion && <p role="status" className="student-upload-hint">{suggestion}</p>}
      {queued.length > 0 && <ul aria-label="Documents ready to upload">{queued.map((item, index) => <li key={index}>
        {item.file.name} · {studentDocumentType(item.type)}{pending.data?.[item.type] && ' · Awaiting review'} <button type="button" disabled={action.busy} onClick={() => setQueued(current => current.filter((_, position) => index !== position))}>Remove</button>
      </li>)}</ul>}
      {report.length > 0 && <ul aria-label="Upload results">{report.map((item, index) => <li key={index}>{item.name} · {item.status}</li>)}</ul>}
      <button type="button" className="outline-button" disabled={action.busy || identifying || Boolean(pendingFile) || (!!file && (!canUpload(type) || fileTypeBlocked))} onClick={() => { if (file) addAnother(); input.current?.click() }}>Upload another document</button>
      <button className="primary-button" disabled={action.busy || identifying || pending.loading || queuedBlocked || (!!file && fileTypeBlocked) || (!file && !queued.length)}>{action.retrying ? 'Uploading…' : 'Upload document'}</button>
      {!file && !queued.length && <p className="student-form-reason">Choose a file to upload.</p>}
    </form><details className="student-upload-help"><summary>Document review & replacements</summary><p><strong>Pending review:</strong> wait for your coordinator.</p><p><strong>Current approved:</strong> the active file for this requirement.</p><p><strong>Pending replacement:</strong> your approved file stays active.</p><p><strong>Rejected:</strong> read the feedback and upload a corrected copy.</p><p>Submitted applications keep their original attachments.</p><p>Text checks do not authenticate signatures.</p></details></FormDialog>}
    <section className="sw-card"><div className="sw-section-head"><h2>Your uploads</h2><button className="primary-button" disabled={action.busy} onClick={() => openUpload()}>Upload document</button><label className="sw-inline"><input type="checkbox" checked={showHidden} onChange={e => setShowHidden(e.target.checked)} />Show hidden ({hidden.length})</label><button disabled={state.loading || action.busy} onClick={state.refresh}>Refresh</button></div>
      {state.loading ? <Loading /> : !visible.length ? <Empty>No documents in this view.</Empty> : groups.map(group => { const records = visible.filter(doc => groupFor(doc.type) === group); return records.length > 0 && <section key={group} className="student-document-group"><h3>{group}</h3>{records.map(doc => <article className="sw-document" key={doc.id}><div><h3>{studentDocumentType(doc.type)}</h3><p>{doc.original_filename || doc.description || 'Uploaded document'}</p><Term year={doc.academic_year} semester={doc.semester} /><div><span className={`sw-badge ${doc.is_current_approved ? 'good' : doc.verification_status === 'rejected' ? 'bad' : 'neutral'}`}>{documentLabel(doc.verification_status, doc.version_status, doc.is_current_approved)}</span>{hidden.includes(doc.id) && <span className="sw-badge">Hidden</span>}</div><StudentDocumentFeedback value={doc.student_feedback} />{doc.review_notes && doc.review_notes !== doc.student_feedback?.reason && <details className="student-upload-help"><summary>Reviewer feedback</summary><p>{doc.review_notes}</p></details>}</div><details className="sw-menu"><summary aria-label={`Options for ${studentDocumentType(doc.type)}`}>•••</summary><div><button disabled={action.busy} onClick={() => setPreview(doc)}>View / download</button><button onClick={() => hide(doc.id, !hidden.includes(doc.id))}>{hidden.includes(doc.id) ? 'Show in list' : 'Hide from list'}</button><button className="sw-danger" disabled={action.busy} onClick={() => { if (window.confirm('Delete this upload? Approved or referenced files are protected.')) void action.run(() => studentWrite(`/documents/${filePath(doc.id)}`, undefined, 'DELETE'), 'Document deleted.') }}>Delete upload</button></div></details></article>)}</section> })}
    </section>{outcome && <DocumentUploadDialog outcome={outcome} onClose={() => setOutcome(null)} />}{localPreview && file && <LocalFilePreview file={file} close={() => setLocalPreview(false)} />}{preview && <FilePreview path={`/documents/${filePath(preview.id)}/image`} name={preview.original_filename || `${preview.type}.pdf`} close={() => setPreview(null)} />}</>
}

export function StudentForms() {
  const state = useStudentLoad(() => studentApi<{ academic_year: string; semester: string; assignment_status: string; items: PublishedForm[] }>('/document-templates/my'))
  const action = useStudentAction()
  return <><ActivityViewed categories={['forms']} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.items.map(form => form.id) || []} /><Heading title="Approved CITC forms" description="Download the coordinator-published version and follow its instructions and deadline." /><Notice error={state.error || action.error} message={action.message} />{state.loading && <Loading />}{state.data && <><Term year={state.data.academic_year} semester={state.data.semester} />{state.data.assignment_status !== 'ready' && <p className="sw-notice">Forms depend on your current coordinator assignment: {human(state.data.assignment_status)}.</p>}<div className="sw-two-col">{state.data.items.map(form => <article className="sw-card" key={form.id}><p className="sw-eyebrow">{studentDocumentType(form.document_type)} · Version {form.version}</p><h2>{form.title}</h2><p className="sw-preserve">{form.instructions}</p><p>Approval reference: {form.approval_reference}</p><p>Deadline: {form.deadline ? new Date(form.deadline).toLocaleString() : 'No deadline specified'}</p><p>{form.original_filename}</p><button className="primary-button" disabled={action.busy} onClick={() => void action.run(() => downloadForm(form), 'Download ready.')}>Download approved form</button></article>)}</div>{!state.data.items.length && <Empty>No forms have been published for your assignment and term.</Empty>}</>}</>
}
