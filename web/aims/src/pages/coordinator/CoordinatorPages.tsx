import { CompletionPage } from '../shared/CompletionPage'
import { DirectPlacementsPage } from '../shared/DirectPlacementsPage'
import { DocumentTemplatesPage } from './DocumentTemplatesPage'

import type { DashboardData } from '../../types/dashboard'
import type { UserSession } from '../../types/auth'

import {
  AccountSettingsPage,
  HelpCenterPage,
} from '../shared/UtilityPages'

import { DepartmentOverviewPage } from './DepartmentOverviewPage'
import { CoordinatorDashboardPage } from './CoordinatorDashboardPage'
import { StudentsPage } from './StudentsPage'
import { HistoricalStudentsPage } from './HistoricalStudentsPage'
import { CoordinatorCompaniesPage } from './CoordinatorCompaniesPage'
import { ApplicationsPage } from './ApplicationsPage'
import { InternshipDocumentReviewPage } from './InternshipDocumentReviewPage'
import { NotificationsPage } from './NotificationsPage'

interface CoordinatorPagesProps {
  section: string
  session: UserSession
  data: DashboardData
  onLogout: () => void
  onNavigate: (section: string) => void
}

export function CoordinatorPages({
  section,
  session,
  data,
  onLogout,
  onNavigate,
}: CoordinatorPagesProps) {
  switch (section) {
    case 'department-overview':
      return <DepartmentOverviewPage />

    case 'completion':
      return <CompletionPage role="coordinator" />

    case 'direct-placements':
      return <DirectPlacementsPage role="coordinator" />

    case 'dashboard':
      return (
        <CoordinatorDashboardPage
          data={data}
          name={session.name}
          onNavigate={onNavigate}
        />
      )

    case 'document-templates':
      return <DocumentTemplatesPage />

    case 'students':
      return <StudentsPage />

    case 'historical-students':
      return (
        <HistoricalStudentsPage
          onNavigate={onNavigate}
        />
      )

    case 'companies':
      return <CoordinatorCompaniesPage />

    case 'applications':
      return <ApplicationsPage />

    case 'document-verification':
      return <InternshipDocumentReviewPage />

    case 'notifications':
      return <NotificationsPage />

    case 'settings':
      return (
        <AccountSettingsPage
          session={session}
          onLogout={onLogout}
        />
      )

    case 'help-center':
      return <HelpCenterPage session={session} />

    default:
      return (
        <CoordinatorDashboardPage
          data={data}
          name={session.name}
          onNavigate={onNavigate}
        />
      )
  }
}
