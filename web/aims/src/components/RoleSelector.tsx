import { Link } from 'react-router-dom'
import { AuthIdentity } from './AuthIdentity'
import { Icon } from './Icons'
import { roleDescriptions, roleLabels, roles } from '../types/auth'
import type { UserRole } from '../types/auth'
import { AimsPolicyLinks } from '../pages/student/StudentSignupPolicies'

interface RoleSelectorProps { onSelectRole: (role: UserRole) => void }
const roleIcons: Record<UserRole, 'users' | 'briefcase' | 'chart' | 'settings'> = {
  student: 'users', coordinator: 'users', department_head: 'chart', dean: 'chart', career_center: 'briefcase', company: 'briefcase', admin: 'settings',
}

export function RoleSelector({ onSelectRole }: RoleSelectorProps) {
  return (
    <main className="citc-auth citc-role-selector">
      <AuthIdentity />
      <section className="citc-workspace" aria-labelledby="workspace-heading">
        <header className="citc-workspace-top"><span>CITC INTERNSHIP PORTAL</span><span className="citc-access-label"><span />Authorized access</span></header>
        <div className="citc-workspace-content">
          <p className="citc-overline">CHOOSE YOUR ROLE</p>
          <h1 id="workspace-heading">Welcome to AIMS<span>.</span></h1>
          <div className="citc-role-intro">
            <p className="citc-intro">One internship journey. A shared commitment.</p>
            <Link className="citc-guest-link" to="/guest">Explore as guest <Icon name="arrow" size={16} /></Link>
          </div>
          <div className="citc-role-list">
            {roles.map((role, index) => (
              <button className="citc-role" type="button" key={role} onClick={() => onSelectRole(role)}>
                <span className="citc-role-icon"><Icon name={roleIcons[role]} size={22} /></span>
                <span className="citc-role-copy"><strong>{roleLabels[role]}</strong><small>{roleDescriptions[role]}</small></span>
                <span className="citc-role-number" aria-hidden="true">0{index + 1}</span><Icon name="arrow" size={19} />
              </button>
            ))}
          </div>
          <p className="citc-student-note"><Icon name="users" size={18} /><span>Students can use <strong>web or mobile</strong> with the same account. Contact your coordinator for access.</span></p>
          <AimsPolicyLinks />
        </div>
        <footer className="citc-auth-footer"><span>© {new Date().getFullYear()} USTP · CITC</span><span>Academic Internship Management System</span></footer>
      </section>
    </main>
  )
}
