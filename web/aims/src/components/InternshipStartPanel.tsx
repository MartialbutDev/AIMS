import { useState } from 'react'
import { Icon } from './Icons'
import './letter-panel.css'

export interface InternshipStartSchedule {
  start_date: string
  reporting_instructions: string
  updated_at?: string
  status?: 'proposed' | 'returned' | 'confirmed'
  return_reason?: string | null
}

function dateLabel(date: string) {
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'))
}

export function InternshipStartPanel({ schedule, save }: {
  schedule?: InternshipStartSchedule | null
  save?: (date: string, instructions: string) => Promise<void>
}) {
  const [date, setDate] = useState(schedule?.start_date || '')
  const [instructions, setInstructions] = useState(schedule?.reporting_instructions || '')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!schedule && !save) return null
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  return <section className="letter-panel" aria-label="Internship start schedule">
    <header className="letter-panel__heading">
      <span className="letter-panel__icon"><Icon name="clock" size={19} /></span>
      <h3>{schedule?.status === 'confirmed' ? 'Confirmed internship start' : 'Internship start proposal'}</h3>
    </header>
    {schedule && <div>
      <strong>{dateLabel(schedule.start_date)}</strong>
      {schedule.status === 'returned' && <p className="letter-panel__error">{schedule.return_reason || 'The coordinator requested a new start date.'}</p>}
      {schedule.status !== 'confirmed' && schedule.status !== 'returned' && <p className="letter-panel__support">Awaiting coordinator confirmation.</p>}
      {schedule.reporting_instructions && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{schedule.reporting_instructions}</p>}
    </div>}
    {save && schedule?.status !== 'confirmed' && (!editing && schedule ? <button className="letter-panel__button" type="button" onClick={() => setEditing(true)}>{schedule.status === 'returned' ? 'Revise start date' : 'Update proposed date'}</button> :
      <form className="letter-panel__form" onSubmit={async event => {
        event.preventDefault()
        if (!date || busy) return
        setBusy(true)
        setError('')
        try {
          await save(date, instructions)
          setEditing(false)
        } catch (error) {
          setError(error instanceof Error ? error.message : 'Could not save the start schedule.')
        } finally { setBusy(false) }
      }}>
        <label>Proposed start date <input required type="date" min={today} value={date} disabled={busy} onChange={event => setDate(event.target.value)} /></label>
        <label>Reporting instructions (optional) <textarea maxLength={500} value={instructions} disabled={busy} onChange={event => setInstructions(event.target.value)} /></label>
        <p className="letter-panel__support">The coordinator checks this date before confirming deployment.</p>
        <button className="letter-panel__button letter-panel__button--primary" type="submit" disabled={busy || !date}>{busy ? 'Saving…' : 'Send proposed date'}</button>
      </form>)}
    {schedule?.status === 'confirmed' && <p className="letter-panel__support">Attendance opens on this date in Philippine time.</p>}
    {error && <p className="letter-panel__error" role="alert">{error}</p>}
  </section>
}
