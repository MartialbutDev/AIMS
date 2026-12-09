import { Icon } from '../../components/Icons'
import '../../components/letter-panel.css'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { SignedPdfPreview } from '../shared/SignedPdfPreview'
import { apiRequest, apiRequestBlob } from '../../services/apiClient'

export interface PlacementLetterState {
  combined?: boolean
  ready: boolean
  generated_at?: string | null
  signatures?: Record<string, { at: string }>
  sent_at?: string | null
  faculty_letter_id?: string | null
  signed_pdf_version?: string | null
  signed_pdf_confirmed_at?: string | null
}

const signers = [['coordinator', 'Coordinator'], ['department_head', 'Department Head'], ['dean', 'Dean']] as const

export function PlacementLetter({ id, state, refresh, readOnly, draftDestination, company, student }: {
  id: string
  state: PlacementLetterState
  refresh: () => Promise<void>
  readOnly?: boolean
  draftDestination?: string
  company: string
  student: { name: string; number?: string | null }
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [previewVersion, setPreviewVersion] = useState<string | null>(null)
  const base = `/api/v1/applications/${encodeURIComponent(id)}/placement-letter`
  const status = state.sent_at ? 'Sent to company' : state.ready ? 'Signed PDF confirmed' : state.signed_pdf_version ? 'Signed PDF awaiting confirmation' : state.generated_at ? 'Awaiting signatures' : 'Draft needed'
  const previewOpen = !!previewVersion && previewVersion === state.signed_pdf_version && !state.faculty_letter_id
  const next = signers.find(([signer]) => !state.signatures?.[signer])

  const statusLabel = state.generated_at && !state.sent_at && !state.signed_pdf_version && !state.ready && !next ? 'Awaiting signed PDF' : status

  async function run(task: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await task() }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not update the letter.') }
    finally { setBusy(false) }
  }

  function save(action: string, body?: BodyInit) {
    return run(async () => {
      await apiRequest(base + '/' + action, { method: 'POST', body })
      setPreviewVersion(null)
      await refresh()
    })
  }

  function download(kind: 'signed' | 'word-template') {
    return run(async () => {
      const url = URL.createObjectURL(await apiRequestBlob(base + '/' + kind))
      const link = document.createElement('a')
      link.href = url
      link.download = kind === 'word-template' ? 'letter-of-intent-and-endorsement.docx' : kind + '-letter-of-intent-and-endorsement.pdf'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }

  return <section aria-label="Letter of Intent and Endorsement" className="letter-panel" aria-busy={busy}>
    <header className="letter-panel__heading">
      <span className="letter-panel__icon"><Icon name="file" size={19} /></span>
      <h3>Letter of Intent &amp; Endorsement</h3>
      <span className="letter-panel__badge" data-status={state.ready || state.sent_at ? 'verified' : state.generated_at ? 'pending' : 'missing'}>{statusLabel}</span>
    </header>
    {state.faculty_letter_id ? <Link className="letter-panel__button" to={'/coordinator/documents-to-sign?letter=' + encodeURIComponent(state.faculty_letter_id)}>View signature timeline <Icon name="arrow" size={16} /></Link>
      : readOnly ? <>
      {state.sent_at && <p className="letter-panel__support">Sent on {new Date(state.sent_at).toLocaleDateString()}</p>}
    </> : !state.generated_at ? (
      draftDestination ? <Link className="letter-panel__button" to={draftDestination}>Open company letters <Icon name="arrow" size={16} /></Link>
        : <button className="letter-panel__button letter-panel__button--primary" type="button" disabled={busy} onClick={() => void save('generate')}><Icon name="file" size={16} />Prepare individual letter</button>
    ) : <>
      <details className="faculty-disclosure">
        <summary>Letter files</summary>
        {draftDestination
          ? <Link className="letter-panel__button" to={draftDestination}>Open company letters <Icon name="arrow" size={16} /></Link>
          : <button className="letter-panel__button" type="button" disabled={busy} onClick={() => void download('word-template')}><Icon name="download" size={16} />Download Word letter</button>}
      </details>
      <ol className="letter-panel__steps" aria-label="Paper signatures">{signers.map(([signer, label]) => {
        const recorded = Boolean(state.signatures?.[signer])
        return <li key={signer} data-recorded={recorded} aria-current={next?.[0] === signer ? 'step' : undefined}>
          <Icon name={recorded ? 'check' : 'clock'} size={16} />
          <span><strong>{label}</strong><span>{recorded ? 'Recorded' : next?.[0] === signer ? 'Awaiting signature' : 'Upcoming'}</span></span>
        </li>
      })}</ol>
      {next ? <button className="letter-panel__button letter-panel__button--primary" type="button" disabled={busy} onClick={() => void save('signatures', JSON.stringify({ signer: next[0] }))}>Record {next[1]} signature</button> :
        <form className="letter-panel__form" onSubmit={event => {
          event.preventDefault()
          void save('signed', new FormData(event.currentTarget))
        }}>
          <label>Signed scan <span className="letter-panel__support">PDF, JPG or PNG up to 10 MB</span><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required disabled={busy} /></label>
          <button className="letter-panel__button letter-panel__button--primary" type="submit" disabled={busy}>{state.signed_pdf_version ? 'Replace signed copy' : 'Upload signed copy'}</button>
        </form>}
      {state.ready && <p className="letter-panel__support">Send the signed copy to the company, then select Record sent and forward.</p>}
    </>}
    {state.signed_pdf_version && !state.faculty_letter_id && <button className="letter-panel__button" type="button" disabled={busy} onClick={() => { setError(''); setPreviewVersion(state.signed_pdf_version ?? null) }}>Preview signed PDF</button>}
    {state.signed_pdf_version && !state.faculty_letter_id && <button className="letter-panel__button" type="button" disabled={busy} onClick={() => void download('signed')}><Icon name="download" size={16} />Download signed PDF</button>}
    {previewVersion && previewOpen && <SignedPdfPreview key={previewVersion}
      signedPath={base + '/signed'} version={previewVersion} company={company} students={[student]} busy={busy}
      onClose={() => { setPreviewVersion(null); setError('') }} confirmError={error}
      onConfirm={!readOnly && !state.sent_at && !state.signed_pdf_confirmed_at ? () => void save('signed/confirm', JSON.stringify({ version: previewVersion })) : undefined} />}
    {busy && <span className="letter-panel__support" role="status">Working…</span>}
    {error && !previewOpen && <p className="letter-panel__error" role="alert">{error}</p>}
  </section>
}
