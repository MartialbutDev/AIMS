import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { apiRequest } from '../../services/apiClient'
import './account-editor.css'

export function CompanyInvitationPage() {
  const [urlToken] = useState(() => new URLSearchParams(window.location.hash.slice(1)).get('token') || '')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const validToken = /^[A-Za-z0-9_-]{43}$/.test(urlToken)

  useEffect(() => {
    if (window.location.hash) window.history.replaceState(window.history.state, '', window.location.pathname)
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !validToken || message) return
    setError('')
    if (password !== confirm) {
      setError('The passwords do not match.')
      return
    }
    setBusy(true)
    try {
      const result = await apiRequest<{ message: string }>('/api/v1/auth/company-supervisor-invitations/accept', {
        method: 'POST', body: JSON.stringify({ token: urlToken, password }),
      })
      setMessage(result.message)
      setPassword('')
      setConfirm('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not activate your account.')
    } finally {
      setBusy(false)
    }
  }

  return <main style={{ minHeight: '100dvh', background: '#0b0b2f', padding: '40px 20px',
    boxSizing: 'border-box', display: 'grid', placeItems: 'center' }}>
    <form className="panel account-form" style={{ width: 'min(100%, 460px)', boxSizing: 'border-box',
      background: '#fff', borderTop: '4px solid #ffcf40' }} onSubmit={submit}>
      <h1>Activate your company account</h1>
      {error && <p role="alert" className="account-error">{error}</p>}
      {message ? <p role="status">{message}</p> : validToken ? <>
        <p>Set a password to activate your Company Supervisor account.</p>
        <label>Password<input type="password" autoComplete="new-password" required minLength={8} maxLength={128}
          value={password} onChange={event => setPassword(event.target.value)} disabled={busy} /></label>
        <label>Confirm password<input type="password" autoComplete="new-password" required maxLength={128}
          value={confirm} onChange={event => setConfirm(event.target.value)} disabled={busy} /></label>
        <button className="primary-button" disabled={busy}>{busy ? 'Activating…' : 'Set password and activate'}</button>
      </> : <p>Open the complete invitation link from your email or ask Career Center for a new invitation.</p>}
      <Link to="/login/company">Company sign-in</Link>
    </form>
  </main>
}
