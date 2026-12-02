import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { FormDialog } from '../../components/FormDialog'
import { CompanyCertificateProgress } from './CompanyCertificateProgress'
import { InternshipStartPanel } from '../../components/InternshipStartPanel'
import { CompanyIntakeOverview } from '../../components/CompanyIntakePanel'
import type { CompanyIntake } from '../../services/companyIntakeService'
import { ActivityBadges, ActivityViewed } from '../../components/ActivityIndicators'
import type { DashboardData } from '../../types/dashboard'
import { apiRequest } from '../../services/apiClient'
import { acceptApplicantsWithLetter, downloadAcceptanceLetter } from '../../services/acceptanceLetterService'
import { decideCompanyApplication, getApprovedPredeploymentDocument, getCompanyAttachment, getCompanyPredeployment, listCompanyApplications, listEligibleCompanyApplicants, saveInternshipStartSchedule, type ApplicantDeskView, type CompanyApplication, type CompanyApplicationPage, type CompanyPredeployment } from '../../services/companyApplicationService'
import '../shared/account-editor.css'
import './applicant-desk.css'

function SignedLetter({ id }: { id: string }) {
  const [pdf, setPdf] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let url = ''
    let active = true
    setPdf('')
    setError('')
    void getCompanyAttachment(id, 'placement_letter').then(blob => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setPdf(url)
    }).catch(() => { if (active) setError('Could not open the signed letter.') })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, attempt])
  if (error) return <p role="alert">{error} <button className="outline-button" onClick={() => setAttempt(value => value + 1)}>Retry PDF</button></p>
  return pdf ? <div className="company-letter-preview">
    <iframe title="Signed Letter of Intent" src={pdf} />
    <a href={pdf} download="signed-letter-of-intent.pdf" className="outline-button">Download signed letter</a>
  </div> : <p role="status">Loading signed letter…</p>
}

function progressLabel(status?: string | null, date?: string | null, ready = false) {
  if (status === 'completed') return 'Internship completed'
  if (status === 'cancelled') return 'Deployment cancelled'
  if (status === 'deployed') {
    const parts = new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts()
    const { year, month, day } = Object.fromEntries(parts.map(part => [part.type, part.value]))
    return date && date > `${year}-${month}-${day}` ? 'Deployment scheduled' : 'Deployed'
  }
  return ready ? 'Pre-deployment requirements complete' : 'Processing pre-deployment'
}

