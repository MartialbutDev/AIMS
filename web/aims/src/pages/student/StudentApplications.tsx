import { InternshipStartPanel } from "../../components/InternshipStartPanel"
import { CompanyRequestsPanel } from '../../components/CompanyRequestsPanel'
import { FormDialog } from '../../components/FormDialog'
import { AcceptanceLetterPanel } from '../../components/AcceptanceLetterPanel'
import { ApiResponseError } from '../../services/apiClient'
import { ApplicationFlow } from './ApplicationFlow'
import { IntakeAvailability } from '../../components/CompanyIntakePanel'
import { intakeLabel } from '../../services/companyIntakeService'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { filePath, studentApi, studentWrite, type Application, type Company, type Eligibility, type InternshipRecommendations, type Journey, type Page, type Placement, type StudentDocument } from '../../services/studentService'
import { Badge, Empty, FilePreview, Heading, Loading, Notice, Pagination, StudentLink, Term } from './StudentUI'
import { CompanySearchForm } from './CompanySearchForm'
import { StudentCompanyCard } from './StudentCompanyCard'
import { human, useStudentAction, useStudentLoad } from './studentHooks'
import { ActionResultDialog, type ActionResult } from './ActionResultDialog'
import { completionService } from '../../services/completionService'
import { StudentCompletionCertificateUpload } from '../shared/StudentCompletionCertificateUpload'
import './student-completion-status.css'

function StudentCertificateProgress({ deploymentId }: { deploymentId: string }) {
  const state = useStudentLoad(() => completionService.detail(deploymentId), [deploymentId])
  const record = state.data
  const [preview, setPreview] = useState(false)
  return <section className="sw-card" aria-label="Certificate of Completion">
    <h3>Certificate of Completion</h3>
    {state.loading ? <p role="status">Checking completion status…</p>
      : state.error ? <p role="alert">{state.error} <button type="button" onClick={state.refresh}>Retry</button></p>
      : record && <>
        {record.status === 'requested' && record.can_write
          ? <StudentCompletionCertificateUpload record={record} onSubmitted={state.setData} />
          : <p>{record.company_confirmation ? 'Your company confirmed your certificate.'
            : record.checklist?.ready_to_request ? 'Your requirements are complete. Request completion to submit your certificate.'
            : 'Certificate submission opens after you request completion.'}</p>}
        {record.company_confirmation ? <button className="primary-button" type="button" onClick={() => setPreview(true)}>View Certificate of Completion</button>
          : record.status !== 'requested' && <StudentLink to={`completion?deployment=${encodeURIComponent(deploymentId)}`}>Open completion checklist</StudentLink>}
      </>}
    {preview && <FilePreview path={`/completion/${filePath(deploymentId)}/certificate`} name="Certificate of Completion.pdf" close={() => setPreview(false)} />}
  </section>
}

