import { useEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import type { UserSession } from '../../types/auth'
import { studentApi, type Onboarding } from '../../services/studentService'

/** Load the signed-in student’s coordinator assignment. */
type CoordinatorAssignment = Onboarding['coordinator_assignment']

export function StudentOnboardingGate({ session, onLogout, children }: { session: UserSession; onLogout: () => void; children: (assignment?: CoordinatorAssignment) => ReactNode }) {
  const { pathname } = useLocation()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; assignment?: CoordinatorAssignment; error?: string } | null>(null)
  const key = `${session.accessToken}|${pathname}`

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    void studentApi<Onboarding>('/onboarding/me', { signal }).then(status => {
      if (!controller.signal.aborted) setResult({ key, assignment: status?.coordinator_assignment })
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key, error: 'We could not confirm your account access. Please retry.' })
    })
    return () => controller.abort()
  }, [key, revision])

  useEffect(() => {
    const refresh = () => { if (document.visibilityState !== 'hidden') setRevision(v => v + 1) }
    const timer = window.setInterval(refresh, 30000)
    window.addEventListener('focus', refresh)
    window.addEventListener('aims-workflow-changed', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('aims-workflow-changed', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [])

  if (result?.key !== key) return <main className="dashboard-loading"><span className="loading-spinner" /><p>Checking your account…</p></main>
  if (result.error) return <main className="dashboard-error"><div><h1>Account status unavailable</h1><p role="alert">{result.error}</p><button className="primary-button" onClick={() => setRevision(v => v + 1)}>Retry</button><button className="text-button" onClick={onLogout}>Sign out</button></div></main>
  return children(result.assignment)
}
