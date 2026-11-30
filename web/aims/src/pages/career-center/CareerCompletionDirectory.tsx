import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { FormDialog } from '../../components/FormDialog'
import { Icon } from '../../components/Icons'
import { apiRequest } from '../../services/apiClient'
import { completionService, type CompletionRecord } from '../../services/completionService'
import { FilePreview } from '../student/StudentUI'
import { CompletionPage } from '../shared/CompletionPage'
import './career-completion-directory.css'

const stageLabels = {
  awaiting_placement: 'Awaiting placement',
  application_in_progress: 'Application in progress',
  pre_deployment: 'Pre-deployment',
  deployment_scheduled: 'Deployment scheduled',
  active: 'Active internship',
  completion_requested: 'Completion requested',
  awaiting_acknowledgment: 'Completion awaiting coordinator acknowledgment',
  ready_to_archive: 'Ready to archive',
  completion_returned: 'Completion returned for correction',
  completed: 'Completed',
  record_conflict: 'Needs record reconciliation',
}

interface Student {
  id: string
  name: string
  student_number: string | null
  stage: keyof typeof stageLabels
  company_name: string | null
  start_date: string | null
  completed_at: string | null
  deployment_id: string | null
}
interface Coordinator { id: string; name: string; students: Student[] }
interface Program { code: string; name: string; coordinators: Coordinator[] }
interface Directory { academic_year: string; semester: string; programs: Program[] }

