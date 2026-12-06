import { useState } from 'react'
import { downloadForm } from '../../services/documentTemplateService'
import { Link } from 'react-router-dom'
import { StudentQuickActions } from './StudentQuickActions'
import { StudentJourneyTracker } from './StudentJourneyTracker'
import { StudentHoursChart } from './StudentHoursChart'
import { ActivityViewed, ActivityBadges } from '../../components/ActivityIndicators'
import { studentApi, type Eligibility, type DtrSummary, type Activity, type ReportSummary, type Weekly, type Deployment } from '../../services/studentService'
import { Badge, Empty, Heading, Loading, Notice, StudentLink, Term } from './StudentUI'
import { useStudentLoad } from './studentHooks'

export function StudentOverview() {
  const state = useStudentLoad(async () => { const [summary, hours, eligibility, activity] = await Promise.all([studentApi<ReportSummary>('/reports/summary'), studentApi<DtrSummary>('/dtr/summary'), studentApi<Eligibility>('/applications/eligibility'), studentApi<Activity[]>('/reports/recent-activity?limit=5')]); return { summary, hours, eligibility, activity } })
  return <><Heading title="Internship overview"><div className="sw-actions"><Link className="sw-link student-tour-applications" to="/student/applications" data-student-tour="applications">Applications</Link><StudentLink to="reports">View reports & activity</StudentLink></div></Heading><Notice error={state.error} /><StudentQuickActions />{state.loading && <Loading />}{state.data && <><Term year={state.data.summary.academic_year} semester={state.data.summary.semester} /><StudentJourneyTracker term={{ academic_year: state.data.summary.academic_year, semester: state.data.summary.semester }} /><section className="sw-hero"><div><h2>Internship records</h2><p>Keep your attendance and weekly journals up to date.</p><StudentLink to="attendance">Attendance</StudentLink><StudentLink to="journals">Weekly journals</StudentLink></div><div className="sw-progress"><strong>{state.data.hours.total_hours}h</strong><span>approved internship hours</span>{state.data.hours.required_hours == null ? <p>Required hours awaiting configuration{state.data.hours.program_notice && <><br />{state.data.hours.program_notice}</>}</p> : <><progress max="100" value={state.data.hours.progress_percent ?? 0} /><p>{state.data.hours.progress_percent}% complete · {state.data.hours.demo_minutes ? 'Demo target: ' + state.data.hours.demo_minutes + ' min' : state.data.hours.required_hours + ' required hours'}</p></>}<StudentLink to="completion">Completion & archive <ActivityBadges compact categories={['completion']} /></StudentLink></div></section><div className="sw-stats sw-dashboard-stats">{[['Applications', state.data.summary.applications, 'applications'], ['Documents', state.data.summary.documents, 'documents'], ['Attendance records', state.data.summary.dtr_count, 'attendance'], ['Weekly journals', state.data.summary.journals, 'journals']].map(([name, count, path]) => <section className="sw-card" key={name}><span>{name}</span><strong>{count}</strong><StudentLink to={String(path)}>View records</StudentLink></section>)}</div><StudentHoursChart /><section className="sw-card"><h2>Recent activity</h2>{state.data.activity.length ? state.data.activity.map(item => <article className="sw-row" key={item.id}><strong>{item.title}</strong><p>{item.description}</p><Badge value={item.status} /><small>{new Date(item.created_at).toLocaleString()}</small></article>) : <Empty>Your internship activity will appear here.</Empty>}</section></>}</>
}
function StudentContractTemplate({ form }: { form: Deployment['contract_template'] }) {
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')
  async function download() {
    if (!form || downloading) return
    setDownloading(true)
    setError('')
    try { await downloadForm(form) }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not download the template.') }
    finally { setDownloading(false) }
  }
  return <section className="sw-card" aria-label="Internship Contract">
    <h2>Internship Contract</h2>
    {form ? <>
      <p><strong>{form.title}</strong> · Word · Version {form.version}</p>
      <ol>
        <li>Fill in your student details in the Word document.</li>
        <li>Work with your coordinator and host company to confirm the placement details and prepare the Internship Plan.</li>
        <li>Collect the required signatures and upload the signed contract as a PDF.</li>
      </ol>
      <p className="sw-preserve">{form.instructions}</p>
      <div className="sw-actions">
        <button className="primary-button" type="button" disabled={downloading} onClick={() => void download()}>{downloading ? 'Downloading…' : 'Download contract template'}</button>
        <StudentLink to="documents?type=internship_plan_contract">Upload signed PDF</StudentLink>
      </div>
      {error && <p role="alert">{error}</p>}
    </> : <p>Your coordinator will select the official template for this placement.</p>}
  </section>
}

