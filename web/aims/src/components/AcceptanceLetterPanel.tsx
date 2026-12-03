import { Icon } from './Icons'
import { ActivityViewed } from './ActivityIndicators'
import { notificationChanged } from '../hooks/useNotificationCount'
import './letter-panel.css'
import { useState } from 'react'
import { acceptanceLabels, downloadAcceptanceLetter, reviewAcceptanceLetter, uploadAcceptanceLetter, type AcceptanceLetterState } from '../services/acceptanceLetterService'

export function AcceptanceLetterPanel({ id, letter, role, readOnly, refresh }: {
  id: string; letter: AcceptanceLetterState; role: 'student' | 'coordinator' | 'company'; readOnly?: boolean; refresh: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [notes, setNotes] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const upload = (role === 'student' || role === 'company') && !readOnly && ['missing', 'rejected'].includes(letter.status)
  const review = role === 'coordinator' && !readOnly && letter.status === 'pending' && letter.submission_id

  async function run(operation: () => Promise<unknown>, changed = false) {
    setBusy(true)
    setMessage('')
    try {
      await operation()
      if (changed) {
        setNotes('')
        setFile(null)
        refresh()
        notificationChanged()
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save. Refresh the application before retrying.')
    } finally { setBusy(false) }
  }

  return <section aria-label="Company Acceptance Letter" className="letter-panel" aria-busy={busy}>
    <ActivityViewed categories={['acceptance_letters']} recordIds={[id]} revision={letter.submission_id + ':' + letter.status} />
    <header className="letter-panel__heading">
      <span className="letter-panel__icon"><Icon name="file" size={19} /></span>
      <h3>Company Acceptance Letter</h3>
      <span className="letter-panel__badge" data-status={letter.status}>{acceptanceLabels[letter.status]}</span>
    </header>
    {letter.review_notes && <div className="letter-panel__feedback"><strong>Review feedback</strong><p>{letter.review_notes}</p></div>}
    {role === 'student' && letter.group_copy && <p>Ask your coordinator for your individual copy of the Acceptance Letter.</p>}
    {letter.submission_id && (role !== 'student' || !letter.group_copy) && <button className="letter-panel__button" type="button" disabled={busy} onClick={() => void run(() => downloadAcceptanceLetter(id))}><Icon name="download" size={16} />Download uploaded PDF</button>}
    {upload && <form className="letter-panel__form" onSubmit={event => {
      event.preventDefault()
      if (file) void run(() => uploadAcceptanceLetter(id, file), true)
    }}>
      <label>{role === 'company' ? 'Company-issued PDF or photo' : 'Company-issued PDF'} <span className="letter-panel__support">Up to 10 MB</span> <input type="file" accept={role === 'company' ? '.pdf,.jpg,.jpeg,.png' : 'application/pdf,.pdf'} required disabled={busy} onChange={event => setFile(event.target.files?.[0] || null)} /></label>
      <button type="submit" className="letter-panel__button letter-panel__button--primary" disabled={busy || !file}>{letter.status === 'rejected' ? 'Upload replacement' : 'Upload acceptance letter'}</button>
    </form>}
    {review && <div className="letter-panel__form">
      <p className="letter-panel__support">Check that the letter confirms this student’s acceptance by the selected company.</p>
      <label>Review feedback <textarea value={notes} onChange={event => setNotes(event.target.value)} maxLength={2000} disabled={busy} /></label>
      <div className="letter-panel__actions">
        <button className="letter-panel__button letter-panel__button--primary" type="button" disabled={busy} onClick={() => void run(() => reviewAcceptanceLetter(id, review, 'verified', notes), true)}><Icon name="check" size={16} />Verify letter</button>
        <button className="letter-panel__button letter-panel__button--return" type="button" disabled={busy || !notes.trim()} onClick={() => void run(() => reviewAcceptanceLetter(id, review, 'rejected', notes), true)}>Request replacement</button>
      </div>
    </div>}
    {busy && <span className="letter-panel__support" role="status">Working…</span>}
    {message && <p className="letter-panel__error" role="alert">{message}</p>}
  </section>
}
