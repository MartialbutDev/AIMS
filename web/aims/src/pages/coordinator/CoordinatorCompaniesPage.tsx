import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/Icons'
import { ActivityBadges, ActivityViewed } from '../../components/ActivityIndicators'
import { apiRequest, apiRequestFile } from '../../services/apiClient'
import { FacultyLettersPage } from '../shared/FacultyLettersPage'
import { ApplicationsPage } from './ApplicationsPage'
import { PlacementLetter, type PlacementLetterState } from './PlacementLetter'
import './coordinator-companies.css'

const base = '/api/v1/coordinator/companies'
const home = '/coordinator/applications'
const reviewsPath = home + '?view=reviews'
const letterDate = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' })
const directoryPath = home + '?view=directory'
const pageSize = 24
type Company = { id: string; name: string; programs: string[] }
type Counts = { total: number; awaiting_review: number; with_company: number; accepted: number; declined: number }
type Student = {
  id: string; name: string; student_number: string | null; program: string | null; position: string
  status: string; can_remove: boolean; letter: PlacementLetterState | null; letter_read_only: boolean
  can_select_for_letter: boolean; program_code?: string | null
}
type LetterStudent = Pick<Student, 'id' | 'name' | 'student_number'>
type TrackedLetter = { id: string; created_at: string; student_count: number }
type CompanyProfile = {
  industry: string | null; description: string | null; address: string | null
  ustp_coverage: string | null; nature_of_partnership: string | null
  contact_person: string | null; contact_email: string | null; contact_phone: string | null; website: string | null
  moa_reference: string | null; moa_effective_at: string | null; moa_expires_at: string | null
  moa_status: 'active' | 'inactive' | 'expired' | 'pending'
}
type PartnerProfile = Company & { profile: CompanyProfile }
type CompanyDetail = Company & Counts & { items: Student[]; coordinator_program?: string | null; profile?: CompanyProfile }
type ChosenPage = { academic_year: string; semester: string; items: (Company & Counts)[] }
type DirectoryPage = { items: Company[]; total: number }
const totals = [['total', 'Total applicants'], ['awaiting_review', 'Awaiting review'],
  ['with_company', 'With company'], ['accepted', 'Accepted'], ['declined', 'Declined']] as const

const removalReasons = [
  { label: 'Student requested withdrawal', note: 'Your application was removed at your request.' },
  { label: 'Student chose another placement', note: 'Your application was removed because you are pursuing another internship placement.' },
  { label: 'Company can no longer host', note: 'The company can no longer host this placement. Contact your coordinator for next steps.' },
  { label: 'Duplicate application', note: 'This duplicate application was removed. Check Applications for your other record.' },
  { label: 'Incorrect placement details', note: 'This application was removed to correct its placement details. Contact your coordinator before applying again.' },
] as const

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback
}

function useCompanyData<T>(path: string) {
  const [data, setData] = useState<{ path: string; result: T } | null>(null)
  const [error, setError] = useState<{ path: string; message: string } | null>(null)
  const active = useRef<AbortController | null>(null)
  const refresh = useCallback(async () => {
    active.current?.abort()
    const request = new AbortController()
    active.current = request
    setError(null)
    try {
      const result = await apiRequest<T>(path, { signal: request.signal })
      if (!request.signal.aborted) setData({ path, result })
    } catch (cause) {
      if (!request.signal.aborted) setError({ path, message: errorText(cause, 'Could not load companies. Try again.') })
    }
  }, [path])
  useEffect(() => {
    void refresh()
    return () => active.current?.abort()
  }, [refresh])
  return { data: data?.path === path ? data.result : null, error: error?.path === path ? error.message : '', refresh }
}

function CompanyCard({ company, total, fromDirectory = false }: { company: Company; total?: number; fromDirectory?: boolean }) {
  const query = new URLSearchParams({ company: company.id })
  if (total !== undefined) query.set('view', 'applicants')
  if (fromDirectory) query.set('from', 'directory')
  const path = home + '?' + query
  return <Link className="co-company-tile" to={path}>
    <span className="co-company-icon"><Icon name="building" size={20} /></span>
    <strong>{company.name}</strong>
    <span>{company.programs.join(' · ') || 'Programs not specified'}</span>
    {total !== undefined && <span>{total} {total === 1 ? 'applicant' : 'applicants'}</span>}
  </Link>
}