export function StudentPreDeployment() {
  const state = useStudentLoad(() => studentApi<{ deployment: Deployment | null }>('/deployments/my'))
  const deployment = state.data?.deployment
  const acceptance = deployment?.checklist?.acceptance_letter_status
  const requirementsReady = deployment?.checklist?.ready_for_deployment
  const documentStatus = { missing: 'Missing', pending: 'Awaiting review', rejected: 'Needs correction', verified: 'Verified' }
  return <><ActivityViewed categories={['deployment']} revision={state.data?.deployment?.status} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.deployment ? [state.data.deployment.id] : []} /><Heading title="Pre-deployment checklist" description="Complete your requirements, then await deployment approval." /><Notice error={state.error} />{state.loading ? <Loading /> : !state.data?.deployment ? <section className="sw-card"><Empty>Your checklist opens when a company accepts your application.</Empty><StudentLink to="applications">View application progress</StudentLink></section> : <>{deployment?.status.toLowerCase() === 'pre_deployment' && <StudentContractTemplate form={deployment.contract_template} />}<section className="sw-card"><Term year={state.data.deployment.academic_year} semester={state.data.deployment.semester} /><h2>Deployment status</h2><Badge value={state.data.deployment.status} /><p>{state.data.deployment.status.toLowerCase() === 'completed' ? 'Your internship is complete. This checklist is read-only.' : state.data.deployment.status.toLowerCase() === 'cancelled' ? 'This deployment was cancelled. Contact your coordinator for guidance.' : state.data.deployment.status.toLowerCase() === 'deployed' ? (deployment?.attendance_available === false ? 'Deployment approved. Attendance and journals open on your confirmed start date.' : 'Deployment approved. You can record attendance and journals.') : requirementsReady ? 'Requirements approved. Awaiting deployment approval.' : 'Upload missing requirements or follow the review feedback.'}</p><ul className="sw-checklist">{state.data.deployment.checklist?.items.map(item => <li key={item.document_type}><div><strong>{item.label}</strong><small>{item.required ? 'Required' : 'Optional'}</small></div><Badge value={item.status} /><StudentLink to={`documents?type=${item.document_type}`}>View / upload</StudentLink></li>)}{acceptance && <li><div><strong>Company Acceptance Letter</strong><small>{deployment?.status.toLowerCase() === 'pre_deployment' ? 'Required before deployment' : 'Required before internship completion'}</small></div><Badge value={documentStatus[acceptance]} /><StudentLink to={`applications?id=${encodeURIComponent(state.data.deployment.application_id)}`}>View acceptance letter</StudentLink></li>}</ul>{deployment?.deployment_date && <p>Confirmed start date: <time dateTime={deployment.deployment_date}>{new Intl.DateTimeFormat('en-PH', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(deployment.deployment_date + 'T00:00:00Z'))}</time></p>}{deployment?.reporting_instructions && <p className="sw-preserve">{deployment.reporting_instructions}</p>}{state.data.deployment.confirmed_at && <p>Approved on: {new Date(state.data.deployment.confirmed_at).toLocaleString()}</p>}{state.data.deployment.status.toLowerCase() === 'deployed' && deployment?.attendance_available !== false ? <StudentLink to="attendance">Open attendance</StudentLink> : <p className="student-upload-hint">Attendance opens on the confirmed start date.</p>}</section></>}</>
}
export function StudentReports() {
  const state = useStudentLoad(async () => { const [summary, weekly, activity] = await Promise.all([studentApi<ReportSummary>('/reports/summary'), studentApi<Weekly[]>('/reports/weekly-progress?weeks=8'), studentApi<Activity[]>('/reports/recent-activity?limit=30')]); return { summary, weekly, activity } })
  return <><Heading title="Reports & activity" description="Your current-term progress, based on the same records used by your coordinator." /><Notice error={state.error} />{state.loading && <Loading />}{state.data && <><Term year={state.data.summary.academic_year} semester={state.data.summary.semester} /><section className="sw-card"><h2>Weekly activity</h2><p>Attendance, journal and application records created each week.</p><div className="sw-chart">{state.data.weekly.map((week, i) => <div key={i}><span>{week.week}</span><div>{(['dtr', 'journals', 'applications'] as const).map((key, n) => <div className={`sw-bar bar-${n}`} key={key} style={{ width: `${Math.max(0, week[key]) / Math.max(1, ...state.data!.weekly.flatMap(w => [w.dtr, w.journals, w.applications])) * 100}%` }} aria-label={`${key}: ${week[key]}`} />)}</div><small>{week.dtr} DTR · {week.journals} journals · {week.applications} applications</small></div>)}</div></section><section className="sw-card"><h2>Activity history</h2>{state.data.activity.length ? state.data.activity.map(item => <article className="sw-row" key={item.id}><strong>{item.title}</strong><p>{item.description}</p><Badge value={item.status} /><small>{new Date(item.created_at).toLocaleString()}</small></article>) : <Empty>No activity yet.</Empty>}<StudentLink to="attendance">Download attendance reports</StudentLink></section></>}</>
}
