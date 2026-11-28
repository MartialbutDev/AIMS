import { ActivityViewed } from '../../components/ActivityIndicators'

import { useCallback, useEffect, useState } from 'react'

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
  title: string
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
    waiver: 'Waiver',
    medical_certificate: 'Medical Certificate',
    internship_plan: 'Internship Plan',
    insurance: 'Insurance',
    endorsement_letter: 'Endorsement Letter',
    acceptance_letter: 'Acceptance Letter',
    certificate_of_completion: 'Certificate of Completion',
    requirements: 'Other',
    internship_contract: 'Internship Contract',
  }

  return (
    labels[type] ??
    type.replaceAll('_', ' ')
  )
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

  const [decision, setDecision] = useState<{
    document: CoordinatorInternshipDocument
    action: ReviewAction
  } | null>(null)

  const [notes, setNotes] = useState('')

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

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview.url)
    }
  }, [preview])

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

  async function showFile(
    document: CoordinatorInternshipDocument,
  ) {
    if (busy) return

    setBusy(true)
    setError('')

    try {
      const file =
        await getCoordinatorInternshipDocumentFile(
          document.id,
        )

      setPreview({
        ...file,
        title: `${document.student.name} — ${documentName(
          document.type,
        )}`,
      })
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to preview document.',
      )
    } finally {
      setBusy(false)
    }
  }

  function openDecision(
    document: CoordinatorInternshipDocument,
    action: ReviewAction,
  ) {
    setNotes('')
    setError('')
    setDecision({ document, action })
  }

  async function submitDecision() {
    if (!decision || busy) return

    const cleanNotes = notes.trim()

    if (decision.action === 'rejected' && /\{required (?:signature|dates|document)\}/.test(cleanNotes)) {
      setError('Fill in the details in the review note before rejecting.')
      return
    }

    if (
      decision.action !== 'verified' &&
      !cleanNotes
    ) {
      setError('A rejection or revocation reason is required.')
      return
    }

    setBusy(true)
    setError('')

    try {
      if (decision.action === 'revoked') await revokeCoordinatorInternshipDocument(decision.document.id, cleanNotes)
      else await reviewCoordinatorInternshipDocument(decision.document.id, decision.action, cleanNotes)

      setNotice(
        `${documentName(decision.document.type)} for ${
          decision.document.student.name
        } ${
          decision.action === 'verified'
            ? 'approved'
            : decision.action === 'revoked' ? 'approval revoked' : 'rejected'
        }.`,
      )

      setDecision(null)
      await refresh()
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save review decision.',
      )
    } finally {
      setBusy(false)
    }
  }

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

                <div className="dv-ocr">
                  <strong>OCR validation</strong>
                  {document.supporting_wording && (
                    <div>
                      <strong>Supporting wording from the upload</strong>
                      <blockquote>{document.supporting_wording}</blockquote>
                    </div>
                  )}

                  <p>
                    {document.validation_message ??
                      'No validation details available.'}
                  </p>

                  {document.validation_confidence !==
                    null && (
                    <p>
                      Confidence:{' '}
                      {document.validation_confidence}%
                    </p>
                  )}
                </div>

                {document.reviewed_at && (
                  <div className="dv-ocr">
                    <strong>Review history</strong>

                    <p>
                      Reviewed:{' '}
                      {displayDate(document.reviewed_at)}
                    </p>

                    <p>
                      Decision:{' '}
                      {document.version_label || statusName(document.verification_status)}
                    </p>

                    {document.review_notes && (
                      <p>
                        Notes: {document.review_notes}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="dv-actions">
                <button
                  type="button"
                  className="dv-button"
                  disabled={busy}
                  onClick={() =>
                    void showFile(document)
                  }
                >
                  Preview document
                </button>

                {document.is_current_approved && <button type="button" className="dv-button dv-reject" disabled={busy} onClick={() => openDecision(document, 'revoked')}>Revoke approval</button>}
                {(document.verification_status === 'pending' || (document.type === 'endorsement_letter' && document.verification_status === 'verified' && !(document.reviewed_by && document.reviewed_at))) && (
                  <>
                    <button
                      type="button"
                      className="dv-button dv-approve"
                      disabled={busy}
                      onClick={() =>
                        openDecision(
                          document,
                          'verified',
                        )
                      }
                    >
                      Approve
                    </button>

                    <button
                      type="button"
                      className="dv-button dv-reject"
                      disabled={busy}
                      onClick={() =>
                        openDecision(
                          document,
                          'rejected',
                        )
                      }
                    >
                      Reject
                    </button>
                  </>
                )}
              </div>
            </article>
          ))
        )}
      </section>

      {decision && (
        <div
          className="dv-backdrop"
          onMouseDown={(event) => {
            if (
              event.target === event.currentTarget &&
              !busy
            ) {
              setDecision(null)
            }
          }}
        >
          <section
            className="dv-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="internship-review-title"
          >
            <h2 id="internship-review-title">
              {decision.action === 'verified'
                ? 'Approve'
                : decision.action === 'revoked' ? 'Revoke approval for' : 'Reject'}{' '}
              {documentName(decision.document.type)}?
            </h2>

            <p>
              Student:{' '}
              <strong>
                {decision.document.student.name}
              </strong>
            </p>

            <p>
              Review the original document before
              confirming your decision. Approval
              confirms a content review, not independent
              authentication of the document.
              {' '}Tesseract OCR does not authenticate signatures. For endorsement letters, check the student details, intended company and school-issued content against the original letter.
            </p>

            {decision.action === 'revoked' && <p role="note">Revoking removes this approval and prevents older versions from becoming active automatically. Existing application attachments and review history are retained.</p>}
            {decision.action === 'rejected' && !notes && <label>
              Use a confirmed rejection reason
              <select value="" disabled={busy} onChange={event => setNotes(event.target.value)}>
                <option value="">Choose a reason or write your own</option>
                <option value="Your coordinator found that {required signature} is missing. Ask the signer to sign the document, then upload the complete copy.">Missing signature</option>
                {['endorsement_letter', 'acceptance_letter'].includes(decision.document.type.toLowerCase()) &&
                  <option value="This letter is for a different company. Upload the letter for the company in your application.">Wrong company</option>}
                {decision.document.type.toLowerCase() === 'insurance' &&
                  <option value="Your insurance does not cover the required internship dates. Upload proof of coverage for {required dates}.">Insurance dates do not cover the internship</option>}
                {['requirements', 'document'].includes(decision.document.type.toLowerCase()) &&
                  <option value="This file doesn’t match the requested requirement. Upload {required document} and check your coordinator’s review note.">Wrong supporting document</option>}
              </select>
            </label>}
            <label htmlFor="internship-review-notes">
              Review notes{' '}
              {decision.action !== 'verified'
                ? '(required)'
                : '(optional)'}
            </label>

            <textarea
              id="internship-review-notes"
              maxLength={2000}
              rows={4}
              value={notes}
              onChange={(event) =>
                setNotes(event.target.value)
              }
              placeholder="Explain your review decision…"
            />

            <div className="dv-dialog-actions">
              <button
                type="button"
                className="dv-button"
                disabled={busy}
                onClick={() => setDecision(null)}
              >
                Cancel
              </button>

              <button
                type="button"
                className={`dv-button ${
                  decision.action === 'verified'
                    ? 'dv-approve'
                    : 'dv-reject'
                }`}
                disabled={busy}
                onClick={() =>
                  void submitDecision()
                }
              >
                {busy
                  ? 'Saving…'
                  : `Confirm ${
                      decision.action === 'verified'
                        ? 'approval'
                        : decision.action === 'revoked' ? 'revocation' : 'rejection'
                    }`}
              </button>
            </div>
          </section>
        </div>
      )}

      {preview && (
        <div
          className="dv-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setPreview(null)
            }
          }}
        >
          <section
            className="dv-preview"
            role="dialog"
            aria-modal="true"
            aria-label={preview.title}
          >
            <header>
              <strong>{preview.title}</strong>

              <button
                type="button"
                onClick={() => setPreview(null)}
                aria-label="Close preview"
              >
                ×
              </button>
            </header>

            {preview.contentType
              .toLowerCase()
              .startsWith('application/pdf') ? (
              <iframe
                title={preview.title}
                src={preview.url}
              />
            ) : preview.contentType
                .toLowerCase()
                .startsWith('image/') ? (
              <img
                src={preview.url}
                alt={preview.title}
              />
            ) : (
              <p>
                Preview unavailable for this format.
              </p>
            )}
          </section>
        </div>
      )}
    </main>
  )
}
