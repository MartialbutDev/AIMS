import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { AuthIdentity } from './AuthIdentity'
import { Icon } from './Icons'
import { AimsPolicyLinks } from '../pages/student/StudentSignupPolicies'

interface SignInFormProps {
  isSigningIn: boolean
  reauthenticate?: boolean
  onLogin: (loginIdentifier: string, password: string, keepSignedIn: boolean) => Promise<void>
}

export function SignInForm({ isSigningIn, reauthenticate, onLogin }: SignInFormProps) {
  const [loginIdentifier, setLoginIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [keepSignedIn, setKeepSignedIn] = useState(false)
  const submitting = useRef(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (isSigningIn || submitting.current) return
    submitting.current = true
    setError('')
    try { await onLogin(loginIdentifier, password, keepSignedIn) }
    catch (loginError) { setError(loginError instanceof Error ? loginError.message : 'We could not sign you in. Please try again.') }
    finally { submitting.current = false }
  }

  return (
    <main className="citc-auth citc-sign-in-page">
      <AuthIdentity />
      <section className="citc-workspace" aria-labelledby="login-heading">
        <header className="citc-workspace-top"><span>CITC INTERNSHIP PORTAL</span><span className="citc-access-label"><span />Authorized access</span></header>
        <div className="citc-workspace-content citc-login-content">
          <h1 id="login-heading">Sign in to AIMS<span>.</span></h1>
          {reauthenticate && <p className="citc-login-error" role="status">Your session ended. Sign in again to return to your page.</p>}
          <form className="citc-login-form" onSubmit={handleSubmit} aria-busy={isSigningIn}>
            <label htmlFor="login-identifier">Email or student number</label>
            <input id="login-identifier" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={loginIdentifier} onChange={(event) => setLoginIdentifier(event.target.value)} required disabled={isSigningIn} />
            <label htmlFor="login-password">Password</label>
            <div className="citc-password-input"><input id="login-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={6} disabled={isSigningIn} /><button type="button" aria-controls="login-password" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? 'Hide' : 'Show'}</button></div>
            <Link className="citc-forgot-password" to="/student-forgot-password">Forgot password?</Link>
            <div className="citc-remember"><label htmlFor="keep-signed-in"><input id="keep-signed-in" type="checkbox" checked={keepSignedIn} onChange={event => setKeepSignedIn(event.target.checked)} disabled={isSigningIn} aria-describedby="keep-signed-in-hint" /><span>Keep me signed in</span></label><p id="keep-signed-in-hint">Sessions last up to 8 hours by default. Sign out on shared devices.</p></div>
            {error && <p className="citc-login-error" role="alert">{error}</p>}
            <button className="citc-sign-in" type="submit" disabled={isSigningIn}><span>{isSigningIn ? 'Signing in…' : 'Sign in'}</span><Icon name="arrow" size={19} /></button>
          </form>
          <Link className="citc-guest-link" to="/guest">Explore as guest <Icon name="arrow" size={16} /></Link>
          <AimsPolicyLinks />
        </div>
        <footer className="citc-auth-footer"><span>© {new Date().getFullYear()} USTP · CITC</span><span>Academic Internship Management System</span></footer>
      </section>
    </main>
  )
}
