import { useEffect, useRef, useState } from 'react'
import { apiRequest, apiRequestBlob } from '../../services/apiClient'
import './faculty-letters.css'

type Props = {
  signedPath: string
  version: string
  company: string
  students: { name: string; number?: string | null }[]
  busy: boolean
  onClose: () => void
  onConfirm?: () => void
  confirmLabel?: string
  confirmError?: string
}

type TextCheck = { status: 'matched' | 'inconclusive' | 'possible_mismatch'; issues?: string[] }

export function SignedPdfPreview({ signedPath, version, company, students, busy, onClose, onConfirm,
  confirmLabel = 'Confirm signed PDF', confirmError }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [file, setFile] = useState('')
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [textCheck, setTextCheck] = useState<TextCheck | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let objectUrl = ''
    const query = '?' + new URLSearchParams({ version })
    const options = { signal: controller.signal }
    void apiRequest<TextCheck>(signedPath + '/ocr' + query, options)
      .then(result => { if (!controller.signal.aborted) setTextCheck(result) })
      .catch(() => { if (!controller.signal.aborted) setTextCheck({ status: 'inconclusive' }) })
    void apiRequestBlob(signedPath + query, options).then(blob => {
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setFile(objectUrl)
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'The signed PDF could not be opened.')
    })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [signedPath, version, attempt])

  useEffect(() => { heading.current?.focus() }, [])

  function retry() {
    setError('')
    setTextCheck(null)
    setAttempt(value => value + 1)
  }

  return <section className="signed-pdf-review" aria-label="Signed PDF preview">
    <header className="faculty-actions">
      <h3 ref={heading} tabIndex={-1}>Review signed PDF</h3>
      <button className="outline-button" type="button" disabled={busy} onClick={onClose}>Close preview</button>
    </header>
    {!textCheck && <p role="status">Checking the PDF text…</p>}
    {textCheck?.status === 'possible_mismatch' && <div className="signed-pdf-review__warning" role="status">
      <strong>This PDF may belong to a different placement.</strong>
      <ul>
        {textCheck.issues?.includes('company_not_matched') && <li>The expected company name could not be matched.</li>}
        {textCheck.issues?.includes('student_numbers_not_matched') && <li>One or more expected student IDs could not be matched.</li>}
      </ul>
      <p>Check the signed copy before forwarding.</p>
    </div>}
    {textCheck?.status === 'inconclusive' && <p className="signed-pdf-review__warning" role="status">
      AIMS couldn’t compare the PDF text. Check the company and student details in the signed copy.
    </p>}
    <div className="signed-pdf-review__body">
      <div>
        <h4>Expected company</h4><p>{company}</p>
        <h4>{students.length === 1 ? 'Expected student' : 'Expected students'}</h4>
        <ul>{students.map(student => <li key={student.number || student.name}>
          {student.name}{student.number && <> · {student.number}</>}
        </li>)}</ul>
      </div>
      {file ? <div>
        <iframe title="Signed Letter of Intent and Endorsement" src={file} />
        <a href={file} target="_blank" rel="noopener noreferrer">Open PDF in a new tab</a>
      </div> : error ? <div>
        <p role="alert">{error}</p>
        <button className="outline-button" type="button" disabled={busy} onClick={retry}>Retry PDF</button>
      </div> : <p role="status">Loading signed PDF…</p>}
    </div>
    {onConfirm && file && <div className="signed-pdf-review__confirm">
      <label><input type="checkbox" checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} />
        I checked the company, student details, and handwritten signatures on this copy.
      </label>
      {confirmError && <p className="faculty-alert" role="alert">{confirmError}</p>}
      <button className="primary-button" type="button" disabled={!checked || busy} onClick={onConfirm}>{confirmLabel}</button>
    </div>}
  </section>
}
