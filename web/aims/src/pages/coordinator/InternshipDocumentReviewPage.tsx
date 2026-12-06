import { ActivityViewed } from '../../components/ActivityIndicators'
import { FormDialog } from '../../components/FormDialog'

import { useCallback, useEffect, useRef, useState } from 'react'

import {
  getCoordinatorPendingInternshipDocuments,
  getCoordinatorAllInternshipDocuments,
  getCoordinatorInternshipDocumentFile,
  reviewCoordinatorInternshipDocument,
  revokeCoordinatorInternshipDocument,
  type CoordinatorInternshipDocument,
} from '../../services/coordinatorService'

import { DocumentDeadlinePanel } from './DocumentDeadlinePanel'
import './document-verification.css'

type ReviewAction = 'verified' | 'rejected' | 'revoked'
type ViewMode = 'pending' | 'all'

type Preview = {
  url: string
  contentType: string
}

function displayDate(value: string | null | undefined): string {
  if (!value) return 'Not recorded'

  const date = new Date(value)

  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString()
}

function documentName(type: string): string {
  const labels: Record<string, string> = {
    resume: 'Resume / CV',
    application_letter: 'Application Letter',
    orientation: 'Orientation Certificate',
    waiver: 'Waiver',
    medical_certificate: 'Medical Certificate',
    internship_plan: 'Internship Plan',
    insurance: 'Insurance',
    endorsement_letter: 'Endorsement Letter',
    acceptance_letter: 'Acceptance Letter',
    certificate_of_completion: 'Certificate of Completion',
    requirements: 'Other',
    internship_contract: 'Internship Contract',
    internship_plan_contract: 'Internship Plan & Internship Contract',
  }

  return (
    labels[type] ??
    type.replaceAll('_', ' ')
  )
}

const wrongDocumentInstructions: Record<string, string> = {
  resume: 'Upload your current résumé or CV.',
  application_letter: 'Upload the letter you prepared to apply for an internship.',
  orientation: 'Upload your internship orientation certificate for the current academic year.',
  waiver: 'Upload your completed internship waiver or consent form.',
  medical_certificate: 'Upload the complete medical certificate from your healthcare provider.',
  internship_plan: 'Upload the plan that lists your proposed internship activities.',
  internship_contract: 'Upload the signed internship contract for your placement.',
  internship_plan_contract: 'Upload one signed PDF with the Internship Contract and Internship Plan (Annex A).',
  endorsement_letter: 'Upload the school-issued endorsement for this application.',
  acceptance_letter: 'Upload the company’s letter confirming your internship acceptance.',
  certificate_of_completion: 'Upload the certificate issued for your completed internship.',
}

const signedDocumentTypes = new Set([
  'waiver', 'medical_certificate', 'internship_contract', 'internship_plan_contract', 'endorsement_letter', 'acceptance_letter',
])

function rejectionReasons(type: string) {
  const name = documentName(type)
  const description = wrongDocumentInstructions[type] ? name : 'requested supporting document'
  const reasons = [
    { id: 'wrong-file', label: 'Wrong document', feedback: `This file does not match the selected document type. ${wrongDocumentInstructions[type] || 'Upload the supporting document requested by your coordinator.'}` },
    { id: 'unreadable', label: 'Unreadable file', feedback: `Some information is unreadable. Upload a clear copy of your ${description}.` },
    { id: 'incomplete', label: 'Missing pages or information', feedback: `Upload the complete ${description} with all pages and required information.` },
    { id: 'student-details', label: 'Student details do not match', feedback: 'The student details do not match your AIMS account. Upload your own document or contact your coordinator if your account details need correcting.' },
  ]
  if (signedDocumentTypes.has(type)) reasons.push({
    id: 'signature', label: 'Missing required signature',
    feedback: `A required signature is missing from your ${name}. Ask the signer to sign it, then upload the complete copy.`,
  })
  if (type === 'orientation') reasons.push({
    id: 'academic-year', label: 'Wrong academic year',
    feedback: 'This certificate is for a different academic year. Upload your internship orientation certificate for the current academic year.',
  })
  if (['internship_plan', 'internship_contract', 'internship_plan_contract', 'endorsement_letter', 'acceptance_letter', 'certificate_of_completion'].includes(type)) reasons.push({
    id: 'company', label: 'Wrong company',
    feedback: `This ${name} is for a different company. Upload the copy for your internship company.`,
  })
  return reasons
}

function statusName(status: string): string {
  switch (status) {
    case 'verified':
      return 'Verified'
    case 'rejected':
      return 'Rejected'
    default:
      return 'Pending review'
  }
}

function canReview(document: CoordinatorInternshipDocument) {
  if (document.type === 'insurance') return false
  return document.verification_status === 'pending' || (document.type === 'endorsement_letter' &&
    document.verification_status === 'verified' && !(document.reviewed_by && document.reviewed_at))
}