export function StudentCompanies() {
  const navigate = useNavigate()
  const [resultDialog, setResultDialog] = useState<ActionResult | null>(null)
  const [page, setPage] = useState(1), [query, setQuery] = useState(''), [selected, setSelected] = useState<Company | null>(null)
  const [resume, setResume] = useState(''), [letter, setLetter] = useState(''), [position, setPosition] = useState(''), [message, setMessage] = useState('')
  const [review, setReview] = useState(false)
  const state = useStudentLoad(async () => {
    const params = new URLSearchParams({ skip: String((page - 1) * 50), limit: '51', q: query })
    const [companies, eligibility, documents] = await Promise.all([
      studentApi<Company[]>(`/companies/?${params}`),
      studentApi<Eligibility>('/applications/eligibility'),
      studentApi<StudentDocument[]>('/documents/?current_term_only=true'),
    ])
    return { companies: companies.slice(0, 50), hasNext: companies.length > 50, eligibility, documents }
  }, [page, query])
  const matches = useStudentLoad(() => studentApi<InternshipRecommendations>('/companies/internship-matches'))
  const action = useStudentAction(state.refresh)
  const approved = (type: string) => state.data?.documents.filter(doc => doc.type === type && doc.is_current_approved && doc.verification_status === 'verified') || []
  const approvedResumes = approved('resume')
  const approvedLetters = approved('application_letter')
  const pending = (type: string) => state.data?.documents.some(doc => doc.type === type && doc.verification_status === 'pending')
  const resumePending = pending('resume')
  const letterPending = pending('application_letter')
  const resumeAwaitingReview = Boolean(resumePending && !approvedResumes.length)
  const letterAwaitingReview = Boolean(letterPending && !approvedLetters.length)
  const pendingResumeReason = 'Your résumé is pending review.'
  const pendingLetterReason = 'Your application letter is pending review.'
  const requiredMarker = <span aria-hidden="true" className="student-required-marker"> *</span>
  const selectedLetter = approvedLetters.find(doc => doc.id === letter)
  const intake = state.data?.companies.find(company => company.id === selected?.id)?.intake || selected?.intake
  const positions = selected?.internship_positions ?? []
  const reason = action.error.startsWith('Submission unconfirmed.') ? 'Check Applications before submitting again.' : state.loading ? 'Checking your requirements…' : !state.data?.eligibility.allowed ? state.data?.eligibility.reason || 'Contact your coordinator for help.'
    : !intake?.can_apply ? (intake ? intakeLabel(intake) : 'This company is not accepting applications.')
    : !positions.length ? 'This company has not published internship positions yet.'
    : !positions.includes(position) ? 'Select an internship position.'
    : !approvedResumes.some(doc => doc.id === resume) ? (resumeAwaitingReview ? pendingResumeReason : 'Select your current approved résumé.')
    : !selectedLetter ? (letterAwaitingReview ? pendingLetterReason : 'Select your approved application letter.')
    : ''
  function selectCompany(company: Company) {
    if (action.busy) return
    setSelected(company)
    setReview(false)
    setPosition('')
    setResume(approvedResumes.length === 1 ? approvedResumes[0].id : '')
    setLetter(approvedLetters.length === 1 ? approvedLetters[0].id : '')
  }
  async function openRequestedCompany(id: string) {
    const company = await studentApi<Company>('/companies/' + encodeURIComponent(id))
    selectCompany(company)
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (reason || action.busy || !selectedLetter) return
    if (!review) { setReview(true); return }
    if (!selected) return
    await action.run(async () => {
      try {
        return await studentWrite<Application>('/applications/', { company_id: selected.id, position, cover_letter: message.trim() || null, resume_id: resume, application_letter_id: selectedLetter.id })
      } catch (error) {
        if (error instanceof TypeError || error instanceof ApiResponseError && [408, 500, 502, 504].includes(error.status)) throw new Error('Submission unconfirmed. Check Applications before trying again.')
        if (error instanceof ApiResponseError && error.status >= 400 && error.status < 500 && error.status !== 401) {
          setResultDialog({ title: 'Application could not be submitted', detail: error.message, status: 'rejected' })
        }
        if (error instanceof ApiResponseError && error.status === 409) {
          setReview(false)
          void studentApi<Company>('/companies/' + encodeURIComponent(selected.id)).then(updated => {
            setSelected(current => current?.id === updated.id ? updated : current)
          }).catch(() => {})
        }
        throw error
      }
    }, result => {
      setSelected(null)
      setReview(false)
      setPosition('')
      setMessage('')
      setResultDialog({ title: 'Application submitted', detail: selected.name,
        nextStep: 'Your coordinator will prepare the Letter of Intent.',
        action: { label: 'View application', onClick: () => navigate(`/student/applications?id=${encodeURIComponent(result.id)}`) } })
    })
  }
  return <><Heading title="Find a company" description="Prepare your documents, then choose a company." /><Notice error={state.error || (!selected ? action.error : '')} message={action.message} />
    <details className="student-upload-help"><summary>Before you apply</summary><p>Use your approved résumé and application letter.</p><StudentLink to="documents">Open documents</StudentLink></details>
    <CompanyRequestsPanel role="student" onApply={openRequestedCompany} />
    <section className="sw-card" aria-labelledby="internship-matches-title">
      <h2 id="internship-matches-title">Internship matches</h2>
      <p>Based on skills listed in your approved résumé and the skills companies are looking for.</p>
      {matches.loading && <p role="status">Finding matches…</p>}
      {matches.error && <div role="status">Matches are unavailable. <button type="button" onClick={matches.refresh}>Try again</button></div>}
      {matches.data?.status === 'resume_required' && <p>Matches appear after your résumé is approved. <StudentLink to="documents">Open documents</StudentLink></p>}
      {matches.data?.status === 'resume_text_unavailable' && <p>AIMS could not read text from your approved résumé. You can still browse companies below.</p>}
      {matches.data?.status === 'ready' && (matches.data.items.length ? <div className="sw-two-col">
        {matches.data.items.map(({ company, matched_skills, published_skill_count }) => <StudentCompanyCard
          key={company.id} name={company.name} industry={company.industry} address={company.address}
          availability={<IntakeAvailability value={company.intake} />} disabled={action.busy}
          onOpen={() => selectCompany(company)}>
          <p><strong>{matched_skills.length} of {published_skill_count} skills matched</strong></p>
          <p>{matched_skills.join(' · ')}</p>
        </StudentCompanyCard>)}
      </div> : <p>No available companies matched skills in your résumé. You can still browse all companies.</p>)}
    </section>
    <CompanySearchForm query={query} onSearch={value => {
      setSelected(null)
      if (value === query && page === 1) state.refresh()
      setQuery(value)
      setPage(1)
    }} />
    {state.loading && <Loading />}{state.data && <><Term year={state.data.eligibility.academic_year} semester={state.data.eligibility.semester} />
      {!state.data.eligibility.allowed && <p className="sw-notice">{state.data.eligibility.reason}</p>}
      <div className="sw-two-col">{state.data.companies.map(company => <StudentCompanyCard key={company.id} name={company.name} industry={company.industry} address={company.address}
        availability={<IntakeAvailability value={company.intake} />} disabled={action.busy} onOpen={() => selectCompany(company)}>
        <p>{company.description || 'No description provided.'}</p><p>{company.contact_email} {company.contact_phone}</p>
        {!!company.skills_wanted?.length && <p><strong>Skills wanted</strong><br />{company.skills_wanted.join(' · ')}</p>}
        {company.moa_signed_and_notarized && <Badge value="Signed and notarized" />}
      </StudentCompanyCard>)}</div>
      {!state.data.companies.length && <Empty>{query ? 'No companies match your search.' : 'No partner companies on this page.'}</Empty>}
      <nav className="sw-pagination"><button disabled={page === 1 || action.busy} onClick={() => { setSelected(null); setPage(p => p - 1) }}>Previous</button><span>Page {page}</span><button disabled={!state.data.hasNext || action.busy} onClick={() => { setSelected(null); setPage(p => p + 1) }}>Next</button></nav>
    </>}
    {selected && <FormDialog className="student-company-application-dialog" title={selected.name} busy={action.busy} close={() => setSelected(null)}>
      <form className="sw-form" aria-busy={action.busy} onSubmit={event => void submit(event)}>
        <ApplicationFlow stage={review ? 'submit' : 'prepare'} combined />
        {!review && !!selected.skills_wanted?.length && <div>
          <strong>Skills wanted</strong>
          <ul>{selected.skills_wanted.map(skill => <li key={skill}>{skill}</li>)}</ul>
        </div>}
        {!review ? <>
          <label><span>Internship position{requiredMarker}</span>
            <select name="position" value={positions.includes(position) ? position : ''} onChange={event => setPosition(event.target.value)}
              disabled={action.busy || !positions.length} required>
              <option value="">{positions.length ? 'Select a position' : 'No positions published'}</option>
              {positions.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          {resumeAwaitingReview ? <strong className="sw-field">Résumé / CV{requiredMarker}</strong>
            : <label><span>Résumé / CV{requiredMarker}</span><select name="resume_id" value={resume} onChange={e => setResume(e.target.value)} required disabled={action.busy}><option value="">Select approved résumé</option>{approvedResumes.map(doc => <option value={doc.id} key={doc.id}>{doc.original_filename || 'Approved résumé'}</option>)}</select></label>}
          {resumePending ? <div role="status"><Badge value={approvedResumes.length ? 'Replacement pending review' : 'Pending review'} /></div>
            : !approvedResumes.length && <StudentLink to="documents?type=resume">Upload résumé</StudentLink>}
          {letterAwaitingReview ? <strong className="sw-field">Application Letter{requiredMarker}</strong>
            : <label><span>Application Letter{requiredMarker}</span><select name="application_letter_id" value={letter} onChange={e => setLetter(e.target.value)} required disabled={action.busy}><option value="">Select approved application letter</option>{approvedLetters.map(doc => <option value={doc.id} key={doc.id}>{doc.original_filename || 'Approved application letter'}</option>)}</select></label>}
          {letterPending ? <div role="status"><Badge value={approvedLetters.length ? 'Replacement pending review' : 'Pending review'} /></div>
            : !approvedLetters.length && <StudentLink to="documents?type=application_letter">Upload application letter</StudentLink>}
          <details className="student-upload-help"><summary>Add a message (optional)</summary><label>Message<textarea maxLength={4000} value={message} onChange={e => setMessage(e.target.value)} disabled={action.busy} /></label></details>
        </> : <><dl className="student-application-review">{[['Company', selected.name], ['Position', position], ['Resume / CV', approvedResumes.find(doc => doc.id === resume)?.original_filename], ['Application Letter', selectedLetter && (selectedLetter.original_filename || 'Approved application letter')]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || 'Not available'}</dd></div>)}</dl><p className="student-upload-hint">These files stay attached to this application.</p><button type="button" disabled={action.busy} onClick={() => setReview(false)}>Edit details</button></>}
        <Notice error={action.error} />
        {reason && !action.error && (review || (reason !== pendingResumeReason && reason !== pendingLetterReason)) && <p className="student-form-reason" role="status">{reason}</p>}
        {action.error.startsWith('Submission unconfirmed.') && <StudentLink to="applications">View applications</StudentLink>}
        <button className="primary-button" type="submit" disabled={action.busy || !!reason}>{action.busy ? 'Submitting…' : review ? 'Submit application' : 'Continue to review'}</button>
      </form>
    </FormDialog>}
    {resultDialog && <ActionResultDialog result={resultDialog} onClose={() => setResultDialog(null)} />}
  </>
}