function Message({ error, refresh, loading }: { error: string; refresh: () => void; loading?: boolean }) {
  return error ? <div className="co-company-message" role="alert"><p>{error}</p><button type="button" onClick={refresh}>Try again</button></div>
    : loading ? <p role="status">Loading…</p> : null
}

export function CoordinatorCompaniesPage() {
  const [params] = useSearchParams()
  const companyId = params.get('company')
  const focusApplication = params.get('application') || ''
  const focusDtr = params.get('dtr') || ''
  const attendanceReview = params.get('tab') === 'attendance'
  const journalReview = params.get('tab') === 'journals'
  const view = params.get('view')
  const focusLetter = params.get('letter') || ''
  if (view === 'reviews') return <>
    <Link className="co-company-back" to={companyId ? home + '?' + new URLSearchParams({ company: companyId, view: 'applicants' }) : home}>
      ← {companyId ? 'Company applications' : 'Applications & Companies'}
    </Link>
    <ApplicationsPage key={[companyId, focusApplication, focusDtr, attendanceReview, journalReview].join(':')} companyId={companyId || undefined}
      focusApplication={focusApplication || undefined} focusDtr={focusDtr || undefined} attendanceReview={attendanceReview}
      journalReview={journalReview} />
  </>
  return <main className="co-page co-companies">
    {companyId ? (view === 'applicants' || focusApplication || focusLetter
      ? <CompanyApplicants key={companyId + ':' + focusApplication + ':' + focusLetter} id={companyId} focusApplication={focusApplication} focusLetter={focusLetter} />
      : <ActivePartnerProfile id={companyId} back={params.get('from') === 'directory' ? directoryPath : home} />)
      : view === 'directory' ? <CompanyDirectory /> : <CompanyOverview />}
  </main>
}

function CompanyOverview() {
  const partners = useCompanyData<DirectoryPage>(base + '/directory?limit=12')
  const chosen = useCompanyData<ChosenPage>(base)
  const strip = useRef<HTMLDivElement>(null)
  const scroll = (direction: number) => strip.current?.scrollBy({ left: direction * Math.max(strip.current.clientWidth * .7, 200), behavior: 'smooth' })
  return <>
    <header className="co-company-heading co-company-title-row">
      <h1>Applications &amp; Companies</h1>
      <Link className="co-company-button" to={reviewsPath}>Review records<ActivityBadges compact categories={['applications', 'acceptance_letters']} /></Link>
    </header>
    <section className="co-company-panel" aria-labelledby="co-chosen-companies">
      <div className="co-company-heading">
        <h2 id="co-chosen-companies">Companies your students applied to</h2>
        {chosen.data && <span>AY {chosen.data.academic_year} · Semester {chosen.data.semester}</span>}
      </div>
      <Message error={chosen.error} loading={!chosen.data} refresh={() => void chosen.refresh()} />
      {chosen.data && (chosen.data.items.length ? <div className="co-company-grid">
        {chosen.data.items.map(company => <CompanyCard key={company.id} company={company} total={company.total} />)}
      </div> : <p>Your assigned students have no applications for this term.</p>)}
    </section>
    <section className="co-company-panel" aria-labelledby="co-active-companies">
      <div className="co-company-heading">
        <h2 id="co-active-companies">Active CITC partners</h2>
        <Link className="co-company-button" to={directoryPath}>View all companies <Icon name="arrow" size={16} /></Link>
      </div>
      <Message error={partners.error} loading={!partners.data} refresh={() => void partners.refresh()} />
      {partners.data && (partners.data.items.length ? <>
        <div className="co-company-strip" ref={strip} tabIndex={0} aria-label="Active CITC partners">
          {partners.data.items.map(company => <CompanyCard key={company.id} company={company} />)}
        </div>
        {partners.data.items.length > 1 && <div className="co-company-scroll-actions">
          <button type="button" onClick={() => scroll(-1)} aria-label="Scroll companies left"><span aria-hidden="true">←</span></button>
          <button type="button" onClick={() => scroll(1)} aria-label="Scroll companies right"><span aria-hidden="true">→</span></button>
        </div>}
      </> : <p>No active partners have CITC coverage recorded.</p>)}
    </section>
  </>
}

