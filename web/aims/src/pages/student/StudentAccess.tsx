import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { AuthIdentity } from '../../components/AuthIdentity'
import { studentWrite } from '../../services/studentService'
import { Notice } from './StudentUI'
import { useStudentAction } from './studentHooks'
import './student.css'

export function StudentAccess() {
  const action = useStudentAction()
  const [step, setStep] = useState<'email' | 'code' | 'password' | 'done'>('email')
  const [email, setEmail] = useState(''), [challenge, setChallenge] = useState(''), [resetToken, setResetToken] = useState('')
  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); const data = new FormData(event.currentTarget)
    await action.run(async () => {
      if (step === 'email') {
        const result = await studentWrite<{ challenge_id: string }>('/auth/password-reset/otp/request', { email: email.trim() })
        setChallenge(result.challenge_id); setStep('code')
      } else if (step === 'code') {
        const result = await studentWrite<{ reset_token: string }>('/auth/password-reset/otp/verify', { challenge_id: challenge, otp: data.get('otp') })
        setResetToken(result.reset_token); setStep('password')
      } else {
        if (data.get('password') !== data.get('confirm')) throw new Error('The passwords do not match.')
        await studentWrite('/auth/password-reset/otp/complete', { challenge_id: challenge, reset_token: resetToken, new_password: data.get('password') })
        setResetToken(''); setChallenge(''); setStep('done')
      }
    }, step === 'email' ? 'If the account exists, a reset code has been sent. Check your inbox.' : step === 'code' ? 'Code accepted. Set your new password.' : 'Password reset. You can sign in again.')
  }
  return <main className="citc-auth"><AuthIdentity /><section className="citc-workspace"><div className="citc-workspace-content citc-login-content sw-access"><Link to="/login/student">← Student sign in</Link><p className="citc-overline">CITC · STUDENT ACCESS</p><h1>Reset your password.</h1><p className="citc-intro">One account for AIMS on web and mobile.</p><Notice error={action.error} message={action.message} />{step !== 'done' && <form className="sw-form" onSubmit={reset}>{step === 'email' && <label>Registered email<input type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required /></label>}{step === 'code' && <><label>One-time code<input name="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required /></label><p>Use the code sent to your registered email. If it expires, <button type="button" className="text-button" onClick={() => { setStep('email'); setChallenge('') }}>request a new code</button>.</p></>}{step === 'password' && <PasswordFields />}<button className="primary-button" disabled={action.busy}>{step === 'email' ? 'Send reset code' : step === 'code' ? 'Verify code' : 'Save new password'}</button></form>}{step === 'done' && <Link className="sw-link" to="/login/student">Continue to sign in →</Link>}</div></section></main>
}
function PasswordFields() { return <><label>Password<input name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></label><label>Confirm password<input name="confirm" type="password" autoComplete="new-password" minLength={8} maxLength={128} required /></label></> }