function StudentLetterStatus({ status }: { status: 'signed' | 'uploaded' | 'sent' | null | undefined }) {
  if (status === 'sent') return <p className="sw-notice"><strong>Letter of Intent has been sent.</strong> Check this application for the company’s decision.</p>
  if (status === 'uploaded') return <p className="sw-notice">Signed Letter of Intent uploaded. Your coordinator will send it to the company.</p>
  if (status !== 'signed') return null
  return <details className="sw-notice">
    <summary>View letter pickup instructions</summary>
    <p>Your Letter of Intent has been signed. Wait for your coordinator to tell you where and when to pick it up.</p>
  </details>
}

export function StudentApplications() {
  const [page, setPage] = useState(1), [params, setParams] = useSearchParams(), id = params.get('id')
  const state = useStudentLoad(() => studentApi<Page<Application>>(`/applications/?page=${page}&limit=20`), [page])
  const detail = useStudentLoad(async () => id ? Promise.all([studentApi<Application>(`/applications/${filePath(id)}`), studentApi<Journey>(`/applications/${filePath(id)}/journey`)]) : null, [id])
  const action = useStudentAction(() => { state.refresh(); detail.refresh() }), [preview, setPreview] = useState<{ path: string; name: string } | null>(null)
  return <><ActivityViewed categories={['applications']} revision={state.data?.items.map(app => `${app.id}:${app.status}:${app.student_letter_status || ''}`).join('|')} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.items.map(app => app.id) || []} /><Heading title="Your applications" description="A step-by-step view from application to approved deployment."><StudentLink to="companies">Find a company</StudentLink></Heading><Notice error={state.error || detail.error || action.error} message={action.message} />{state.loading ? <Loading /> : <section className="sw-card">{state.data?.items.length ? state.data.items.map(app => <article className="sw-document" key={app.id}><div><h2>{app.company_name || 'Partner company'}</h2><p>{app.position}</p>{app.completion_certificate_available ? <strong className="student-completed-badge">✓ Completed</strong> : <Badge value={app.status} />}{app.acceptance_letter_status && app.acceptance_letter_status !== 'verified' && <small> · Acceptance Letter required</small>}<Term year={app.academic_year} semester={app.semester} />{app.id !== id && <StudentLetterStatus status={app.student_letter_status} />}</div><button onClick={() => setParams({ id: app.id })}>{app.completion_certificate_available ? 'View progress & certificate' : 'View progress'}</button></article>) : <Empty>No applications yet. Prepare your résumé to get started.</Empty>}<Pagination page={page} total={state.data?.total || 0} change={setPage} /></section>}{id && detail.loading && <Loading />}{detail.data && <section className="sw-card"><div className="sw-section-head"><h2>{detail.data[0].company_name} · {detail.data[0].position}</h2><button disabled={action.busy} onClick={() => setParams({})}>Close details</button></div><StudentLetterStatus status={detail.data[0].student_letter_status} /><ApplicationFlow stage={detail.data[1].stage} combined={detail.data[1].endorsement.combined} historical={!detail.data[1].is_current_term} onRefresh={detail.refresh} /><InternshipStartPanel schedule={detail.data[1].start_schedule?.status === 'confirmed' ? detail.data[1].start_schedule : null} />{detail.data[1].deployment_id && ['deployed', 'completed'].includes(detail.data[1].deployment_status ?? '') && <StudentCertificateProgress key={detail.data[1].deployment_id} deploymentId={detail.data[1].deployment_id} />}{detail.data[1].acceptance_letter && <AcceptanceLetterPanel key={id} id={id!} role="student" letter={detail.data[1].acceptance_letter} readOnly={!detail.data[1].is_current_term} refresh={() => { detail.refresh(); state.refresh() }} />}{!detail.data[1].is_current_term && <p className="sw-notice">Historical academic term. This record is read-only.</p>}{detail.data[0].feedback && <p>Feedback: {detail.data[0].feedback}</p>}{detail.data[1].endorsement.review_notes && <p>Endorsement review: {detail.data[1].endorsement.review_notes}</p>}<div className="sw-actions">{detail.data[0].signed_placement_letter_available && <button disabled={action.busy} onClick={() => setPreview({ path: `/applications/${filePath(id!)}/attachments/placement_letter`, name: "Signed placement letter.pdf" })}>View signed placement letter</button>}{!detail.data[1].endorsement.combined && <StudentLink to="documents?type=endorsement_letter">Endorsement letter</StudentLink>}{detail.data[0].status === 'accepted' && !['pre_deployment', 'deployment_approval'].includes(detail.data[1].stage) && <StudentLink to="pre-deployment">Pre-deployment checklist</StudentLink>}{[...(detail.data[0].resume_id ? ['resume'] : []), ...(detail.data[0].application_letter_id ? ['application_letter'] : [])].map(kind => <button key={kind} disabled={action.busy} onClick={() => setPreview({ path: `/applications/${filePath(id!)}/attachments/${kind}`, name: human(kind) })}>View submitted {human(kind)}</button>)}</div>{detail.data[1].is_current_term && ['pending', 'reviewing', 'endorsed', 'interview'].includes(detail.data[0].status) && <button className="sw-danger" disabled={action.busy} onClick={() => { if (window.confirm('Withdraw this application?')) void action.run(() => studentWrite(`/applications/${filePath(id!)}/withdraw`), 'Application withdrawn.') }}>Withdraw application</button>}</section>}{preview && <FilePreview {...preview} close={() => setPreview(null)} />}</>
}
export function StudentPlacements() {
  const [params] = useSearchParams()
  const focused = params.get('placement')
  const [page, setPage] = useState(1), [selected, setSelected] = useState<string | null>(focused), [reason, setReason] = useState('')
  useEffect(() => { if (focused) { setReason(''); setSelected(focused) } }, [focused])
  const state = useStudentLoad(() => studentApi<Page<Placement>>(`/direct-placements?page=${page}&limit=20`), [page])
  const detail = useStudentLoad(() => selected ? studentApi<Placement>(`/direct-placements/${filePath(selected)}`) : Promise.resolve(null), [selected])
  const action = useStudentAction(() => { state.refresh(); detail.refresh() })
  return <><ActivityViewed categories={['placements']} revision={`${detail.data?.status}:${detail.data?.partnership_status}:${detail.data?.student_decision}`} ready={Boolean(detail.data) && !detail.loading} recordIds={detail.data ? [detail.data.id] : []} /><Heading title="School-arranged placements" description="Review a placement proposed by your school and acknowledge or decline it. Acknowledgment does not authorize deployment." /><Notice error={state.error || detail.error || action.error} message={action.message} /><section className="sw-card">{state.loading ? <Loading /> : !state.data?.items.length ? <Empty>No school-arranged placements.</Empty> : state.data.items.map(item => <article className="sw-document" key={item.id}><div><h2>{item.company_name}</h2><p>{item.position}</p><Badge value={item.status} /><Term year={item.academic_year} semester={item.semester} /></div><button onClick={() => { setReason(''); setSelected(item.id) }}>Review placement</button></article>)}<Pagination page={page} total={state.data?.total || 0} change={setPage} /></section>{detail.data && <section className="sw-card"><h2>{detail.data.company_name}</h2><p>{detail.data.reason}</p><Badge value={detail.data.status} /><p>Partnership: {human(detail.data.partnership_status)} · {detail.data.partnership_notes}</p><p>Your decision: {human(detail.data.student_decision)}</p><label className="sw-field">Decision remarks (required when declining)<textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} /></label><div className="sw-actions"><button className="primary-button" disabled={action.busy} onClick={() => void action.run(() => studentWrite(`/direct-placements/${filePath(detail.data!.id)}/student-decision`, { decision: 'acknowledge', reason }), 'Placement acknowledged.')}>Acknowledge placement</button><button disabled={action.busy || reason.trim().length < 15} onClick={() => void action.run(() => studentWrite(`/direct-placements/${filePath(detail.data!.id)}/student-decision`, { decision: 'decline', reason }), 'Placement declined.')}>Decline placement</button></div><p>The server checks whether a decision is still allowed. Released or closed placements cannot be changed.</p><h3>Decision history</h3>{detail.data.history?.map((item, index) => <p key={item.id || index}>{human(item.action)} · {item.actor_name} · {new Date(item.created_at).toLocaleString()}<br />{item.reason || item.details?.reason || item.details?.notes}</p>)}<Link to="/student/applications">View applications</Link></section>}</>
}