function CompanyDirectory() {
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const result = useCompanyData<DirectoryPage>(base + '/directory?offset=' + page * pageSize + '&limit=' + pageSize + '&q=' + encodeURIComponent(query))
  return <>
    <Link className="co-company-back" to={home}>← Companies</Link>
    <header className="co-company-title"><h1>Active CITC partners</h1></header>
    <section className="co-company-panel">
      <form className="co-company-search" onSubmit={event => { event.preventDefault(); setPage(0); setQuery(input.trim()) }}>
        <label>Company name<input type="search" value={input} maxLength={100} onChange={event => setInput(event.target.value)} /></label>
        <button type="submit">Search</button>
      </form>
      <Message error={result.error} loading={!result.data} refresh={() => void result.refresh()} />
      {result.data && (result.data.items.length ? <div className="co-company-grid">
        {result.data.items.map(company => <CompanyCard key={company.id} company={company} fromDirectory />)}
      </div> : <p>No companies match this search.</p>)}
      <Pagination page={page} total={result.data?.total || 0} onChange={setPage} />
    </section>
  </>
}

function Pagination({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  if (!page && total <= pageSize) return null
  return <nav className="co-company-pagination" aria-label="Pages">
    <button type="button" disabled={!page} onClick={() => onChange(page - 1)}>Previous</button>
    <span>Page {page + 1}</span>
    <button type="button" disabled={(page + 1) * pageSize >= total} onClick={() => onChange(page + 1)}>Next</button>
  </nav>
}

const moaLabels = {
  active: 'Active MOA', inactive: 'Inactive partner', expired: 'Expired MOA', pending: 'MOA pending',
}

function agreementDate(date: string | null) {
  if (!date) return null
  return new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'))
}

function CompanyInformation({ profile }: { profile: CompanyProfile }) {
  const details = [
    ['Nature of business', profile.industry],
    ['Address', profile.address],
    ['USTP coverage', profile.ustp_coverage],
    ['Nature of partnership', profile.nature_of_partnership],
    ['Contact person', profile.contact_person],
    ['Email', profile.contact_email],
    ['Phone', profile.contact_phone],
    ['Website', profile.website],
    ['MOA reference', profile.moa_reference],
    ['Effective date', agreementDate(profile.moa_effective_at)],
    ['Expiration date', agreementDate(profile.moa_expires_at)],
  ].filter(([, value]) => value?.trim())

  return <section className="co-company-panel" aria-labelledby="company-information">
    <div className="co-company-heading">
      <h2 id="company-information">Company information</h2>
      <span className="co-company-moa" data-status={profile.moa_status}>{moaLabels[profile.moa_status]}</span>
    </div>
    {profile.description?.trim() && <p>{profile.description}</p>}
    {details.length ? <dl className="co-company-profile">
      {details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl> : <p>No company details have been recorded.</p>}
  </section>
}

function ActivePartnerProfile({ id, back }: { id: string; back: string }) {
  const { data, error, refresh } = useCompanyData<PartnerProfile>(base + '/' + encodeURIComponent(id) + '/profile')
  return <>
    <Link className="co-company-back" to={back}>← {back === home ? 'Companies' : 'All companies'}</Link>
    <Message error={error} loading={!data} refresh={() => void refresh()} />
    {data && <>
      <header className="co-company-title"><h1>{data.name}</h1>{data.programs.length > 0 && <p>{data.programs.join(' · ')}</p>}</header>
      <CompanyInformation profile={data.profile} />
    </>}
  </>
}

function CompanyApplicants({ id, focusApplication, focusLetter }: { id: string; focusApplication: string; focusLetter: string }) {
  const path = base + '/' + encodeURIComponent(id)
  const [page, setPage] = useState(0)
  const query = new URLSearchParams({ offset: String(page * pageSize), limit: String(pageSize) })
  if (focusApplication) query.set('focus_application', focusApplication)
  const { data, error: loadError, refresh } = useCompanyData<CompanyDetail>(path + '?' + query)
  const letters = useCompanyData<TrackedLetter[]>(path + '/letters/tracking')
  const [trackedId, setTrackedId] = useState('')
  const [selectedId, setSelectedId] = useState(focusApplication)
  const [letterSelection, setLetterSelection] = useState<LetterStudent[]>([])
  const [removal, setRemoval] = useState<Student | null>(null)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const letterOptions = data?.items.filter(student => student.letter?.generated_at && !student.letter.faculty_letter_id) ?? []
  const selected = letterOptions.find(student => student.id === selectedId)
  const trackedLetter = trackedId || letters.data?.find(letter => letter.id === focusLetter)?.id || letters.data?.[0]?.id

  async function change(action: () => Promise<string>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setMessage('')
    setError('')
    try {
      setMessage(await action())
      await refresh()
    } catch (cause) {
      setError(errorText(cause, 'Could not save the change. Try again.'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  function removeStudent(student: Student) {
    return change(async () => {
      const result = await apiRequest<{ message: string }>(path + '/applications/' + encodeURIComponent(student.id) + '/remove', {
        method: 'POST', body: JSON.stringify({ reason: reason.trim() }),
      })
      setRemoval(null)
      setReason('')
      if (selectedId === student.id) setSelectedId('')
      setLetterSelection(previous => previous.filter(item => item.id !== student.id))
      if (page && data?.items.length === 1) setPage(page - 1)
      void letters.refresh()
      return result.message
    })
  }

  function selectAllStudents() {
    return change(async () => {
      const eligible = await apiRequest<LetterStudent[]>(path + '/letters/eligible?unassigned_only=true')
      setLetterSelection(eligible)
      return eligible.length ? '' : 'No students are currently eligible for the group letter.'
    })
  }

  function generateLetter() {
    return change(async () => {
      const { blob, headers } = await apiRequestFile(path + '/letters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ application_ids: letterSelection.map(student => student.id) }),
      })
      if (blob.type !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
        throw new Error('The server did not return a Word letter. Check that the web and backend are on the same release.')
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'group-letter-of-intent-and-endorsement.docx'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setLetterSelection([])
      setTrackedId(headers.get('X-AIMS-Letter-Id') || '')
      await letters.refresh()
      return 'Letter generated and downloaded.'
    })
  }

  return <>
    <Link className="co-company-back" to={home}>← Applications &amp; Companies</Link>
    <Message error={loadError} loading={!data} refresh={() => void refresh()} />
    {data && <>
      <header className="co-company-title"><h1>{data.name}</h1>{data.programs.length > 0 && <p>{data.programs.join(' · ')}</p>}</header>
      <dl className="co-company-stats" aria-label="Application statistics">{totals.map(([key, title]) => <div key={key}><dt>{title}</dt><dd>{data[key]}</dd></div>)}</dl>
      {error && <p className="co-company-message" role="alert">{error}</p>}
      {message && <p className="co-company-message" role="status">{message}</p>}
      <div className="co-company-detail">
        <section className="co-company-panel co-company-letters">
          <h2>Letter of Intent</h2>
          <p aria-live="polite">{letterSelection.length ? letterSelection.length + ' selected' : 'Select students to include in one Word letter.'}</p>
          <button type="button" className="co-company-primary" disabled={busy || !letterSelection.length} onClick={() => void generateLetter()}>
            <Icon name="file" size={17} /> Generate Letter of Intent
          </button>
          {data.coordinator_program && <p>Program <strong>{data.coordinator_program}</strong></p>}
          <button type="button" disabled={busy || !data.awaiting_review} onClick={() => void selectAllStudents()}>
            Select all eligible students
          </button>
          {letterSelection.length > 0 && <>
            <details>
              <summary>View selected students</summary>
              <ul>{letterSelection.map(student => <li key={student.id}>{student.name} · {student.student_number}</li>)}</ul>
            </details>
            <button type="button" disabled={busy} onClick={() => setLetterSelection([])}>Clear selection</button>
          </>}
          <Message error={letters.error} loading={!letters.data} refresh={() => void letters.refresh()} />
          {(letters.data?.length || 0) > 1 && <label>Choose a letter
            <select value={trackedLetter} onChange={event => setTrackedId(event.target.value)}>
              {!letters.data?.some(letter => letter.id === trackedLetter) && <option value={trackedLetter}>Opened letter</option>}
              {letters.data?.map(letter => <option key={letter.id} value={letter.id}>
                {letterDate.format(new Date(letter.created_at))} · {letter.student_count} {letter.student_count === 1 ? 'student' : 'students'}
              </option>)}
            </select>
          </label>}
          {trackedLetter && <FacultyLettersPage key={trackedLetter} embeddedLetterId={trackedLetter} collapsibleTimeline
            onLetterChange={() => { void refresh(); void letters.refresh() }} />}
          {letterOptions.length > 0 && <label>Individual letter and signatures
            <select value={selectedId} disabled={busy} onChange={event => setSelectedId(event.target.value)}>
              <option value="">Select a student</option>
              {letterOptions.map(student => <option key={student.id} value={student.id}>{student.name}</option>)}
            </select>
          </label>}
          {selected?.letter && <PlacementLetter key={selected.id} id={selected.id} state={selected.letter} company={data.name} student={{ name: selected.name, number: selected.student_number }} refresh={refresh} readOnly={selected.letter_read_only} />}
        </section>
        <section className="co-company-panel">
          <div className="co-company-heading"><h2>Assigned students</h2>
            <Link className="co-company-button" to={reviewsPath + '&company=' + encodeURIComponent(id)}>Review applications</Link>
          </div>
          <ActivityViewed categories={['applications']} recordIds={data.items.map(student => student.id)}
            ready={!loadError} revision={data.items.map(student => student.status).join(',')} />
          {data.items.length ? <div className="co-company-students" tabIndex={0} aria-label="Assigned student applications">
            {data.items.map(student => <article key={student.id} className="co-company-student">
              <div>
                <h3>{student.name}</h3>
                {student.can_select_for_letter && <label className="co-company-letter-select">
                  <input type="checkbox" aria-label={'Include ' + student.name + ' in letter'}
                    checked={letterSelection.some(item => item.id === student.id)}
                    disabled={busy}
                    onChange={event => {
                      const checked = event.target.checked
                      setLetterSelection(previous => checked
                        ? [...previous, { id: student.id, name: student.name, student_number: student.student_number }]
                        : previous.filter(item => item.id !== student.id))
                    }} />
                  Include in group letter
                </label>}
                <p>{[student.student_number, student.program_code || student.program].filter(Boolean).join(' · ')}</p>
                <p>{student.position}</p>
              </div>
              <div className="co-company-row-actions">
                <span className={'co-review-status co-review-status--' + student.status}>{student.status}</span>
                {student.status === 'accepted' && <Link className="co-company-button"
                  to={home + '?' + new URLSearchParams({ view: 'reviews', company: id, application: student.id })}>
                  Acceptance Letter <ActivityBadges compact categories={['acceptance_letters']} recordIds={[student.id]} />
                </Link>}
                {student.letter?.generated_at && <button type="button" disabled={busy} onClick={() => setSelectedId(student.id)}>Open letter status</button>}
                {student.can_remove && <button type="button" className="co-company-remove" disabled={busy} onClick={() => { setRemoval(student); setReason(''); setError(''); setMessage('') }}>Remove</button>}
              </div>
              {removal?.id === student.id && <form className="co-company-removal" onSubmit={event => { event.preventDefault(); void removeStudent(student) }}>
                <p>Remove {student.name} from {data.name}? AIMS will notify the student.</p>
                <label>Removal reason
                  <select defaultValue="none" disabled={busy} onChange={event => setReason(event.target.value)}>
                    <option value="none" disabled>Choose a reason (optional)</option>
                    {removalReasons.map(option => <option key={option.label} value={option.note}>{option.label}</option>)}
                    <option value="">Write a custom reason</option>
                  </select>
                </label>
                <label>Note to student (optional)
                  <textarea rows={3} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} disabled={busy} />
                </label>
                <div className="co-company-row-actions">
                  <button type="submit" className="co-company-remove" disabled={busy}>Confirm removal</button>
                  <button type="button" disabled={busy} onClick={() => { setRemoval(null); setReason('') }}>Cancel</button>
                </div>
              </form>}
            </article>)}
          </div> : <p>No assigned students have applied to this company.</p>}
          <Pagination page={page} total={data.total} onChange={next => { setPage(next); setRemoval(null); setSelectedId('') }} />
        </section>
      </div>
      {data.profile && <CompanyInformation profile={data.profile} />}
    </>}
  </>
}
