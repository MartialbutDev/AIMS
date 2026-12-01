import { genderLabel, type Gender } from '../../types/profile'
import { AccountMenu } from '../../components/AccountMenu'
import { AccountAvatar } from '../../components/AccountAvatar'
import { ApiResponseError } from '../../services/apiClient'
import { StudentFirstTour, StudentUserGuide } from './StudentLearning'
import { AimsPolicyLinks } from './StudentSignupPolicies'
import { updateCurrentSession } from '../../services/sessionStorage'
import { StudentOnboardingGate } from './StudentOnboardingGate'
import { ActivityProvider, ActivityBadges } from '../../components/ActivityIndicators'
import { useEffect, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { SidebarAccount } from '../../components/SidebarAccount'
import { NotificationCenter } from '../../components/NotificationCenter'
import { WorkspaceSettings } from '../shared/WorkspaceSettings'
import { CompletionPage } from '../shared/CompletionPage'
import type { UserSession } from '../../types/auth'
import { studentApi, studentWrite, type Onboarding } from '../../services/studentService'
import { StudentApplications, StudentCompanies, StudentPlacements } from './StudentApplications'
import { StudentDocuments, StudentForms } from './StudentDocuments'
import { StudentAttendance } from './StudentAttendance'
import { StudentJournals } from './StudentJournals'
import { StudentOverview, StudentPreDeployment, StudentReports } from './StudentProgress'
import { Heading, Notice, StudentLink } from './StudentUI'
import { useStudentAction, useStudentLoad } from './studentHooks'
import { StudentWorkspaceLayout } from './StudentWorkspaceLayout'

export function StudentWorkspace(props: { session: UserSession; onLogout: () => void }) {
  return <StudentOnboardingGate session={props.session} onLogout={props.onLogout}>
    {(assignment) => <ActivityProvider key={props.session.accessToken} session={props.session}>
      <StudentWorkspaceShell {...props} assignment={assignment} />
    </ActivityProvider>}
  </StudentOnboardingGate>
}

type CoordinatorAssignment = Onboarding['coordinator_assignment']

function StudentWorkspaceShell({ session, onLogout, assignment }: { session: UserSession; onLogout: () => void; assignment?: CoordinatorAssignment }) {
  const { section = 'dashboard' } = useParams(), [notifications, setNotifications] = useState(false)
  const navigate = useNavigate()
  let content
  switch (section) {
    case 'onboarding': content = <Navigate to="/student/dashboard" replace />; break
    case 'companies': content = <StudentCompanies />; break
    case 'applications': content = <StudentApplications />; break
    case 'direct-placements': content = <StudentPlacements />; break
    case 'documents': content = <StudentDocuments email={session.email} />; break
    case 'forms': content = <StudentForms />; break
    case 'pre-deployment': content = <StudentPreDeployment />; break
    case 'attendance': content = <StudentAttendance />; break
    case 'journals': content = <StudentJournals />; break
    case 'reports': content = <StudentReports />; break
    case 'completion': content = <CompletionPage role="student" />; break
    case 'profile': content = <StudentProfile session={session} assignment={assignment} />; break
    case 'settings': content = <WorkspaceSettings session={session} onLogout={onLogout} />; break
    case 'help-center': content = <><StudentHelp /></>; break
    default: content = <><StudentFirstTour account={session.email} /><StudentOverview /></>
  }
  return <StudentWorkspaceLayout section={section}
    account={<SidebarAccount session={session} />}
    onNavigation={() => setNotifications(false)}
    topbar={<>
      <NotificationCenter session={session} open={notifications} onOpenChange={setNotifications} onSettings={() => navigate('/student/settings?tab=notifications')} />
      <AccountMenu session={session} onLogout={onLogout} notificationsOpen={notifications} onOpen={() => setNotifications(false)} />
    </>}>{content}</StudentWorkspaceLayout>
}
interface Profile { first_name: string; middle_name?: string; last_name: string; email: string; student_id: string; phone?: string; gender?: Gender | null; avatar_url?: string }
function StudentCoordinatorCard({ assignment }: { assignment?: CoordinatorAssignment }) {
  const name = assignment?.status === 'assigned' ? assignment.coordinator_name?.trim() : undefined
  const pending = assignment?.status === 'pending_assignment'
  const awaitingOnboarding = assignment?.status === 'not_eligible'
  const label = name || (pending ? 'Assignment pending' : awaitingOnboarding ? 'Not assigned yet' : 'Assignment unavailable')

  return <section className="sw-card" aria-labelledby="student-profile-coordinator">
    <h2 id="student-profile-coordinator">Internship coordinator</h2>
    <p><strong>{label}</strong></p>
  </section>
}

function StudentProfile({ session, assignment }: { session: UserSession; assignment?: CoordinatorAssignment }) {
  const state = useStudentLoad(() => studentApi<Profile>('/auth/me')), action = useStudentAction(state.refresh)
  useEffect(() => {
    if (state.data) updateCurrentSession(session.accessToken, { avatarPath: state.data.avatar_url ?? null })
  }, [state.data, session.accessToken])
  const avatar = session.avatarPath
  return <><Heading title="Your profile" description="Your academic identity, account and completed internship records." /><Notice error={state.error || action.error} message={action.message} /><div className="sw-two-col"><section className="sw-card sw-profile"><AccountAvatar className="sw-profile-avatar" session={session} /><h2>{state.data ? [state.data.first_name, state.data.middle_name, state.data.last_name].filter(Boolean).join(' ') : session.name}</h2><p>{session.email}</p><dl><dt>Student number</dt><dd>{state.data?.student_id || '—'}</dd><dt>Phone</dt><dd>{state.data?.phone || 'Not provided'}</dd><dt>Gender</dt><dd>{state.loading ? '—' : state.data ? genderLabel(state.data.gender) : 'Unavailable'}</dd></dl><form className="sw-form" onSubmit={e => { e.preventDefault(); const form = e.currentTarget; void action.run(async () => {
    const result = await studentWrite<{ avatar_url: string }>('/users/avatar', new FormData(form))
    updateCurrentSession(session.accessToken, { avatarPath: result.avatar_url })
  }, 'Profile photo updated.').then(ok => { if (ok) form.reset() }) }}><label>Profile photo<input type="file" name="file" accept="image/jpeg,image/png" required disabled={action.busy || state.loading} /></label><div className="sw-profile-photo-actions"><button type="submit" className="primary-button" disabled={action.busy || state.loading}>Update photo</button>{avatar && <button type="button" className="sw-danger" disabled={action.busy || state.loading} onClick={() => void action.run(async () => {
    try {
      await studentWrite('/users/avatar', undefined, 'DELETE')
    } catch (error) {
      if (!(error instanceof ApiResponseError) || error.status !== 404) throw error
    }
    updateCurrentSession(session.accessToken, { avatarPath: null })
  }, 'Profile photo removed.')}>Remove photo</button>}</div></form><div className="sw-profile-account-link"><StudentLink to="settings">Edit profile & account security</StudentLink></div></section><div><StudentCoordinatorCard assignment={assignment} /><section className="sw-card"><p className="sw-eyebrow">YOUR ACADEMIC RECORD</p><h2>Completion & archive</h2><p>Review your completion checklist, request final confirmation and access your archived internship records.</p><StudentLink to="completion">Open completion & archive <ActivityBadges categories={['completion']} /></StudentLink><hr /><h2>Account & preferences</h2><StudentLink to="settings">Password, sessions & notification settings</StudentLink><StudentLink to="help-center">Help & about AIMS</StudentLink></section></div></div></>
}
function StudentHelp() {
  return <>
    <Heading title="Help & about AIMS" description="Find guidance for your CITC internship at USTP Cagayan de Oro." />
    <StudentUserGuide />
    <div className="sw-two-col">
      <section className="sw-card">
        <h2>When something needs attention</h2>
        <details><summary>My document is pending or rejected</summary><p>Check the review notes in Documents. Your current approved file stays active while a replacement is reviewed.</p></details>
        <details><summary>A submission failed or the connection dropped</summary><p>Refresh the relevant record list and check whether your submission appears before trying again.</p></details>
        <details><summary>Who can help?</summary><p>Contact your coordinator for internship requirements and reviews. Contact Career Center for company partnership questions or the AIMS administrator for account access. Include the screen and error when reporting a problem. Keep passwords and one-time codes private.</p></details>
      </section>
      <section className="sw-card">
        <h2>About AIMS</h2>
        <p>The Academic Internship Management System helps CITC students find placements, submit documents, track attendance and journals, and access completed internship records. Students use the same account on web and mobile. Guests can browse companies accepting interns.</p>
        <p>Coordinators create student accounts and review assigned interns. Department Heads and the Dean review internship progress and sign school letters. Career Center manages partner companies, agreements and supervisor access. Company supervisors review applicants, attendance and completion. Administrators manage system accounts and academic settings.</p>
        <StudentLink to="settings">Active sessions & notifications</StudentLink>
        <AimsPolicyLinks />
      </section>
    </div>
  </>
}
