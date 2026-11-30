import { AcademicRequirements } from './AcademicRequirements'
import { useEffect, useState } from 'react'
import { apiRequest } from '../../services/apiClient'
import type { UserSession } from '../../types/auth'
import type { AdminUser } from '../../types/dashboard'

export const ADMIN_LANDING_KEY = 'aims.admin.settings.landing'
export type AdminLandingSection = 'dashboard' | 'users' | 'assignments' | 'announcements'
const sections: AdminLandingSection[] = ['dashboard', 'users', 'assignments', 'announcements']
export function readAdminLandingPage(): AdminLandingSection {
  try {
    const saved = localStorage.getItem(ADMIN_LANDING_KEY)
    if (saved === 'notifications') return 'announcements'
    return sections.includes(saved as AdminLandingSection) ? saved as AdminLandingSection : 'dashboard'
  } catch { return 'dashboard' }
}
export function saveAdminLandingPage(section: AdminLandingSection) { localStorage.setItem(ADMIN_LANDING_KEY, section) }
function OfficialSchoolName() {
  const path = '/api/v1/academic-requirements/school'
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void apiRequest<{ school_name: string }>(path, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setName(result.school_name) })
      .catch(() => { if (!controller.signal.aborted) setError('Could not load the school name. Refresh to try again.') })
    return () => controller.abort()
  }, [])
  return <section className="panel aims-settings-panel">
    <h2>School information</h2>
    <form className="account-form" onSubmit={async event => {
      event.preventDefault()
      if (busy) return
      setBusy(true)
      setError('')
      setSaved(false)
      try {
        const result = await apiRequest<{ school_name: string }>(path, { method: 'PUT', body: JSON.stringify({ school_name: name.trim() }) })
        setName(result.school_name)
        setSaved(true)
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the school name.') }
      finally { setBusy(false) }
    }}>
      <label>Official school name<input required maxLength={250} value={name} onChange={event => { setName(event.target.value); setSaved(false) }} disabled={busy} /></label>
      <button className="primary-button" type="submit" disabled={busy || !name.trim()}>Save school name</button>
      {saved && <p role="status">School name saved.</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  </section>
}

interface SettingsPageProps { session: UserSession; users: AdminUser[]; usersLoading: boolean; usersError: string; onLogout: () => void }
export function SettingsPage({ session }: SettingsPageProps) {
  const [landing, setLanding] = useState(readAdminLandingPage)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  return <><section className="panel aims-settings-panel"><h2>Default landing page</h2><p>Choose which page opens in this browser, {session.name}.</p><label className="account-form">Landing page<select value={landing} onChange={event => {
    const next = event.target.value as AdminLandingSection
    try { saveAdminLandingPage(next); setLanding(next); setMessage('Landing page saved.'); setError('') }
    catch { setError('Your browser is blocking preference storage.') }
  }}><option value="dashboard">Dashboard</option><option value="users">Users</option><option value="assignments">Assignments</option><option value="announcements">Announcements</option></select></label>{message && <p role="status">{message}</p>}{error && <p role="alert">{error}</p>}</section><OfficialSchoolName /><AcademicRequirements /></>
}