function CompanyProgress({ applicant, revision }: { applicant: CompanyApplication; revision: number }) {
  const [progress, setProgress] = useState<CompanyPredeployment | null>(null)
  const [error, setError] = useState('')
  const [downloadError, setDownloadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [busyFile, setBusyFile] = useState('')
  useEffect(() => {
    const request = new AbortController()
    setError('')
    void getCompanyPredeployment(applicant.id, request.signal)
      .then(value => { if (!request.signal.aborted) setProgress(value) })
      .catch(cause => { if (!request.signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not load internship progress.') })
    return () => request.abort()
  }, [applicant.id, revision, attempt])

  async function download(document: CompanyPredeployment['documents'][number]) {
    setBusyFile(document.id)
    setDownloadError('')
    try {
      const blob = await getApprovedPredeploymentDocument(applicant.id, document.id)
      const url = URL.createObjectURL(blob)
      const link = window.document.createElement('a')
      link.href = url
      link.download = document.label + ({ 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png',
        'image/webp': '.webp', 'image/tiff': '.tiff', 'image/bmp': '.bmp', 'image/heic': '.heic' }[blob.type] || '')
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) { setDownloadError(cause instanceof Error ? cause.message : 'Could not open the approved document.') }
    finally { setBusyFile('') }
  }

  const confirmedDate = progress?.deployment_date || applicant.deployment_date
  return <section className="company-progress" aria-label="Internship progress">
    {applicant.acceptance_letter && <ActivityViewed categories={['acceptance_letters']} recordIds={[applicant.id]}
      revision={applicant.acceptance_letter.status} />}
    {progress?.deployment_id && <ActivityViewed categories={['deployment']} recordIds={[progress.deployment_id]}
      revision={progress.status} />}
    {applicant.acceptance_letter?.status === 'rejected' && <p>The Acceptance Letter needs a replacement. Contact your coordinator to resolve the review.</p>}
    <h3>{progressLabel(progress?.status || applicant.deployment_status, confirmedDate, progress?.ready)}</h3>
    {confirmedDate && <p>Confirmed deployment date <strong>{new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(confirmedDate + 'T00:00:00Z'))}</strong></p>}
    {error ? <p role="alert">{error} <button className="outline-button" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></p>
      : !progress ? <p role="status">Loading approved documents…</p> : <>
        <h4>Approved documents</h4>
        {!progress.documents.length && <p>No coordinator-approved files are available yet.</p>}
        {progress.documents.map(file => <button key={file.id} className="outline-button" type="button" disabled={!!busyFile} onClick={() => void download(file)}>
          {busyFile === file.id ? 'Downloading…' : 'Download ' + file.label}
        </button>)}
        {applicant.acceptance_letter?.status === 'verified' && <button className="outline-button" type="button" onClick={() => {
          setDownloadError('')
          void downloadAcceptanceLetter(applicant.id).catch(cause => setDownloadError(cause instanceof Error ? cause.message : 'Could not open the Acceptance Letter.'))
        }}>Download verified Acceptance Letter</button>}
        {downloadError && <p role="alert">{downloadError}</p>}
        {progress.deployment_id && ['deployed', 'completed'].includes(progress.status) &&
          <CompanyCertificateProgress key={progress.deployment_id} deploymentId={progress.deployment_id} />}
      </>}
  </section>
}

function eligibleForBatch(item: CompanyApplication) {
  return item.status === 'endorsed' || item.status === 'interview' ||
    (item.status === 'accepted' && (!item.acceptance_letter || ['missing', 'rejected'].includes(item.acceptance_letter.status)))
}

function coordinatorKey(item: CompanyApplication) {
  return item.coordinator_id || 'unrecorded'
}

export function ApplicationsPage(_: { data: DashboardData }) {
  const [params, setParams] = useSearchParams()
  const focus = params.get('application')
  const view: ApplicantDeskView = params.get('view') === 'progress' ? 'progress' : 'applicants'
  const lastFocus = useRef<string | null>(null)
  const [school, setSchool] = useState('')
  const [schoolError, setSchoolError] = useState(false)
  const [schoolOpen, setSchoolOpen] = useState(Boolean(focus))
  const [coordinator, setCoordinator] = useState('')
  const [intakes, setIntakes] = useState<CompanyIntake[]>([])
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [result, setResult] = useState<CompanyApplicationPage | null>(null)
  const [selected, setSelected] = useState<CompanyApplication | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  const [picked, setPicked] = useState<CompanyApplication[]>([])
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchError, setBatchError] = useState('')
  const [batchFile, setBatchFile] = useState<File | null>(null)
  const batchInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const request = new AbortController()
    setSchoolError(false)
    void apiRequest<{ school_name: string }>('/api/v1/academic-requirements/school', { signal: request.signal })
      .then(value => { if (!request.signal.aborted) setSchool(value.school_name) })
      .catch(() => { if (!request.signal.aborted) setSchoolError(true) })
    return () => request.abort()
  }, [refresh])

  useEffect(() => {
    if (focus && lastFocus.current !== focus && page !== 1) {
      setPage(1)
      return
    }
    let active = true
    setLoading(true)
    setError('')
    listCompanyApplications(page, view, focus).then(value => {
      if (!active) return
      setResult(value)
      const target = value.items.find(item => item.id === focus)
      const openFromNotification = target && lastFocus.current !== focus
      lastFocus.current = focus
      setSelected(current => openFromNotification ? target : value.items.find(item => item.id === current?.id) ?? target ?? null)
      if (openFromNotification) {
        setBatchOpen(false)
        setPicked([])
        setBatchFile(null)
        if (batchInput.current) batchInput.current.value = ''
        setDeclining(false)
        setReason('')
        setSchoolOpen(true)
        setCoordinator(coordinatorKey(target))
      }
    }).catch(cause => { if (active) setError(cause.message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [page, refresh, focus, view])

  async function decide() {
    if (!selected || !declining || !reason.trim() || saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const updated = await decideCompanyApplication(selected.id, 'rejected', reason.trim())
      setSelected({ ...selected, ...updated, coordinator_name: selected.coordinator_name })
      setDeclining(false)
      setReason('')
      setMessage('Decline reason sent to the student and coordinator.')
      setRefresh(value => value + 1)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not update the application.') }
    finally { saving.current = false; setBusy(false) }
  }

  async function submitBatch() {
    if (!batchFile || !picked.length || capacityExceeded || saving.current) return
    saving.current = true
    setBusy(true)
    setBatchError('')
    setMessage('')
    try {
      const saved = await acceptApplicantsWithLetter(picked.map(item => item.id), batchFile)
      setBatchOpen(false)
      setPicked([])
      setBatchFile(null)
      if (batchInput.current) batchInput.current.value = ''
      setMessage(`Acceptance Letter sent for ${saved.count} ${saved.count === 1 ? 'applicant' : 'applicants'}.`)
      setRefresh(value => value + 1)
    } catch (cause) { setBatchError(cause instanceof Error ? cause.message : 'Could not send the Acceptance Letter.') }
    finally { saving.current = false; setBusy(false) }
  }

  async function attachment(kind: 'resume' | 'application_letter') {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      const url = URL.createObjectURL(await getCompanyAttachment(selected.id, kind))
      const link = document.createElement('a')
      link.href = url
      link.download = (selected[kind]?.original_filename || kind).replace(/[\\/]/g, '_')
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the attachment.') }
    finally { setBusy(false) }
  }

  const groups = new Map<string, { name: string; applicants: CompanyApplication[] }>()
  for (const item of result?.items || []) {
    const key = coordinatorKey(item)
    const group = groups.get(key)
    if (group) group.applicants.push(item)
    else groups.set(key, { name: item.coordinator_name || 'Coordinator not recorded', applicants: [item] })
  }
  const applicants = groups.get(coordinator)?.applicants || []
  const current = applicants.find(item => item.id === selected?.id) ? selected : null

  const batchCompany = picked[0]?.company_id ?? current?.company_id
  const eligiblePage = applicants.filter(item => item.company_id === batchCompany && eligibleForBatch(item))
  const pickedIds = new Set(picked.map(item => item.id))
  const allPagePicked = eligiblePage.length > 0 && eligiblePage.every(item => pickedIds.has(item.id))
  const newlyAccepted = picked.filter(item => item.status !== 'accepted').length
  const slots = intakes.find(value => value.company_id === batchCompany)?.remaining
  const capacityExceeded = newlyAccepted > (slots ?? 0)

  async function selectAllEligible() {
    if (!batchCompany || !coordinator || saving.current) return
    saving.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await listEligibleCompanyApplicants(batchCompany, coordinator, view)
      setPicked(result.items)
      if (result.total > result.items.length) setMessage('Selected the first 100 eligible applicants. Send the rest in another batch.')
      else if (!result.items.length) setMessage('No applicants are eligible for an Acceptance Letter.')
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load eligible applicants.') }
    finally { saving.current = false; setBusy(false) }
  }

  function openApplicant(item: CompanyApplication) {
    setSelected(item)
    setDeclining(false)
    setReason('')
    setError('')
    setMessage('')
  }

  function changePage(next: number) {
    setPage(next)
    setSelected(null)
  }

  function changeView(next: ApplicantDeskView) {
    if (next === view) return
    setBatchOpen(false)
    setPicked([])
    setBatchFile(null)
    setCoordinator('')
    changePage(1)
    setResult(null)
    setLoading(true)
    setParams(next === 'progress' ? { view: 'progress' } : {})
  }

  return <section className="workspace-page">
    {batchOpen && <FormDialog title="Review Acceptance Letter" busy={busy} close={() => { setBatchOpen(false); setBatchFile(null); setBatchError('') }}>
      <form className="account-form" onSubmit={event => { event.preventDefault(); void submitBatch() }}>
        <p>Include only these students in the signed letter.</p>
        <ul>{picked.map(item => <li key={item.id}>{item.student_name || 'Student applicant'}</li>)}</ul>
        <label>Signed PDF or photo<input ref={batchInput} type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={busy}
          onChange={event => { setBatchFile(event.target.files?.[0] ?? null); setBatchError('') }} /></label>
        {batchFile && <small>Selected file: {batchFile.name}</small>}
        {capacityExceeded && <p role="status">Select fewer applicants to fit the available internship slots.</p>}
        {batchError && <p role="alert" className="account-error">{batchError}</p>}
        <button className="primary-button" type="submit" disabled={busy || !picked.length || !batchFile || capacityExceeded}>
          {busy ? 'Sending…' : view === 'applicants' ? 'Accept and send one letter' : 'Send one Acceptance Letter'}
        </button>
      </form>
    </FormDialog>}
    <ActivityViewed categories={['applications']} ready={Boolean(current)} recordIds={current ? [current.id] : []} revision={current?.status} />
    <header className="workspace-page-heading"><h1>Applicant desk</h1>
      <button className="outline-button" onClick={() => setRefresh(value => value + 1)} disabled={loading || busy}>Refresh</button>
    </header>
    {error && <p role="alert" className="account-error">{error}</p>}
    {message && <p role="status" className="account-success">{message}</p>}
    <CompanyIntakeOverview revision={refresh} onLoaded={setIntakes} />
    <div className="company-decision-actions" role="group" aria-label="Applicant desk view">
      <button className={view === 'applicants' ? 'primary-button' : 'outline-button'} aria-pressed={view === 'applicants'} disabled={busy} onClick={() => changeView('applicants')}>Applicants</button>
      <button className={view === 'progress' ? 'primary-button' : 'outline-button'} aria-pressed={view === 'progress'} disabled={busy} onClick={() => changeView('progress')}>Internship progress</button>
    </div>
    <section className="panel account-form">
      <h2>Active schools</h2>
      {schoolError && <p role="alert">Could not load the school name. Refresh to retry.</p>}
      {loading ? <p role="status">Loading applications…</p> : !result?.items.length ? <p>{view === 'progress' ? 'No accepted students to track yet.' : 'No forwarded applications yet.'}</p> : <>
        <button type="button" className="outline-button company-school-card" aria-expanded={schoolOpen}
          disabled={busy || !school} onClick={() => setSchoolOpen(value => !value)}>{school || 'Loading school…'}</button>
        {schoolOpen && <div className="company-coordinator-picker">
          <h3>Coordinators</h3>
          {[...groups].map(([id, group]) => <button type="button" className="outline-button" key={id} disabled={busy}
            aria-pressed={coordinator === id} onClick={() => {
              if (coordinator !== id) { setPicked([]); setBatchFile(null); if (batchInput.current) batchInput.current.value = '' }
              setCoordinator(id)
              openApplicant(group.applicants[0])
            }}>
            {group.name}<ActivityBadges compact categories={['applications']} recordIds={group.applicants.map(app => app.id)} />
          </button>)}
        </div>}
      </>}
      {(result?.total_pages || 0) > 1 && <nav aria-label="Applicant pages" className="company-decision-actions">
        <button className="outline-button" disabled={page === 1 || loading || busy} onClick={() => changePage(page - 1)}>Previous</button>
        <span>Page {page} of {result?.total_pages}</span>
        <button className="outline-button" disabled={loading || busy || page >= (result?.total_pages || 1)} onClick={() => changePage(page + 1)}>Next</button>
      </nav>}
    </section>
    {schoolOpen && current && <div className="account-columns">
      <section className="panel account-form"><h2>{view === 'progress' ? 'Accepted students' : 'Applicants'}</h2>
        {eligiblePage.length > 0 && <label className="company-batch-check">
          <input type="checkbox" checked={allPagePicked} disabled={busy} onChange={event => {
            if (event.target.checked) setPicked(previous => [...previous, ...eligiblePage.filter(item => !pickedIds.has(item.id))].slice(0, 100))
            else setPicked(previous => previous.filter(item => !eligiblePage.some(eligible => eligible.id === item.id)))
          }} />
          Select eligible applicants on this page
        </label>}
        {applicants.map(item => <div className="company-batch-row" key={item.id}>
          {eligibleForBatch(item) && <input type="checkbox" aria-label={`Select ${item.student_name || 'applicant'}`}
            checked={pickedIds.has(item.id)} disabled={busy || (picked.length > 0 && item.company_id !== batchCompany) || (picked.length === 100 && !pickedIds.has(item.id))}
            onChange={event => {
              const checked = event.target.checked
              setPicked(previous => checked ? [...previous, item] : previous.filter(candidate => candidate.id !== item.id))
            }} />}
          <button className="outline-button company-applicant-row" disabled={busy}
            aria-pressed={current.id === item.id} onClick={() => openApplicant(item)}>
            <strong>{item.student_name || 'Student applicant'}</strong><br />
            {item.position} · {item.status === 'accepted' ? progressLabel(item.deployment_status, item.deployment_date) : item.status === 'rejected' ? 'Declined' : item.status}
          </button>
        </div>)}
        {(eligiblePage.length > 0 || picked.length > 0) && <div className="company-batch-form">
          <p aria-live="polite">{picked.length} selected</p>
          <div className="company-decision-actions">
            <button type="button" className="outline-button" disabled={busy || !batchCompany} onClick={() => void selectAllEligible()}>Select all eligible applicants</button>
            <button type="button" className="primary-button" disabled={busy || !picked.length}
              onClick={() => { setBatchError(''); setBatchOpen(true) }}>Review Acceptance Letter</button>
            {picked.length > 0 && <button className="outline-button" type="button" disabled={busy}
              onClick={() => { setPicked([]); setBatchFile(null) }}>Clear selection</button>}
          </div>
        </div>}
      </section>
      <section className="panel account-form"><h2>{current.student_name || 'Application details'}</h2>
        <p>{current.position} · {current.company_name}</p>
        {current.signed_placement_letter_available && <SignedLetter key={current.faculty_letter_id || current.id} id={current.id} />}
        {['endorsed','interview'].includes(current.status) && (!declining ? <>
          <div className="company-decision-actions">
            <button className="outline-button" disabled={busy} onClick={() => setDeclining(true)}>Decline</button>
          </div>
        </> : <form className="account-form" onSubmit={event => { event.preventDefault(); void decide() }}>
          <label>Reason for declining<textarea required maxLength={2000} value={reason} disabled={busy}
            onChange={event => setReason(event.target.value)} /></label>
          <div className="company-decision-actions">
            <button type="submit" className="primary-button" disabled={busy || !reason.trim()}>Send decline reason</button>
            <button type="button" className="outline-button" disabled={busy} onClick={() => setDeclining(false)}>Cancel</button>
          </div>
        </form>)}
        {current.status === 'rejected' && current.feedback && <p><strong>Decline reason</strong> {current.feedback}</p>}
        <details><summary>Application documents</summary>
          {current.student_email && <p><a href={`mailto:${encodeURIComponent(current.student_email)}`}>{current.student_email}</a></p>}
          {current.cover_letter && <p>{current.cover_letter}</p>}
          {current.resume_id && <button className="outline-button" disabled={busy} onClick={() => void attachment('resume')}>Download résumé</button>}
          {current.application_letter_id && <button className="outline-button" disabled={busy} onClick={() => void attachment('application_letter')}>Download application letter</button>}
        </details>
        {current.status === 'accepted' && <CompanyProgress key={current.id} applicant={current} revision={refresh} />}
        {current.status === 'accepted' && <InternshipStartPanel
          key={current.id + (current.start_schedule?.updated_at || '')} schedule={current.start_schedule}
          save={async (date, instructions) => {
            const updated = await saveInternshipStartSchedule(current.id, date, instructions)
            setSelected(item => item?.id === current.id ? { ...item, start_schedule: updated } : item)
            setRefresh(value => value + 1)
            setMessage('Start schedule saved.')
          }} />}
      </section>
    </div>}
  </section>
}
