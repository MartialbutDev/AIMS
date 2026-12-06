import { CompanyRequestsPanel } from '../../components/CompanyRequestsPanel'
import { InternshipStartPanel } from "../../components/InternshipStartPanel"
import { AcceptanceLetterPanel } from '../../components/AcceptanceLetterPanel'
import { PlacementLetter } from './PlacementLetter'
import { FacultyLettersPage } from '../shared/FacultyLettersPage'
import { AttendanceEvidence, type AttendanceReviewFields } from '../../components/AttendanceEvidence'
import { ActivityBadges, ActivityViewed } from '../../components/ActivityIndicators'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '../../components/Icons'
import {
  getCoordinatorReviewQueue,
  getCoordinatorStudentFile,
  getCoordinatorJournalFile,
  reviewCoordinatorApplication,
  reviewCoordinatorDtr,
  reviewCoordinatorJournal,
  type ApplicationReviewStatus,
  type CoordinatorReviewQueue,
  type CoordinatorReviewApplication,
  type RecordReviewStatus,
} from '../../services/coordinatorService'
import './coordinator-review.css'

type ReviewTab = 'applications' | 'dtrs' | 'journals'
type ReviewFilter = 'all' | 'pending' | 'completed'
type ReviewItem = CoordinatorReviewQueue[ReviewTab][number]
type ApplicationPanel = { key: string; letterId?: string; items: CoordinatorReviewApplication[] }
type Preview = { url: string; contentType: string; title: string }
type Decision = { kind: ReviewTab; id: string; status: string; name: string; review?: AttendanceReviewFields }

const EMPTY_QUEUE: CoordinatorReviewQueue = {
  applications: [], dtrs: [], journals: [],
}

const TAB_LABELS: Record<ReviewTab, string> = {
  applications: 'Applications',
  dtrs: 'Daily time records',
  journals: 'Weekly journals',
}

function label(value: string) {
  return value.replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase())
}

function formatDate(value: string | null | undefined) {
  if (!value) return 'Not recorded'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
}

function isPending(status: string, tab: ReviewTab) {
  if (tab === 'applications') return ['pending', 'reviewing'].includes(status)
  if (tab === 'dtrs') return status === 'submitted'
  return ['submitted', 'reviewing'].includes(status)
}

function Status({ value }: { value: string }) {
  return <span className={`co-review-status co-review-status--${value}`}>{label(value)}</span>
}

