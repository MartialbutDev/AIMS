import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { FormDialog } from '../../components/FormDialog'
import { sendStudentReminder } from '../../services/coordinatorReminderService'
import {
  approveJournalWeek, getCoordinatorStudentDetail, getCoordinatorStudentFile,
  reviewCoordinatorJournal, type CoordinatorStudentDetail,
} from '../../services/coordinatorService'
import './internship-journals.css'

type Journal = CoordinatorStudentDetail['journals'][number]
type Decision = { kind: 'approve-week' } | { kind: 'entry'; entry: Journal; status: 'approved' | 'rejected' } | { kind: 'remind' }

const reviewLabels = { all: 'All journals', unchecked: 'Unchecked journals', checked: 'Checked journals' }
type ReviewFilter = keyof typeof reviewLabels
const isUnchecked = (entry: Journal) => entry.status === 'submitted' || entry.status === 'reviewing'
const statusLabels: Record<string, string> = { submitted: 'Awaiting review', reviewing: 'In review', approved: 'Approved', rejected: 'Rejected' }
const messageOf = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

export function StudentJournalReview({ studentId, linkedJournal, back }: { studentId: string; linkedJournal: string | null; back: () => void }) {
  const [detail, setDetail] = useState<CoordinatorStudentDetail | null>(null)
  const [week, setWeek] = useState<number | null>(null)
  const [weekInput, setWeekInput] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const [decision, setDecision] = useState<Decision | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decisionError, setDecisionError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const saving = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    getCoordinatorStudentDetail(studentId, controller.signal).then(result => {
      if (!controller.signal.aborted) setDetail(result)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(messageOf(reason, 'Could not load this student’s journals.'))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [studentId, revision])

  const journals = detail?.journals.filter(entry => entry.status !== 'draft') ?? []
  const weeks = [...new Set(journals.map(entry => entry.week))].sort((a, b) => a - b)
  const linked = journals.find(entry => entry.id === linkedJournal)
  const currentWeek = week ?? linked?.week
  const entries = journals.filter(entry => entry.week === currentWeek)
  const visibleEntries = filter === 'all' ? entries : entries.filter(entry => isUnchecked(entry) === (filter === 'unchecked'))
  const selected = visibleEntries.find(entry => entry.id === (selectedId ?? linkedJournal)) ?? visibleEntries[0]
  const pending = entries.filter(isUnchecked)
  const target = detail?.journal_entries_per_week ?? 5
  const received = entries.filter(entry => entry.status !== 'rejected').length
  const missing = Math.max(0, target - received)
  const contracts = detail?.documents.filter(file => file.type === 'internship_contract' || file.type === 'internship_plan_contract') ?? []
  const contract = contracts.find(file => file.is_current_approved) ?? contracts.find(file => file.status === 'pending') ?? contracts[0]

  function reload() {
    setLoading(true)
    setError('')
    setRevision(value => value + 1)
  }

  function confirm(next: Decision) {
    setDecisionError('')
    setDecision(next)
  }

  async function save() {
    if (!decision || currentWeek == null || saving.current || loading || error) return
    saving.current = true
    setBusy(true)
    setDecisionError('')
    try {
      if (decision.kind === 'approve-week') {
        const result = await approveJournalWeek(studentId, currentWeek, pending.map(entry => entry.id))
        setNotice(`Week ${currentWeek}: ${result.approved} ${result.approved === 1 ? 'entry approved' : 'entries approved'}.`)
      } else if (decision.kind === 'entry') {
        await reviewCoordinatorJournal(decision.entry.id, decision.status)
        setNotice(`Journal ${decision.status}.`)
      } else {
        const subject = `Week ${currentWeek} journal reminder`
        const result = await sendStudentReminder(studentId, {
          category: 'journals', reason: 'missing', title: subject, deadline: null,
          message: `Please submit ${missing} more journal ${missing === 1 ? 'entry' : 'entries'} for Week ${currentWeek}.`,
        })
        setNotice(result.duplicate ? 'This reminder was already sent recently.' : 'Reminder sent to the student.')
      }
      setDecision(null)
      reload()
    } catch (reason) {
      setDecisionError(messageOf(reason, 'Could not save. Try again.'))
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  return <section className="workspace-page co-journals">
    <button type="button" className="co-journals__back" onClick={back}>← Student record</button>
    <div className="workspace-page-heading"><div><h1>Internship journals</h1></div></div>
    {loading && <p role="status">Loading journals…</p>}
    {error && <p role="alert">{error} <button type="button" onClick={reload}>Retry</button></p>}
    {notice && <p role="status">{notice}</p>}
    {detail && <section className="panel co-journals__student" aria-label="Student journal review">
      <h2>{detail.student.first_name} {detail.student.last_name}</h2>
      <p>AY {detail.academic_year} · Semester {detail.semester}</p>
      <>
        {!weeks.length && <p>No journal entries submitted this term.</p>}
        <div className="co-journals__weeks" aria-label="Journal weeks">
          {weeks.map(number => <button type="button" key={number} aria-pressed={currentWeek === number} onClick={() => {
            setWeek(number)
            setWeekInput('')
            setSelectedId(null)
            setNotice('')
          }}>Week {number} <span>{journals.filter(entry => entry.week === number && isUnchecked(entry)).length} unchecked</span></button>)}
        </div>
        <form className="co-journals__actions co-journals__week-form" onSubmit={event => {
          event.preventDefault()
          setWeek(Number(weekInput))
          setSelectedId(null)
          setNotice('')
        }}>
          <label>Week number <input type="number" min="1" max="52" step="1" required
            value={weekInput} onChange={event => setWeekInput(event.target.value)} /></label>
          <button type="submit">Open week</button>
        </form>
        {currentWeek != null && <>
          <ActivityViewed categories={['journals']} studentId={studentId} academicYear={detail.academic_year} semester={detail.semester}
            ready={!loading && !error} recordIds={visibleEntries.map(entry => entry.id)} revision={currentWeek} />
          <div className="co-journals__overview">
            <div><h3>Week {currentWeek}</h3><p>{received} of {target} entries submitted or approved. {missing > 0 && `${missing} still needed.`}</p></div>
            <div className="co-journals__actions">
              <button type="button" className="co-journals__primary" disabled={!pending.length || loading || Boolean(error)} onClick={() => confirm({ kind: 'approve-week' })}>Approve submitted entries</button>
              {missing > 0 && <button type="button" disabled={loading || Boolean(error)} onClick={() => confirm({ kind: 'remind' })}>Send reminder</button>}
            </div>
          </div>
          {entries.length > 0 && <div className="co-journals__filters">
            <label>Journal status<select value={filter} onChange={event => setFilter(event.target.value as ReviewFilter)}>
              {Object.entries(reviewLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select></label>
          </div>}
          <ul className="co-journals__list co-journals__entries" aria-label={`Week ${currentWeek} journal entries`}>
            {visibleEntries.map(entry => <li key={entry.id}>
              <button type="button" aria-pressed={selected?.id === entry.id} onClick={() => setSelectedId(entry.id)}>
                <strong>{entry.title}</strong><span className={`sr-status sr-status--${entry.status}`}>{statusLabels[entry.status] ?? entry.status}</span>
              </button>
            </li>)}
          </ul>
          <div className="co-journals__comparison">
            <ReviewFile studentId={studentId} label="Internship contract"
              description={contract?.version_label ?? contract?.filename ?? undefined}
              path={contract ? `documents/${encodeURIComponent(contract.id)}/file` : undefined}
              empty="No internship contract uploaded for this term." />
            <ReviewFile key={selected?.id} studentId={studentId} label="Journal PDF" description={selected?.title}
              path={selected ? `journals/${encodeURIComponent(selected.id)}/file` : undefined}
              empty={entries.length ? "No journals match this filter." : "No journals submitted for this week."}>
              {selected?.summary && <p>{selected.summary}</p>}
              {selected && isUnchecked(selected) && <div className="co-journals__actions">
                <button type="button" className="co-journals__primary" disabled={loading || Boolean(error)}
                  onClick={() => confirm({ kind: 'entry', entry: selected, status: 'approved' })}>Approve this entry</button>
                <button type="button" disabled={loading || Boolean(error)}
                  onClick={() => confirm({ kind: 'entry', entry: selected, status: 'rejected' })}>Reject this entry</button>
              </div>}
            </ReviewFile>
          </div>
        </>}
      </>
    </section>}
    {decision && <FormDialog title={decision.kind === 'approve-week' ? 'Approve submitted entries' : decision.kind === 'remind' ? 'Send journal reminder' : decision.status === 'approved' ? 'Approve journal entry' : 'Reject journal entry'}
      busy={busy} close={() => setDecision(null)}>
      <div className="co-journals__decision">
        <p>{decision.kind === 'approve-week' ? `Approve ${pending.length} submitted ${pending.length === 1 ? 'entry' : 'entries'} for Week ${currentWeek}?`
          : decision.kind === 'remind' ? `Ask the student to submit ${missing} more journal ${missing === 1 ? 'entry' : 'entries'} for Week ${currentWeek}?`
          : `${decision.status === 'approved' ? 'Approve' : 'Reject'} “${decision.entry.title}”?`}</p>
        {decision.kind === 'approve-week' && missing > 0 && <p>The week will still show {missing} missing.</p>}
        {decisionError && <p role="alert">{decisionError} <button type="button" onClick={() => { setDecision(null); reload() }}>Refresh records</button></p>}
        <div className="co-journals__actions">
          <button type="button" disabled={busy} onClick={() => setDecision(null)}>Cancel</button>
          <button type="button" className="co-journals__primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…'
            : decision.kind === 'remind' ? 'Send reminder' : decision.kind === 'entry' && decision.status === 'rejected' ? 'Confirm rejection' : 'Confirm approval'}</button>
        </div>
      </div>
    </FormDialog>}
  </section>
}

function ReviewFile({ studentId, label, description, path, empty, children }: {
  studentId: string; label: string; description?: string; path?: string; empty: string; children?: ReactNode
}) {
  const [file, setFile] = useState<{ path: string; url: string; contentType: string } | null>(null)
  const [failure, setFailure] = useState<{ path: string; text: string } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    let url: string | undefined
    getCoordinatorStudentFile(studentId, path, controller.signal).then(result => {
      if (controller.signal.aborted) URL.revokeObjectURL(result.url)
      else {
        url = result.url
        setFile({ path, ...result })
      }
    }).catch(reason => {
      if (!controller.signal.aborted) setFailure({ path, text: messageOf(reason, 'Could not load this file.') })
    })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [studentId, path, attempt])

  const active = file?.path === path ? file : null
  const inline = active && /^(application\/pdf|image\/(png|jpeg|webp))$/.test(active.contentType)
  return <section className="co-journals__preview" aria-label={label}>
    <header><div><h4>{label}</h4>{description && <p>{description}</p>}</div>
      {active && (inline ? <a href={active.url} target="_blank" rel="noreferrer">Open full size</a>
        : <a href={active.url} download>Download</a>)}</header>
    {!path ? <p>{empty}</p> : active
      ? active.contentType === 'application/pdf' ? <iframe title={label} src={active.url} />
        : inline ? <img alt={label} src={active.url} />
        : <p>Download the file to view it.</p>
      : failure?.path === path ? <p role="alert">{failure.text} <button type="button" onClick={() => { setFailure(null); setAttempt(value => value + 1) }}>Retry</button></p>
      : <p role="status">Loading preview…</p>}
    {children}
  </section>
}
