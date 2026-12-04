import { Link } from 'react-router-dom'
import { Icon } from '../../components/Icons'

const actions = [
  { tour: 'company', label: 'Find a company', description: 'Browse internship partners', path: 'companies', icon: 'briefcase' },
  { tour: 'documents', label: 'Upload document', description: 'Submit requirements', path: 'documents?type=resume', icon: 'file' },
  { tour: 'attendance', label: 'Submit DTR', description: 'Log your daily time', path: 'attendance#student-attendance-entry', icon: 'clock' },
  { tour: 'journals', label: 'Weekly journal', description: 'Submit your journal', path: 'journals', icon: 'book' },
] as const

export function StudentQuickActions() {
  return <section aria-labelledby="student-quick-actions-heading">
    <h2 id="student-quick-actions-heading">Quick Actions</h2>
    <div className="sw-quick-actions">
      {actions.map(action => <Link key={action.path} className="sw-card sw-quick-action"
        data-student-tour={action.tour}
        to={`/student/${action.path}`}>
        <span className="sw-nav-icon"><Icon name={action.icon} size={20} /></span>
        <span><strong>{action.label}</strong><small>{action.description}</small></span>
      </Link>)}
    </div>
  </section>
}