export function InternshipDocumentReviewPage() {
  const [documents, setDocuments] = useState<
    CoordinatorInternshipDocument[]
  >([])

  const [view, setView] = useState<ViewMode>('pending')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')

  const [preview, setPreview] = useState<Preview | null>(null)

  const [reviewDocument, setReviewDocument] = useState<CoordinatorInternshipDocument | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [reviewError, setReviewError] = useState('')
  const [notes, setNotes] = useState('')
  const [rejectionReason, setRejectionReason] = useState('')
  const saving = useRef(false)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const results =
        view === 'pending'
          ? await getCoordinatorPendingInternshipDocuments()
          : await getCoordinatorAllInternshipDocuments()

      setDocuments(results)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load internship documents.',
      )
    } finally {
      setLoading(false)
    }
  }, [view])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const previewId = reviewDocument?.id
  useEffect(() => {
    if (!previewId) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    void getCoordinatorInternshipDocumentFile(previewId, controller.signal).then(file => {
      if (controller.signal.aborted) { URL.revokeObjectURL(file.url); return }
      objectUrl = file.url
      setPreview(file)
    }).catch(error => {
      if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : 'Could not open the uploaded document.')
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [previewId, previewAttempt])

  const visible = documents.filter((document) => {
    const query = search.trim().toLowerCase()

    return (
      !query ||
      [
        document.student.name,
        document.student.student_id,
        document.original_filename,
        documentName(document.type),
        document.verification_status,
        document.version_label,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query)
    )
  })

  function openReview(document: CoordinatorInternshipDocument) {
    setNotes('')
    setRejectionReason('')
    setReviewError('')
    setPreviewError('')
    setPreview(null)
    setReviewDocument(document)
  }

  async function submitDecision(action: ReviewAction) {
    if (!reviewDocument || saving.current) return
    if (action === 'revoked' ? !reviewDocument.is_current_approved : !canReview(reviewDocument)) return
    const cleanNotes = action === 'verified' && rejectionReason ? '' : notes.trim()
    if (action === 'rejected' && /\{required (?:signature|dates|document)\}/.test(cleanNotes)) {
      setReviewError('Fill in the details in the review note before rejecting.')
      return
    }
    if (action !== 'verified' && !cleanNotes) {
      setReviewError('Enter a reason before ' + (action === 'revoked' ? 'revoking approval.' : 'rejecting this document.'))
      return
    }

    saving.current = true
    setBusy(true)
    setReviewError('')
    try {
      if (action === 'revoked') await revokeCoordinatorInternshipDocument(reviewDocument.id, cleanNotes)
      else await reviewCoordinatorInternshipDocument(reviewDocument.id, action, cleanNotes)
      const outcome = action === 'verified' ? 'approved' : action === 'revoked' ? 'approval revoked' : 'rejected'
      setNotice(`${documentName(reviewDocument.type)} for ${reviewDocument.student.name} ${outcome}.`)
      setReviewDocument(null)
      await refresh()
    } catch (error) {
      setReviewError(error instanceof Error ? error.message : 'Unable to save review decision.')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const mayDecide = !!reviewDocument && canReview(reviewDocument)
  const mayRevoke = !!reviewDocument?.is_current_approved
  const reasons = reviewDocument && mayDecide ? rejectionReasons(reviewDocument.type) : []

  return (
    <main className="co-page dv-page"><ActivityViewed categories={['documents']} ready={!loading && !error} recordIds={documents.filter(item => !search || JSON.stringify(item).toLowerCase().includes(search.toLowerCase())).map(item => item.id)} />
      <header className="dv-header">
        <div>
          <h1>Internship documents</h1>

          <p>
            Review internship documents submitted by your
            assigned students for the current academic term.
            {' '}Tesseract OCR extracts text and supports content checks; AIMS does not authenticate signatures. Endorsement letters require coordinator content review before applications can be forwarded to a company.
          </p>
        </div>

        <button
          type="button"
          className="dv-button"
          disabled={loading || busy}
          onClick={() => void refresh()}
        >
          {loading ? 'Refreshing…' : 'Refresh documents'}
        </button>
      </header>

      <DocumentDeadlinePanel />
      <div className="dv-stats">
        <strong>{documents.length}</strong>
        <span>
          {view === 'pending'
            ? 'Documents awaiting review'
            : 'Documents from assigned students'}
        </span>
      </div>

      {error && (
        <p className="dv-alert dv-error" role="alert">
          {error}
        </p>
      )}

      {notice && (
        <p className="dv-alert dv-success" role="status">
          {notice}
        </p>
      )}

      <section className="dv-panel">
        <div className="dv-toolbar">
          <div>
            <h2>Student documents</h2>

            <div className="dv-actions">
              <button
                type="button"
                className="dv-button"
                aria-pressed={view === 'pending'}
                disabled={busy}
                onClick={() => setView('pending')}
              >
                Pending
              </button>

              <button
                type="button"
                className="dv-button"
                aria-pressed={view === 'all'}
                disabled={busy}
                onClick={() => setView('all')}
              >
                All documents
              </button>
            </div>
          </div>

          <input
            type="search"
            aria-label="Search internship documents"
            placeholder="Search student or document…"
            value={search}
            onChange={(event) =>
              setSearch(event.target.value)
            }
          />
        </div>

        {loading ? (
          <p className="dv-empty">
            Loading documents…
          </p>
        ) : visible.length === 0 ? (
          <p className="dv-empty">
            {search
              ? 'No matching documents.'
              : view === 'pending'
                ? 'No internship documents are awaiting review.'
                : 'No internship documents found for assigned students.'}
          </p>
        ) : (
          visible.map((document) => (
            <article
              className="dv-record"
              key={document.id}
            >
              <div className="dv-record-main">
                <div className="dv-record-top">
                  <h3>{document.student.name}</h3>

                  <span className="dv-status">
                    {document.type === 'endorsement_letter' && document.verification_status === 'verified' && !(document.reviewed_by && document.reviewed_at) ? 'Needs coordinator content review' : (document.version_label || statusName(document.verification_status))}
                  </span>
                </div>

                <p>
                  {document.student.student_id ??
                    'No student number'}{' '}
                  · {documentName(document.type)}
                </p>

                <small>
                  {document.original_filename ??
                    'Unnamed file'}{' '}
                  · Submitted{' '}
                  {displayDate(document.created_at)}
                </small>

              </div>
              <div className="dv-actions">
                <button type="button" className="dv-button" disabled={busy} onClick={() => openReview(document)}>
                  {canReview(document) ? 'Review document' : 'Preview document'}
                </button>
              </div>
            </article>
          ))
        )}
      </section>

      {reviewDocument && <FormDialog title={`${reviewDocument.student.name} · ${documentName(reviewDocument.type)}`}
        wide busy={busy} close={() => setReviewDocument(null)}>
        <div className="dv-review-layout">
          <section className="dv-review-file" aria-label="Document preview">
            {previewError ? <div>
              <p role="alert">{previewError}</p>
              <button type="button" className="dv-button" onClick={() => {
                setPreviewError('')
                setPreviewAttempt(value => value + 1)
              }}>Retry preview</button>
            </div> : !preview ? <p role="status">Loading document…</p> : <>
              <a className="dv-review-download" href={preview.url} download={reviewDocument.original_filename || 'internship-document'}>Download original</a>
              {preview.contentType.toLowerCase().startsWith('application/pdf')
                ? <iframe title="Uploaded internship document" src={preview.url} />
                : preview.contentType.toLowerCase().startsWith('image/')
                  ? <img src={preview.url} alt="Uploaded internship document" />
                  : <p>Download the original to view this format.</p>}
            </>}
          </section>
          <section className="dv-review-panel" aria-label="Review details">
            <p className="dv-status">{reviewDocument.version_label || statusName(reviewDocument.verification_status)}</p>
            {(mayDecide || mayRevoke) && <>
              {mayDecide && reviewDocument.type === 'endorsement_letter' &&
                <p>Check the student details, intended company and school-issued content against the original. Review signatures manually.</p>}
              {mayRevoke && <p>Revoking removes the current approval. Application attachments and review history are preserved.</p>}
              {mayDecide && <label>Rejection reason
                <select value={rejectionReason} disabled={busy} onChange={event => {
                  const reason = reasons.find(item => item.id === event.target.value)
                  setRejectionReason(reason?.id || '')
                  setNotes(reason?.feedback || '')
                  setReviewError('')
                }}>
                  <option value="">Choose a reason or write your own</option>
                  {reasons.map(reason => <option key={reason.id} value={reason.id}>{reason.label}</option>)}
                </select>
              </label>}
              <label>Review feedback
                <textarea rows={5} maxLength={2000} value={notes} disabled={busy} onChange={event => setNotes(event.target.value)} />
              </label>
              <small>{mayRevoke && !mayDecide ? 'A reason is required to revoke approval.' : 'Feedback is required when rejecting a document.'}</small>
              {reviewError && <p className="dv-alert dv-error" role="alert">{reviewError}</p>}
              <div className="dv-actions">
                {mayDecide && <>
                  <button type="button" className="dv-button dv-approve" disabled={busy} onClick={() => void submitDecision('verified')}>Approve</button>
                  <button type="button" className="dv-button dv-reject" disabled={busy} onClick={() => void submitDecision('rejected')}>Reject</button>
                </>}
                {mayRevoke && <button type="button" className="dv-button dv-reject" disabled={busy} onClick={() => void submitDecision('revoked')}>Revoke approval</button>}
              </div>
              {busy && <p role="status">Saving decision…</p>}
            </>}
            <details className="dv-ocr">
              <summary>OCR validation</summary>
              <p>{reviewDocument.validation_message || 'No validation details available.'}</p>
              {reviewDocument.validation_confidence != null && <p>Confidence: {reviewDocument.validation_confidence}%</p>}
              {reviewDocument.supporting_wording && <blockquote>{reviewDocument.supporting_wording}</blockquote>}
            </details>
            {reviewDocument.reviewed_at && <details className="dv-ocr">
              <summary>Review history</summary>
              <p>Reviewed {displayDate(reviewDocument.reviewed_at)}</p>
              {reviewDocument.review_notes && <p>{reviewDocument.review_notes}</p>}
            </details>}
          </section>
        </div>
      </FormDialog>}
    </main>
  )
}
