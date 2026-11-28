import { useEffect, useState } from 'react'
import { apiRequest } from '../../services/apiClient'
import '../shared/faculty-letters.css'
import './department-overview.css'

type Term = { academic_year: string; semester: string }
type Overview = Term & {
  program: { code: string; name: string }
  terms: Term[]
  overview: { students_in_oversight: number; awaiting_deployment: number; active_interns: number; pending_completion: number; approved_completion: number }
  stages: { key: string; label: string; count: number }[]
  coordinators: { coordinator_id: string; coordinator_name: string; assigned_students: number; awaiting_placement: number;
    awaiting_deployment: number; active_interns: number; approved_completion: number; total_reviews: number }[]
  attention: { name: string; id: string; stage: string; coordinator: string; issues: string[] }[]
  attention_total: number
  page_size: number
}
const path = '/api/v1/department-overview'
const termKey = (term: Term) => term.academic_year + ':' + term.semester

export function DepartmentOverviewPage() {
  const [result, setResult] = useState<Overview | null>(null)
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const request = new AbortController()
    const params = new URLSearchParams({ page: String(page) })
    if (term) {
      const [year, semester] = term.split(':')
      params.set('academic_year', year)
      params.set('semester', semester)
    }
    setLoading(true)
    setError('')
    apiRequest<Overview>(path + '?' + params, { signal: request.signal })
      .then(data => { if (!request.signal.aborted) setResult(data) })
      .catch(cause => {
        if (!request.signal.aborted) {
          setResult(null)
          setError(cause instanceof Error ? cause.message : 'Could not load the department overview.')
        }
      }).finally(() => { if (!request.signal.aborted) setLoading(false) })
    return () => request.abort()
  }, [term, page, revision])

  const counts = result && [
    ['Program students', result.overview.students_in_oversight],
    ['Awaiting placement', result.stages.find(stage => stage.key === 'awaiting_placement')?.count ?? 0],
    ['Awaiting deployment', result.overview.awaiting_deployment],
    ['Active interns', result.overview.active_interns],
    ['Approved completions', result.overview.approved_completion],
  ] as const

  return <main className="faculty-page department-overview">
    <header className="workspace-page-heading"><div><h1>Department Overview</h1>
      {result && <p>{result.program.code} · {result.program.name}</p>}
    </div></header>
    {error && <p role="alert" className="faculty-alert">{error}</p>}
    {(result || error) && <div className="faculty-actions department-controls">
      {result && <label>Academic term<select value={term || termKey(result)} disabled={loading} onChange={event => {
        setPage(1)
        setTerm(event.target.value)
      }}>
        {result.terms.map(item => <option key={termKey(item)} value={termKey(item)}>AY {item.academic_year} · Semester {item.semester}</option>)}
      </select></label>}
      <button className="outline-button" type="button" disabled={loading} onClick={() => setRevision(value => value + 1)}>Refresh</button>
    </div>}
    {loading && <p role="status">Loading department overview…</p>}
    {result && !loading && counts && <>
      <dl className="department-counts">{counts.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
      <section className="panel faculty-panel">
        <h2>Internship stages</h2>
        <ul className="faculty-list">{result.stages.map(stage => <li key={stage.key}><span>{stage.label}</span><strong>{stage.count}</strong></li>)}</ul>
      </section>
      <section className="panel faculty-panel">
        <h2>Progress by coordinator</h2>
        {result.coordinators.length ? <div className="department-table" tabIndex={0} aria-label="Progress by coordinator">
          <table><thead><tr>{['Coordinator', 'Assigned', 'Awaiting placement', 'Awaiting deployment', 'Active interns', 'Approved completions', 'Pending reviews'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{result.coordinators.map(row => <tr key={row.coordinator_id}><th scope="row">{row.coordinator_name}</th>
              <td>{row.assigned_students}</td><td>{row.awaiting_placement}</td><td>{row.awaiting_deployment}</td>
              <td>{row.active_interns}</td><td>{row.approved_completion}</td><td>{row.total_reviews}</td>
            </tr>)}</tbody>
          </table>
        </div> : <p>No coordinators have assigned students for this program and term.</p>}
      </section>
      <section className="panel faculty-panel">
        <h2>Students needing follow-up ({result.attention_total})</h2>
        {result.attention.length ? <ul className="faculty-list">{result.attention.map(student => <li key={student.id}>
          <div><strong>{student.name}</strong><span>{student.coordinator} · {student.stage}</span><span>{student.issues.join(' · ')}</span></div>
        </li>)}</ul> : <p>No students need follow-up on this page.</p>}
        {(page > 1 || result.attention_total > result.page_size) && <nav className="faculty-actions" aria-label="Follow-up pages">
          <button className="outline-button" type="button" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</button>
          <span>Page {page}</span>
          <button className="outline-button" type="button" disabled={page * result.page_size >= result.attention_total} onClick={() => setPage(value => value + 1)}>Next</button>
        </nav>}
      </section>
    </>}
  </main>
}
