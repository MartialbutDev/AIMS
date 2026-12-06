import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  getCompanyAttendanceHolidays, getPhilippineHolidayCalendar, updateCompanyAttendanceHoliday,
  type CompanyHolidaySchedule, type HolidayEntry, type HolidayKind, type NationalHoliday,
} from '../../services/companyMonitoringService'

const holidayKinds: Record<HolidayKind, string> = {
  regular: 'Regular holiday',
  special_non_working: 'Special non-working day',
  special_working: 'Special working day',
}

function todayInPhilippines() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
}

function displayDate(date: string) {
  return new Date(date + 'T00:00:00').toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function CompanyAttendanceHolidays() {
  const [companies, setCompanies] = useState<CompanyHolidaySchedule[] | null>(null)
  const [calendar, setCalendar] = useState<NationalHoliday[]>([])
  const [calendarError, setCalendarError] = useState(false)
  const [companyId, setCompanyId] = useState('')
  const [presetDate, setPresetDate] = useState('')
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [working, setWorking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null)
  const saving = useRef(false)
  const company = companies?.find(item => item.company_id === companyId) ?? companies?.[0]
  const preset = calendar.find(holiday => holiday.workday === presetDate)

  useEffect(() => {
    const controller = new AbortController()
    getCompanyAttendanceHolidays(controller.signal).then(result => {
      if (!controller.signal.aborted) setCompanies(result)
    }).catch(error => {
      if (!controller.signal.aborted) setFeedback({
        error: true, text: error instanceof Error ? error.message : 'Could not load company holidays.',
      })
    })
    getPhilippineHolidayCalendar(controller.signal).then(result => {
      if (!controller.signal.aborted) setCalendar(result)
    }).catch(() => { if (!controller.signal.aborted) setCalendarError(true) })
    return () => controller.abort()
  }, [])

  function clearDraft() {
    setPresetDate('')
    setDate('')
    setName('')
    setWorking(false)
  }

  async function save(workday: string, method: 'PUT' | 'DELETE') {
    if (!company || saving.current) return
    saving.current = true
    setBusy(true)
    setFeedback(null)
    try {
      const entry = method === 'PUT'
        ? { name: preset?.name ?? name.trim(), is_working: working, use_calendar: Boolean(preset) }
        : undefined
      await updateCompanyAttendanceHoliday(company.company_id, workday, method, entry)
      const saved = entry && { workday, name: entry.name, is_working: entry.is_working, national_kind: preset?.kind ?? null }
      setCompanies(current => current?.map(item => {
        if (item.company_id !== company.company_id) return item
        const entries = item.entries.filter(holiday => holiday.workday !== workday)
        if (saved) entries.push(saved)
        return { ...item, entries: entries.sort((left, right) => left.workday.localeCompare(right.workday)) }
      }) ?? null)
      if (method === 'PUT' || date === workday) clearDraft()
      setFeedback({ error: false, text: method === 'PUT' ? 'Holiday saved.' : 'Holiday removed.' })
    } catch (error) {
      setFeedback({ error: true, text: error instanceof Error ? error.message : 'Could not update the company holiday.' })
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  function edit(holiday: HolidayEntry) {
    const listed = calendar.find(item => item.workday === holiday.workday && item.kind === holiday.national_kind)
    setPresetDate(listed ? holiday.workday : '')
    setDate(holiday.workday)
    setName(holiday.name)
    setWorking(holiday.is_working)
    setFeedback(null)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (preset || name.trim()) void save(preset?.workday ?? date, 'PUT')
  }

  if (companies?.length === 0) return null

  return <form className="hte-record-panel hte-reminder-schedule hte-company-holidays" onSubmit={submit} aria-labelledby="hte-company-holidays-heading" aria-busy={busy}>
    <header>
      <h2 id="hte-company-holidays-heading">Company-wide holidays</h2>
      <p>Choose a Philippine holiday or enter a company observance. The attendance setting applies to interns at the selected company.</p>
    </header>
    <div className="hte-reminder-body">
      {company ? <>
        <div className="hte-reminder-times">
          <label>Company<select value={company.company_id} disabled={busy} onChange={event => {
            setCompanyId(event.target.value)
            clearDraft()
            setFeedback(null)
          }}>
            {companies?.map(item => <option key={item.company_id} value={item.company_id}>{item.company_name}</option>)}
          </select></label>
          <label>Holiday source<select value={presetDate} disabled={busy} onChange={event => {
            const selected = calendar.find(item => item.workday === event.target.value)
            setPresetDate(event.target.value)
            setDate(selected?.workday ?? '')
            setName('')
            setWorking(selected?.kind === 'special_working')
          }}>
            <option value="">Custom holiday</option>
            {calendar.map(item => <option key={item.workday} value={item.workday}>{displayDate(item.workday)} · {item.name}</option>)}
          </select></label>
          <label>Holiday date<input type="date" value={preset?.workday ?? date} min={todayInPhilippines()} required
            readOnly={Boolean(preset)} disabled={busy} onChange={event => setDate(event.target.value)} /></label>
          <label>Holiday name<input value={preset?.name ?? name} maxLength={120} placeholder="e.g. Company Founding Day"
            required readOnly={Boolean(preset)} disabled={busy} onChange={event => setName(event.target.value)} /></label>
          <label>Company attendance<select value={working ? 'working' : 'non_working'} disabled={busy}
            onChange={event => setWorking(event.target.value === 'working')}>
            <option value="non_working">Non-working holiday</option>
            <option value="working">Working holiday</option>
          </select></label>
        </div>
        {calendarError && <p className="hte-reminder-feedback">The Philippine holiday list is temporarily unavailable. You can still add a custom holiday.</p>}
        {preset && <p>Philippine calendar · {holidayKinds[preset.kind]}</p>}
        <p>{working ? 'The existing shift and attendance reminders apply.' : 'Clock-in and shift reminders are paused for this date.'}</p>
        <div className="hte-reminder-actions">
          <button className="stake-navy-button" type="submit" disabled={busy || (!preset && !name.trim())}>Save company holiday</button>
        </div>
        {company.entries.length > 0 && <ul className="hte-reminder-exceptions" aria-label="Upcoming company holidays">
          {company.entries.map(holiday => <li key={holiday.workday}>
            <div><strong>{holiday.name}</strong><br/><time dateTime={holiday.workday}>{displayDate(holiday.workday)}</time>
              {' · '}{holiday.is_working ? 'Working' : 'Non-working'}
              {holiday.national_kind && <> · {holidayKinds[holiday.national_kind]}</>}
            </div>
            <div>
              <button type="button" disabled={busy} aria-label={`Edit ${holiday.name}`} onClick={() => edit(holiday)}>Edit</button>
              <button type="button" disabled={busy} aria-label={`Remove ${holiday.name}`} onClick={() => void save(holiday.workday, 'DELETE')}>Remove</button>
            </div>
          </li>)}
        </ul>}
      </> : !feedback && <p className="hte-empty" role="status">Loading company holidays…</p>}
      {feedback && <p className={feedback.error ? 'hte-reminder-feedback hte-reminder-feedback--error' : 'hte-reminder-feedback'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    </div>
  </form>
}
