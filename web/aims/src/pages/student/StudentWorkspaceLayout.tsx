import type { ReactNode } from 'react'
import { useWorkspaceNavigation } from '../../hooks/useWorkspaceNavigation'
import { Link, useSearchParams } from 'react-router-dom'
import { Brand } from '../../components/Brand'
import { Icon } from '../../components/Icons'
import { ActivityBadges, PageActivity, type ActivityCategory } from '../../components/ActivityIndicators'
import { sectionCategories } from '../../services/activitySections'
import { navigation, type NavigationLink } from './studentNavigation'
import './student.css'

const pageGroups: Record<string, string> = {
  companies: 'applications', 'direct-placements': 'applications', 'pre-deployment': 'applications',
  onboarding: 'documents', forms: 'documents',
  completion: 'profile', reports: 'dashboard',
}
const pageTitles: Record<string, string> = {
  dashboard: 'Dashboard', applications: 'Applications', companies: 'Partner companies',
  'direct-placements': 'School-arranged placements', 'pre-deployment': 'Pre-deployment',
  documents: 'Documents', onboarding: 'Eligibility & onboarding', forms: 'Approved forms',
  attendance: 'Attendance & corrections', journals: 'Weekly journals', reports: 'Reports & activity',
  profile: 'Profile', completion: 'Completion & archive', settings: 'Settings', 'help-center': 'Help & about AIMS',
}
const relatedPages: Record<string, { label: string; links: NavigationLink[] }> = {
  applications: { label: 'Application tools', links: [['applications', 'My applications', 'briefcase'], ['companies', 'Find a company', 'building'], ['direct-placements', 'School-arranged placements', 'users'], ['pre-deployment', 'Pre-deployment checklist', 'clipboard']] },
  documents: { label: 'Document tools', links: [['documents', 'My documents', 'file'], ['forms', 'Download approved forms', 'download']] },
}
const navigationActivity: Record<string, ActivityCategory[]> = {
  profile: ['completion'],
  applications: ['applications', 'acceptance_letters', 'company_requests', 'placements', 'deployment'],
  documents: ['documents', 'onboarding', 'forms', 'assignments'],
}

function RelatedPages({ section, parent, base }: { section: string; parent: string; base: string }) {
  const group = relatedPages[parent]
  if (!group) return null
  return <nav className="sw-related" aria-label={group.label}>
    <span>{group.label}</span>
    <div>{group.links.map(([slug, label, icon]) => (
      <Link key={slug} to={`${base}/${slug}`} aria-current={section === slug ? 'page' : undefined}>
        <Icon name={icon} size={17} />
        <span className="sw-nav-label">{label}</span>
        <ActivityBadges compact categories={sectionCategories[slug] || []} />
      </Link>
    ))}</div>
  </nav>
}

export function StudentWorkspaceLayout({ section, account, topbar, onNavigation, children }: {
  section: string
  account: ReactNode
  topbar: ReactNode
  onNavigation?: () => void
  children: ReactNode
}) {
  const nav = useWorkspaceNavigation('(max-width: 850px)')
  const [searchParams] = useSearchParams()
  const base = '/student'
  const settingsTab = searchParams.get('tab') === 'notifications' ? 'notifications' : undefined
  const title = pageTitles[section] || (section === 'notifications' ? 'Notifications' : 'Dashboard')
  const parent = pageGroups[section] || section

  return <div className={`sw-workspace${nav.desktopCollapsed ? ' workspace-nav-collapsed' : ''}`}>
    <a className="sw-skip" href="#sw-content" inert={nav.drawerOpen}>Skip to content</a>
    {nav.drawerOpen && <button type="button" className="sw-scrim" tabIndex={-1} aria-label="Close navigation" onClick={nav.closeDrawer} />}
    <aside className={`sw-sidebar${nav.drawerOpen ? ' open' : ''}`} id="sw-navigation" inert={!nav.expanded}>
      <div className="sw-sidebar-brand">
        <Brand />
        <button type="button" className="sw-mobile-close" ref={nav.closeRef} aria-label="Close navigation" onClick={nav.closeDrawer}><Icon name="close" size={20} /></button>
      </div>
      {account}
      <nav aria-label="Student navigation">
        {navigation.map(group => <div key={group.title}>
          <p>{group.title}</p>
          {group.links.map(([slug, label, icon, tab]) => {
            const to = `${base}/${slug}${tab ? '?tab=notifications' : ''}`
            const active = parent === slug && (slug !== 'settings' || settingsTab === tab)
            return <Link key={to} to={to} data-student-tour={slug === 'profile' ? 'profile' : undefined}
              className={active ? 'active' : undefined}
              aria-current={active ? (section === slug ? 'page' : 'location') : undefined}
              onClick={() => { nav.closeDrawer(); onNavigation?.() }}>
              <span className="sw-nav-icon"><Icon name={icon} size={18} /></span>
              <span className="sw-nav-label">{label}</span>
              <ActivityBadges compact categories={navigationActivity[slug] || sectionCategories[slug] || []} />
            </Link>
          })}
        </div>)}
      </nav>
    </aside>
    <div className="sw-main" inert={nav.drawerOpen}>
      <header className="sw-topbar">
        <button type="button" className="workspace-nav-toggle" ref={nav.toggleRef} aria-label={nav.label} title={nav.label} aria-controls="sw-navigation" aria-expanded={nav.expanded} onClick={nav.toggle}><Icon name="menu" size={22} /></button>
        <div><span>USTP · CITC</span><strong>{title}</strong></div>
        <div className="sw-topbar-actions">
          {topbar}
        </div>
      </header>
      <main className="sw-content" id="sw-content" key={section}>
        {parent !== section && <Link className="sw-back-link" to={`${base}/${parent}`}>← Back to {pageTitles[parent]}</Link>}
        <RelatedPages section={section} parent={parent} base={base} />
        <PageActivity section={section} />
        {children}
      </main><footer className="sw-footer">Academic Internship Management System · CITC, USTP Cagayan de Oro</footer></div></div>
}