const dateLabel = (value: string) =>
  new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(
    new Date(value.length === 10 ? `${value}T00:00:00+08:00` : /Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`),
  )

function directoryPath(program?: string, coordinator?: string, extras?: Record<string, string>) {
  const params = new URLSearchParams({ ...(program ? { program } : {}), ...(coordinator ? { coordinator } : {}), ...extras })
  return '/career-center/completion' + (params.size ? `?${params}` : '')
}

export function CareerCompletionDirectory() {
  const [params, setParams] = useSearchParams()
  const programCode = params.get('program') ?? undefined
  const coordinatorId = params.get('coordinator') ?? undefined
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const archive = params.get('view') === 'archive'
  const linkedDeployment = params.get('deployment')
  const [openedDeployment, setOpenedDeployment] = useState<string | null>(null)
  const selectedDeployment = openedDeployment ?? linkedDeployment

  useEffect(() => {
    if (archive) return
    const controller = new AbortController()
    void apiRequest<Directory>('/api/v1/completion/career-directory', { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setDirectory(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load internship records.')
    })
    return () => controller.abort()
  }, [attempt, archive])

  if (archive) return <>
    <Link className="career-completion__back" to={directoryPath(programCode, coordinatorId)}>← Back to {coordinatorId ? 'students' : 'programs'}</Link>
    <CompletionPage role="career_center" />
  </>

  const program = directory?.programs.find(item => item.code === programCode)
  const coordinator = program?.coordinators.find(item => item.id === coordinatorId)
  const selectedStudent = coordinator?.students.find(student => student.deployment_id === selectedDeployment)
  return <section className="workspace-page career-completion">
    <div className="workspace-page-heading">
      <div><h1>Completion &amp; archive</h1>{directory && <p>AY {directory.academic_year} · Semester {directory.semester}</p>}</div>
      <Link className="outline-button" to={directoryPath(program?.code, coordinator?.id, { view: 'archive' })}>Browse archive</Link>
    </div>
    {error ? <p role="alert">{error} <button type="button" className="outline-button" onClick={() => {
      setError('')
      setAttempt(value => value + 1)
    }}>Retry</button></p> : !directory ? <p role="status">Loading programs…</p> :
      <section className="panel career-completion__panel">
        {(program || programCode) && <nav className="career-completion__trail" aria-label="Internship directory">
          <Link to={directoryPath()}>Programs</Link>
          {program && <><span aria-hidden="true">›</span>
            {coordinator ? <Link to={directoryPath(program.code)}>{program.code}</Link> : <span aria-current="page">{program.code}</span>}
          </>}
          {coordinator && <><span aria-hidden="true">›</span><span aria-current="page">{coordinator.name}</span></>}
        </nav>}
        {programCode && (!program || (coordinatorId && !coordinator)) ? <p>This selection is unavailable in the active term.</p>
          : coordinator ? <>
            <h2>{coordinator.name}’s students</h2>
            {coordinator.students.length ? <ul className="career-completion__students">
              {coordinator.students.map(student => <li key={student.id}>
                <div><h3>{student.name}</h3>{student.student_number && <p>{student.student_number}</p>}
                  {student.company_name && <p>{student.company_name}</p>}
                  {student.completed_at ? <p>Completed {dateLabel(student.completed_at)}</p>
                    : student.start_date && <p>Start date {dateLabel(student.start_date)}</p>}
                </div>
                <div className="career-completion__student-actions">
                  <strong className={`career-completion__status career-completion__status--${student.stage}`}>{stageLabels[student.stage]}</strong>
                  {student.deployment_id && <button type="button" className="outline-button" onClick={() => setOpenedDeployment(student.deployment_id)}>View record<span className="career-completion__sr-only"> for {student.name}</span></button>}
                </div>
              </li>)}
            </ul> : <p>No students are assigned to this coordinator for the active term.</p>}
          </> : program ? <>
            <h2>{program.code} coordinators</h2>
            {program.coordinators.length ? <div className="career-completion__grid">
              {program.coordinators.map(item => <Link className="career-completion__card" key={item.id} to={directoryPath(program.code, item.id)}>
                <strong>{item.name}</strong><span>{item.students.length} {item.students.length === 1 ? 'student' : 'students'}</span><Icon name="arrow" size={18} />
              </Link>)}
            </div> : <p>No coordinators are assigned to this program for the active term.</p>}
          </> : <>
            <h2>Programs</h2>
            <div className="career-completion__grid">
              {directory.programs.map(item => <Link className="career-completion__card" key={item.code} to={directoryPath(item.code)}>
                <strong>{item.code}</strong><span>{item.name}</span><Icon name="arrow" size={18} />
              </Link>)}
            </div>
          </>}
      </section>}
    {selectedDeployment && <CareerCompletionRecordDialog key={selectedDeployment} deploymentId={selectedDeployment}
      student={selectedStudent} close={() => {
        setOpenedDeployment(null)
        if (linkedDeployment) setParams(previous => {
          const next = new URLSearchParams(previous)
          next.delete('deployment')
          return next
        }, { replace: true, preventScrollReset: true })
      }} />}
  </section>
}

function CareerCompletionRecordDialog({ deploymentId, student, close }: {
  deploymentId: string
  student?: Student
  close: () => void
}) {
  const [record, setRecord] = useState<CompletionRecord | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [preview, setPreview] = useState(false)

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void completionService.detail(deploymentId, controller.signal).then(value => {
      if (!controller.signal.aborted) setRecord(value)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load this internship record.')
    })
    return () => controller.abort()
  }, [attempt, deploymentId])

  const checklist = record?.checklist
  const confirmation = record?.company_confirmation
  const confirmationStage = record?.status === 'completed_legacy' ? 'completed'
    : record?.status === 'requested' ? 'completion_requested'
    : record?.status === 'returned' ? 'completion_returned'
    : record?.status === 'company_confirmed' ? 'awaiting_acknowledgment'
    : record?.status === 'acknowledged' ? 'ready_to_archive'
    : record?.status === 'completed' ? 'completed'
    : student?.stage
  const status = confirmationStage ? stageLabels[confirmationStage] : 'Completion not requested'

  return <FormDialog wide className="career-completion__dialog" title="Internship record" close={close}>
    <ActivityViewed categories={['completion']} ready={Boolean(record)} recordIds={[deploymentId]} revision={record?.version} />
    {error ? <div role="alert"><p>{error}</p><button type="button" className="outline-button" onClick={() => {
      setError('')
      setAttempt(value => value + 1)
    }}>Retry</button></div> : !record ? <p role="status">Loading internship record…</p> :
      <div className="career-completion__record">
        <div className="career-completion__record-heading">
          <div><h3>{record.student_name}</h3><p>{record.company_name} · AY {record.academic_year} · Semester {record.semester}</p></div>
          <strong className={`career-completion__status${confirmationStage ? ` career-completion__status--${confirmationStage}` : ''}`}>{status}</strong>
        </div>
        <dl className="career-completion__facts">
          {record.student_number && <div><dt>Student number</dt><dd>{record.student_number}</dd></div>}
          <div><dt>Approved hours</dt><dd>{checklist ? `${checklist.approved_hours.toLocaleString()} h` : 'Unavailable'}{checklist?.required_hours != null && ` / ${checklist.required_hours.toLocaleString()} h`}</dd></div>
          {record.deployment_date && <div><dt>Start date</dt><dd>{dateLabel(record.deployment_date)}</dd></div>}
          {confirmation && <div><dt>Internship end</dt><dd>{dateLabel(confirmation.end_date)}</dd></div>}
          {record.approved_at && <div><dt>Archived</dt><dd>{dateLabel(record.approved_at)}</dd></div>}
        </dl>
        {confirmation && <button type="button" className="outline-button" onClick={() => setPreview(true)}>View Certificate of Completion</button>}
        {!!checklist?.items.length && <details>
          <summary>Completion checklist</summary>
          <ul>{checklist.items.map(item => <li key={item.key}>{item.label} · {item.met ? 'Satisfied' : 'Needs attention'}</li>)}</ul>
        </details>}
        <section aria-label="Decision history">
          <h4>Decision history</h4>
          {record.events?.length ? <ol className="completion-history">
            {record.events.map(event => <li key={event.id}><strong>{event.action.replaceAll('_', ' ')}</strong>
              <small>{event.actor_name} · {dateLabel(event.created_at)}</small>
              {event.reason && <p>{event.reason}</p>}
            </li>)}
          </ol> : <p>No completion decisions recorded yet.</p>}
        </section>
      </div>}
    {preview && <FilePreview path={`/completion/${encodeURIComponent(deploymentId)}/certificate`} name="Certificate of Completion.pdf" close={() => setPreview(false)} />}
  </FormDialog>
}
