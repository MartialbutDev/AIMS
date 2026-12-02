import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/Icons'
import { apiRequest } from '../../services/apiClient'
import { deadlineDate, deadlineStatus, type DocumentDeadline } from '../../services/documentDeadlines'
import './document-deadlines.css'

interface CoordinatorDeadlines {
  academic_year: string
  semester: string
  document_types: Record<string, string>
  document_type: string | null
  group_due_date: string | null
  students: { id: string; name: string; deadline: DocumentDeadline | null }[]
}

export function DocumentDeadlinePanel() {
  const [params] = useSearchParams()
  const linked = params.get('deadlines') === 'overdue'
  const linkedKind = params.get('document')
  const [open, setOpen] = useState(linked)
  const [kind, setKind] = useState(linkedKind || 'resume')
  const [studentId, setStudentId] = useState('')
  const [data, setData] = useState<CoordinatorDeadlines | null>(null)
  const [date, setDate] = useState('')
  const [revision, setRevision] = useState(0)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (linked) {
      setOpen(true)
      setStudentId('')
      setKind(linkedKind || 'resume')
      document.getElementById('document-submission-deadlines')?.scrollIntoView({ block: 'start' })
    }
  }, [linked, linkedKind])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const params = new URLSearchParams({ document_type: kind })
    if (studentId) params.set('student_id', studentId)
    void apiRequest<CoordinatorDeadlines>(`/api/v1/document-deadlines/coordinator?${params}`, { signal: controller.signal })
      .then(response => {
        if (!controller.signal.aborted) {
          setData(response)
          const individual = response.students.find(student => student.id === studentId)?.deadline
          setDate(studentId ? (individual?.individual ? individual.due_date : response.group_due_date ?? '') : response.group_due_date ?? '')
        }
      })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load document deadlines. Try again.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [kind, open, revision, studentId])

  async function save(dueDate: string | null) {
    if (!data?.document_type || loading || busy || error) return
    setBusy(true)
    setFeedback(null)
    try {
      await apiRequest('/api/v1/document-deadlines/coordinator', {
        method: 'PUT',
        body: JSON.stringify({ academic_year: data.academic_year, semester: data.semester, document_type: data.document_type, student_id: studentId || null, due_date: dueDate }),
      })
      setFeedback({ message: dueDate ? 'Deadline saved.' : studentId ? 'Individual deadline removed.' : 'Group deadline removed.' })
      setRevision(value => value + 1)
    } catch (reason) {
      setFeedback({ message: reason instanceof Error ? reason.message : 'Could not save the deadline. Try again.', error: true })
      setRevision(value => value + 1)
    } finally {
      setBusy(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (date) void save(date)
  }

  const current = data?.students.find(student => student.id === studentId)?.deadline
  const outstanding = data?.students.flatMap(({ id, name, deadline }) =>
    deadline && deadline.status !== 'verified' ? [{ id, name, deadline }] : []) ?? []

  return <details id="document-submission-deadlines" className="dv-panel document-deadlines" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="dv-toolbar deadline-heading">
      <span className="deadline-heading-main">
        <span className="deadline-icon"><Icon name="clock-edit" size={20} /></span>
        <span>Document submission deadlines</span>
      </span>
      <Icon name="chevron" className="deadline-chevron" />
    </summary>
    {open && <div className="deadline-body" aria-busy={loading || busy}>
      {data && <div className="deadline-term">AY {data.academic_year} · Semester {data.semester}</div>}
      {loading && <p className="deadline-hint" role="status">Loading deadlines…</p>}
      {error && <p className="dv-alert dv-error" role="alert">
        {error} <button type="button" className="dv-button" onClick={() => setRevision(value => value + 1)}>Retry</button>
      </p>}
      {data && <form onSubmit={submit}>
        <fieldset disabled={loading || busy || !!error}>
          <div className="deadline-fields">
            <label>Apply to
              <select value={studentId} onChange={event => { setLoading(true); setStudentId(event.target.value); setFeedback(null) }}>
                <option value="">All assigned students</option>
                {data.students.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}
              </select>
            </label>
            {data.document_type && <>
              <label>Document
                <select value={data.document_type} onChange={event => { setLoading(true); setKind(event.target.value); setFeedback(null) }}>
                  {Object.entries(data.document_types).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>Due date
                <input type="date" required value={date} onChange={event => setDate(event.target.value)} aria-describedby="deadline-timezone" />
              </label>
            </>}
          </div>
          {data.document_type && <div className="deadline-actions">
            <button className="primary-button" type="submit">{busy ? 'Saving…' : 'Save deadline'}</button>
            {(studentId ? current?.individual : data.group_due_date) && <button className="dv-button" type="button" onClick={() => void save(null)}>
              {studentId && data.group_due_date ? 'Use group deadline' : studentId ? 'Remove individual deadline' : 'Remove group deadline'}
            </button>}
            <small id="deadline-timezone" className="deadline-hint">Philippine time</small>
          </div>}
          {!data.document_type && !loading && <p className="deadline-hint" role="status">No documents need submission for this student.</p>}
        </fieldset>
      </form>}
      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={`dv-alert ${feedback.error ? 'dv-error' : 'dv-success'}`}>{feedback.message}</p>}
      {data?.document_type && !loading && !error && <details className="deadline-outstanding">
        <summary>
          <span>Outstanding submissions <span className="deadline-count">{outstanding.length}</span></span>
          <Icon name="chevron" className="deadline-chevron" size={16} />
        </summary>
        {outstanding.length ? <ul className="deadline-rows">{outstanding.map(({ id, name, deadline }) => <li key={id}>
          <div><strong>{name}</strong><small>{deadline.individual ? 'Individual deadline' : 'Group deadline'}</small></div>
          <span className={`dv-status deadline-status ${deadline.urgency === 'overdue' ? 'is-overdue' : deadline.urgency === 'due_soon' ? 'is-due-soon' : ''}`}>{deadlineStatus(deadline)}</span>
          <time dateTime={deadline.due_date}>{deadlineDate(deadline.due_date)}</time>
        </li>)}</ul> : <p className="deadline-empty">No outstanding submissions with a deadline.</p>}
      </details>}
    </div>}
  </details>
}