export function ApplicationsPage({ companyId, focusApplication, focusDtr, attendanceReview, journalReview }: {
  companyId?: string; focusApplication?: string; focusDtr?: string; attendanceReview?: boolean; journalReview?: boolean
}) {
  const [queue, setQueue] = useState<CoordinatorReviewQueue>(EMPTY_QUEUE)
  const [tab, setTab] = useState<ReviewTab>((focusDtr || attendanceReview) ? 'dtrs' : journalReview ? 'journals' : 'applications')
  const [filter, setFilter] = useState<ReviewFilter>(companyId || focusApplication || focusDtr ? 'all' : 'pending')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [overtimeDecision, setOvertimeDecision] = useState<'' | 'approved' | 'declined'>('')
  const needsOvertimeDecision = decision?.status === 'approved' && decision.review?.overtime?.company_decision === 'approved'
  const [expandedId, setExpandedId] = useState<string | null>(focusApplication ?? null)
  const [openLetterId, setOpenLetterId] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)

  const refresh = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true)
    setError('')
    try {
      const result = await getCoordinatorReviewQueue(focusApplication, focusDtr)
      setQueue(result)
      setLastUpdated(new Date())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the review queue.')
    } finally {
      setLoading(false)
    }
  }, [focusApplication, focusDtr])

  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => {
    const letterId = queue.applications.find(item => item.id === focusApplication)?.endorsement.faculty_letter_id
    if (letterId) setOpenLetterId(letterId)
  }, [focusApplication, queue.applications])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])

  useEffect(() => {
    if (!decision && !preview) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        setDecision(null)
        setPreview(null)
      }
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [decision, preview, busy])

  const counts = useMemo(() => ({
    applications: queue.applications.filter((item) => isPending(item.status, 'applications') || item.acceptance_letter?.status === 'pending').length,
    dtrs: queue.dtrs.filter((item) => isPending(item.status, 'dtrs')).length,
    journals: queue.journals.filter((item) => isPending(item.status, 'journals')).length,
  }), [queue])

  const records = useMemo(() => {
    const query = search.trim().toLowerCase()
    return queue[tab].filter((item) => {
      if (tab === 'applications' && focusApplication && item.id !== focusApplication) return false
      if (tab === 'dtrs' && focusDtr && item.id !== focusDtr) return false
      if (tab === 'dtrs' && attendanceReview && filter === 'pending'
          && (!('company_status' in item) || item.company_status !== 'confirmed')) return false
      if (companyId && (!('company_id' in item) || item.company_id !== companyId)) return false
      const searchable = JSON.stringify(item).toLowerCase()
      if (query && !searchable.includes(query)) return false
      const pending = isPending(item.status, tab) || ('acceptance_letter' in item && item.acceptance_letter?.status === 'pending')
      return filter === 'all' || (filter === 'pending' ? pending : !pending)
    })
  }, [queue, tab, filter, search, companyId, focusApplication, focusDtr, attendanceReview])

  const applicationPanels = useMemo(() => {
    if (tab !== 'applications') return []
    const matching = new Set(records.map(record => record.id))
    const panels = new Map<string, ApplicationPanel>()
    for (const item of queue.applications) {
      const letterId = item.endorsement.faculty_letter_id || undefined
      const key = letterId ? 'letter:' + letterId : 'application:' + item.id
      const existing = panels.get(key)
      if (existing) existing.items.push(item)
      else panels.set(key, { key, letterId, items: [item] })
    }
    return [...panels.values()].filter(panel => panel.items.some(item => matching.has(item.id)))
  }, [queue.applications, records, tab])

  const activityCategory = tab === 'dtrs' ? 'attendance' : tab

  function requestDecision(kind: ReviewTab, item: ReviewItem, status: string) {
    setDecision({ kind, id: item.id, status, name: item.student_name,
      review: kind === 'dtrs' ? queue.dtrs.find(record => record.id === item.id) : undefined })
    setOvertimeDecision('')
    setError('')
    setNotice('')
  }

  async function confirmDecision() {
    if (!decision || busy || (needsOvertimeDecision && !overtimeDecision)) return
    const { kind, id, status } = decision
    setBusy(id)
    setError('')
    setNotice('')
    try {
      if (kind === 'applications') {
        await reviewCoordinatorApplication(id, status as ApplicationReviewStatus)
      } else if (kind === 'dtrs') {
        await reviewCoordinatorDtr(id, status as RecordReviewStatus, overtimeDecision || undefined, decision.review?.attendance_revision)
      } else {
        await reviewCoordinatorJournal(id, status as RecordReviewStatus)
      }
      setDecision(null)
      setNotice(`${label(kind.slice(0, -1))} updated to ${label(status)}. Refreshing records…`)
      await refresh(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save the review.')
      setDecision(null)
    } finally {
      setBusy('')
    }
  }

  async function openPreview(studentId: string, id: string, kind: 'journal' | 'in' | 'out', title: string) {
    if (busy) return
    setBusy(id)
    setError('')
    try {
      const file = kind === 'journal'
        ? await getCoordinatorJournalFile(studentId, id)
        : await getCoordinatorStudentFile(studentId, `dtr/${encodeURIComponent(id)}/photo/${kind}`)
      setPreview({ ...file, title })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open this file.')
    } finally {
      setBusy('')
    }
  }

  function applicationCard(item: CoordinatorReviewApplication, grouped = false) {
    const showActions = !grouped || expandedId === item.id
    return (
      <article key={item.id} className={grouped ? 'co-review-record co-application-member' : 'co-review-record'}>
        <div className="co-review-record-main">
          <div className="co-review-record-top"><strong>{item.student_name}</strong><Status value={item.status} />
            <ActivityBadges compact categories={['acceptance_letters']} recordIds={[item.id]} />
          </div>
          <p>{item.position}{!grouped && <> · {item.company_name || 'Company not specified'}</>}</p>
          <small>Applied {formatDate(item.applied_date)}</small>
          {showActions && <InternshipStartPanel schedule={item.start_schedule} />}
          {showActions && item.acceptance_letter && <AcceptanceLetterPanel key={item.acceptance_letter.submission_id || 'missing'} id={item.id} letter={item.acceptance_letter} role="coordinator" refresh={() => void refresh(false)} />}
          {item.endorsement.combined && !item.endorsement.faculty_letter_id && <PlacementLetter
            readOnly={!isPending(item.status, 'applications')}
            id={item.id}
            state={item.endorsement}
            company={item.company_name || 'Partner company'}
            student={{ name: item.student_name }}
            refresh={() => refresh(false)}
            draftDestination={item.company_id
              ? '/coordinator/applications?' + new URLSearchParams({ company: item.company_id, view: 'applicants', application: item.id })
              : '/coordinator/applications'}
          />}
          {isPending(item.status, 'applications') && !item.endorsement.combined && <p className="co-review-hint">Endorsement letter: {item.endorsement.ready ? 'Coordinator content review recorded' : label(item.endorsement.status)}. {item.endorsement.ready ? 'Check that the letter names this company before forwarding.' : 'Student uploads the letter in mobile; review it under Document review → Internship documents, then refresh this queue.'} OCR extracts text only and does not authenticate signatures.</p>}
          {expandedId === item.id && <div className="co-review-details"><span>Student ID: {item.student_id}</span><span>Application ID: {item.id}</span><span>Current status: {label(item.status)}</span></div>}
        </div>
        <div className="co-review-actions">
          <button type="button" disabled={!!busy} onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}>{expandedId === item.id ? 'Less details' : item.acceptance_letter?.status === 'pending' && grouped ? 'Review Acceptance Letter' : 'Details'}</button>
          {showActions && isPending(item.status, 'applications') && <>
            {item.status === 'pending' && <button type="button" disabled={!!busy} onClick={() => requestDecision('applications', item, 'reviewing')}>Reviewing</button>}
            <button type="button" className="co-review-approve" disabled={!!busy || !item.endorsement.ready} onClick={() => requestDecision('applications', item, 'endorsed')}>{item.endorsement.combined ? 'Record sent and forward' : 'Endorse and forward'}</button>
            <button type="button" className="co-review-reject" disabled={!!busy} onClick={() => requestDecision('applications', item, 'rejected')}>Reject</button>
          </>}
        </div>
      </article>
    )
  }

  const totalPending = counts.applications + counts.dtrs + counts.journals

  return (
    <main className="co-page co-review-page">
      <header className="co-review-header">
        <div>
          <h1>{companyId ? 'Review company applications' : 'Internship review center'}</h1><ActivityViewed categories={[activityCategory]} ready={!loading && !error} recordIds={records.map(item => item.id)} revision={lastUpdated?.getTime()} />
          {!companyId && <p>Review applications, verify daily time records, and assess weekly journals for your assigned students.</p>}
          {lastUpdated && <span className="co-review-updated">Last refreshed {lastUpdated.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>}
        </div>
        <button className="co-button co-button-outline" type="button" onClick={() => void refresh()} disabled={loading || !!busy}>
          <Icon name="arrow" size={16} /> {loading ? 'Refreshing…' : 'Refresh records'}
        </button>
      </header>
      {!companyId && <CompanyRequestsPanel role="coordinator" />}

      {error && <div className="co-review-alert co-review-alert--error" role="alert">{error}</div>}
      {notice && <div className="co-review-alert co-review-alert--success" role="status">{notice}</div>}

      {!companyId && <div className="co-review-summary" aria-label="Review overview">
        <div className="co-review-summary-total"><small>Total awaiting review</small><strong>{totalPending}</strong><span>Across all review categories</span></div>
        <div><small>Applications and Acceptance Letters to review</small><strong>{counts.applications}</strong><span>{queue.applications.length} records loaded</span></div>
        <div><small>Submitted DTRs</small><strong>{counts.dtrs}</strong><span>{queue.dtrs.length} records loaded</span></div>
        <div><small>Journals awaiting review</small><strong>{counts.journals}</strong><span>{queue.journals.length} records loaded</span></div>
      </div>}

      <section className="co-review-panel" aria-label="Student review records">
        <div className="co-review-toolbar">
          {!companyId && <div className="workspace-page-tabs" role="group" aria-label="Review category">
            {(['applications', 'dtrs', 'journals'] as const).map((value) => (
              <button key={value} type="button" aria-pressed={tab === value}
                onClick={() => { setTab(value); setFilter('pending'); setExpandedId(null); setOpenLetterId(null) }}>
                <Icon name={value === 'applications' ? 'briefcase' : value === 'dtrs' ? 'clock' : 'book'} />
                <span>{TAB_LABELS[value]}</span><span className="workspace-tab-count" aria-label={`${counts[value]} awaiting review`}>{counts[value]}</span>
                <ActivityBadges compact categories={value === 'applications' ? ['applications', 'acceptance_letters'] : [value === 'dtrs' ? 'attendance' : value]} />
              </button>
            ))}
          </div>}
          <div className="co-review-filters">
            <label className="co-review-search">
              <Icon name="search" size={16} />
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
                placeholder="Search student, company, or record…" aria-label="Search review records" />
            </label>
            <select aria-label="Filter review status" value={filter} onChange={(event) => setFilter(event.target.value as ReviewFilter)}>
              <option value="pending">Awaiting review</option>
              <option value="completed">Completed / other</option>
              <option value="all">All records</option>
            </select>
          </div>
          <div className="co-review-result-count" aria-live="polite">Showing {records.length} of {companyId ? queue.applications.filter(item => item.company_id === companyId).length : queue[tab].length} loaded {TAB_LABELS[tab].toLowerCase()}</div>
        </div>

        {loading ? (
          <div className="co-review-empty" role="status">Loading assigned student records…</div>
        ) : records.length === 0 ? (
          <div className="co-review-empty"><strong>No matching records</strong><p>{search ? 'Try another search term or status filter.' : filter === 'pending' ? 'No records are awaiting review in this category.' : 'No records match the selected filter.'}</p></div>
        ) : (
          <div className="co-review-records">
            {tab === 'applications' && applicationPanels.map(panel => {
              const letterId = panel.letterId
              if (!letterId) return applicationCard(panel.items[0])
              const open = openLetterId === letterId
              const company = panel.items[0].company_name || 'Partner company'
              const pending = panel.items.filter(item => isPending(item.status, 'applications')).length
              return <section className="co-application-group" key={panel.key}>
                <button className="co-application-group-toggle" type="button" aria-expanded={open}
                  onClick={() => { setOpenLetterId(open ? null : letterId); setExpandedId(null) }}>
                  <span className="co-application-group-name"><span className="co-application-letter-icon"><Icon name="file" size={18} /></span>
                    <span><strong>{company}</strong><small>Letter of Intent &amp; Endorsement</small></span></span>
                  <span className="co-application-group-meta"><span className="co-application-group-count">
                    {panel.items.length} {panel.items.length === 1 ? 'student' : 'students'}
                  </span>{pending > 0 && <small>{pending} pending</small>}
                    <ActivityBadges compact categories={['acceptance_letters']} recordIds={panel.items.map(item => item.id)} />
                    <Icon name="arrow" size={17} /></span>
                </button>
                {open && <div className="co-application-group-content">
                  <FacultyLettersPage embeddedLetterId={letterId} onLetterChange={() => void refresh(false)} />
                  <details className="co-application-members">
                    <summary>Student applications ({panel.items.length})</summary>
                    {panel.items.map(item => applicationCard(item, true))}
                  </details>
                </div>}
              </section>
            })}

            {tab === 'dtrs' && queue.dtrs.filter((item) => records.some((record) => record.id === item.id)).map((item) => (
              <article key={item.id} className="co-review-record">
                <div className="co-review-record-main">
                  <div className="co-review-record-top"><strong>{item.student_name}</strong><Status value={item.status} /></div>
                  <p>{formatDate(item.date)} · {item.time_in} – {item.time_out || 'No time-out'} · {item.total_hours ?? 0} hours</p>
                  {item.tasks_completed && <small>{item.tasks_completed}</small>}
                  {expandedId === item.id && <div className="co-review-details"><span>Student ID: {item.student_id}</span><span>DTR ID: {item.id}</span><AttendanceEvidence record={item} /><span>{item.time_out ? 'Time-out recorded' : 'Time-out not recorded'}</span></div>}
                </div>
                <div className="co-review-actions">
                  <button type="button" disabled={!!busy} onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}>{expandedId === item.id ? 'Less details' : 'Details'}</button>
                  {item.image_in_available && <button type="button" disabled={!!busy} onClick={() => void openPreview(item.student_id, item.id, 'in', 'DTR time-in photo')}>Time-in photo</button>}
                  {item.image_out_available && <button type="button" disabled={!!busy} onClick={() => void openPreview(item.student_id, item.id, 'out', 'DTR time-out photo')}>Time-out photo</button>}
                  {item.status === 'submitted' && item.time_out && <><span>Company: {item.company_status || 'awaiting confirmation'}</span>
                    <button type="button" className="co-review-approve" disabled={!!busy || item.company_status !== 'confirmed'} title={item.company_status === 'confirmed' ? 'Company confirmed; ready for final review' : 'Company confirmation is required'} onClick={() => requestDecision('dtrs', item, 'approved')}>Approve</button>
                    <button type="button" className="co-review-reject" disabled={!!busy} onClick={() => requestDecision('dtrs', item, 'rejected')}>Reject</button>
                  </>}
                  {item.status === 'submitted' && !item.time_out && <span className="co-review-hint">Waiting for time-out</span>}
                </div>
              </article>
            ))}

            {tab === 'journals' && queue.journals.filter((item) => records.some((record) => record.id === item.id)).map((item) => (
              <article key={item.id} className="co-review-record">
                <div className="co-review-record-main">
                  <div className="co-review-record-top"><strong>{item.student_name}</strong><Status value={item.status} /></div>
                  <p>Week {item.week} · {item.title}</p>
                  {item.summary && <small>{item.summary}</small>}
                  {expandedId === item.id && <div className="co-review-details"><span>Student ID: {item.student_id}</span><span>Journal ID: {item.id}</span><span>Status: {label(item.status)}</span></div>}
                </div>
                <div className="co-review-actions">
                  <button type="button" disabled={!!busy} onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}>{expandedId === item.id ? 'Less details' : 'Details'}</button>
                  <button type="button" disabled={!!busy} onClick={() => void openPreview(item.student_id, item.id, 'journal', `Week ${item.week} journal`)}>View file</button>
                  {isPending(item.status, 'journals') && <>
                    <button type="button" className="co-review-approve" disabled={!!busy} onClick={() => requestDecision('journals', item, 'approved')}>Approve</button>
                    <button type="button" className="co-review-reject" disabled={!!busy} onClick={() => requestDecision('journals', item, 'rejected')}>Reject</button>
                  </>}
                </div>
              </article>
            ))}
          </div>
        )}
        <div className="co-review-footnote">Up to 200 recent records are requested per category. Results may not include every record. Access and semester restrictions must be enforced by the backend.</div>
      </section>

      {decision && <div className="co-review-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDecision(null) }}>
        <section className="co-review-confirm" role="alertdialog" aria-modal="true" aria-labelledby="co-review-confirm-title" aria-describedby="co-review-confirm-description">
          <span className="co-overline">CONFIRM REVIEW ACTION</span>
          <h2 id="co-review-confirm-title">{label(decision.status)} {decision.kind === 'applications' ? 'application' : decision.kind === 'dtrs' ? 'DTR' : 'journal'}?</h2>
          <p id="co-review-confirm-description">This will update the record for <strong>{decision.name}</strong> to <strong>{label(decision.status)}</strong>. Please verify the supporting records before continuing.</p>
          {needsOvertimeDecision && <label>Final overtime decision
            <select value={overtimeDecision} disabled={!!busy} onChange={event => setOvertimeDecision(event.target.value as typeof overtimeDecision)}>
              <option value="">Choose a decision</option>
              <option value="approved">Approve overtime</option>
              <option value="declined">Decline overtime</option>
            </select>
          </label>}
          {decision.status === 'endorsed' && <p>Confirm the letter names the student and company. For a combined letter, confirm you sent the signed copy to the company before recording this action.</p>}
          <div className="co-review-confirm-actions">
            <button type="button" className="co-button co-button-outline" disabled={!!busy} onClick={() => setDecision(null)}>Cancel</button>
            <button type="button" className={`co-button ${decision.status === 'rejected' ? 'co-review-confirm-danger' : 'co-button-primary'}`} disabled={!!busy || (needsOvertimeDecision && !overtimeDecision)} onClick={() => void confirmDecision()}>{busy ? 'Saving…' : `Confirm ${label(decision.status)}`}</button>
          </div>
        </section>
      </div>}

      {preview && <div className="co-review-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreview(null) }}>
        <section className="co-review-preview" role="dialog" aria-modal="true" aria-label={preview.title}>
          <header><strong>{preview.title}</strong><button type="button" onClick={() => setPreview(null)} aria-label="Close preview"><Icon name="close" size={20} /></button></header>
          {preview.contentType === 'application/pdf' ? <iframe title={preview.title} src={preview.url} /> : preview.contentType.startsWith('image/') ? <img src={preview.url} alt={preview.title} /> : <p className="co-review-preview-unsupported">Preview is unavailable for this file format.</p>}
        </section>
      </div>}
    </main>
  )
}
