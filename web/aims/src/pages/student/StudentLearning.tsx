import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

const steps = [
  ['Find a company', 'Browse partners accepting interns this term. Open a company card to check its details and available slots.'],
  ['Prepare your documents', 'Upload your résumé in Documents and check its review status. You can also upload an application letter to attach once approved.'],
  ['Track your application', 'Follow your Letter of Intent and the company’s decision in Applications. After acceptance, check your pre-deployment requirements and confirmed start date.'],
] as const

const guides = [
  { title: 'Get started', steps: ['Use Explore as guest on the role selection screen to browse available companies.', 'Sign in with the account your coordinator created. Change your initial password in Settings.', 'Check your dashboard for your next step.'], path: 'settings', label: 'Open Settings' },
  { title: 'Apply to a company', steps: ['Prepare your résumé and application letter in Documents. An approved résumé is required. Attach your approved application letter if you have one.', 'Open a company accepting interns and choose View & apply.', 'Review your attachments and submit. Follow your coordinator’s Letter of Intent and the company’s decision in Applications.'], path: 'companies', label: 'Browse companies' },
  { title: 'Upload a document', steps: ['Open Documents and select Upload document.', 'Choose the document type and file. Add another document if needed.', 'Check the review status and follow any feedback. Your approved copy stays current while a replacement is reviewed.'], path: 'documents?type=resume', label: 'Open document upload' },
  { title: 'Get ready for deployment', steps: ['After the company accepts you, open your pre-deployment checklist and submit any remaining requirements.', 'Your coordinator verifies the company Acceptance Letter and approves deployment. Check your confirmed start date and reporting instructions.'], path: 'pre-deployment', label: 'Open Pre-deployment' },
  { title: 'Record attendance', steps: ['Wait until your coordinator approves deployment and your confirmed start date arrives.', 'Open Attendance and capture your selfie and location to clock in.', 'Record breaks and clock out when your shift ends.'], path: 'attendance', label: 'Open Attendance' },
  { title: 'Submit a weekly journal', steps: ['Open Weekly Journals and choose New journal entry.', 'Enter the week number and attach your PDF.', 'Submit it for coordinator review.'], path: 'journals', label: 'Open Weekly Journals' },
  { title: 'Complete your internship', steps: ['Check your approved hours, journals and required documents in Completion & archive.', 'Request completion when eligible. You can submit the company-issued certificate or wait for your company to upload it.', 'Track company evaluation and confirmation, then coordinator review. Open the certificate and completed record in Completion & archive. Check USTP PRISM for your official grade.'], path: 'completion', label: 'Open Completion & archive' },
] as const

const targets = ['companies', 'documents', 'applications'] as const

function WelcomeTour({ close }: { close: () => void }) {
  const [step, setStep] = useState(0)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const card = useRef<HTMLDivElement>(null)
  const [title, detail] = steps[step]
  const last = step === steps.length - 1

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  useLayoutEffect(() => {
    let frame = 0
    let previous: HTMLElement | undefined
    function measure() {
      const target = [...document.querySelectorAll<HTMLElement>(`[data-student-tour="${targets[step]}"]`)].find(element => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= window.innerWidth
      })
      if (target && target !== previous) {
        previous = target
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      }
      const rect = target?.getBoundingClientRect()
      setAnchor(rect && rect.bottom > 0 && rect.top < window.innerHeight ? rect : null)
      const width = card.current?.offsetWidth ?? 330
      const height = card.current?.offsetHeight ?? 180
      const within = (value: number, max: number) => Math.max(12, Math.min(value, max - 12))
      if (!rect) { setPosition(null); return }
      const side = rect.right + width + 28 < window.innerWidth
      const left = side ? rect.right + 16 : within(rect.left, window.innerWidth - width)
      const top = side
        ? within(rect.top, window.innerHeight - height)
        : within(rect.bottom + height + 28 < window.innerHeight ? rect.bottom + 16 : rect.top - height - 16, window.innerHeight - height)
      setPosition({ left, top })
    }
    const queue = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure) }
    measure()
    const resize = new ResizeObserver(queue)
    if (card.current) resize.observe(card.current)
    const dashboard = document.getElementById('sw-content')
    if (dashboard) resize.observe(dashboard)
    window.addEventListener('resize', queue)
    window.addEventListener('scroll', queue, true)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      window.removeEventListener('resize', queue)
      window.removeEventListener('scroll', queue, true)
    }
  }, [step])

  return <dialog ref={dialog} className="student-spotlight" aria-labelledby="student-tour-heading"
    onCancel={event => { event.preventDefault(); close() }}>
    {anchor ? <div className="student-spotlight-ring" aria-hidden="true" style={{
      left: anchor.left - 4, top: anchor.top - 4, width: anchor.width + 8, height: anchor.height + 8,
    }} /> : <div className="student-spotlight-dim" aria-hidden="true" />}
    <div ref={card} className="student-spotlight-card" style={position ?? undefined}>
      <div aria-live="polite">
        <p className="sw-eyebrow">Step {step + 1} of {steps.length}</p>
        <h2 id="student-tour-heading">{title}</h2>
        <p>{detail}</p>
      </div>
      <div className="sw-actions">
        <button type="button" className="outline-button" onClick={close}>Skip</button>
        {step > 0 && <button type="button" className="outline-button" onClick={() => setStep(step - 1)}>← Back</button>}
        <button type="button" className="primary-button" autoFocus onClick={() => last ? close() : setStep(step + 1)}>{last ? 'Done' : 'Next →'}</button>
      </div>
    </div>
  </dialog>
}

const seenInPage = new Set<string>()

export function StudentFirstTour({ account }: { account: string }) {
  const key = `aims-student-tour-v1:${account.trim().toLowerCase()}`
  const [params, setParams] = useSearchParams()
  const replay = params.get('tour') === '1'
  const [firstOpen, setFirstOpen] = useState(false)
  useEffect(() => {
    try { setFirstOpen(!seenInPage.has(key) && localStorage.getItem(key) !== 'seen') }
    catch { setFirstOpen(!seenInPage.has(key)) }
  }, [key])

  function close() {
    seenInPage.add(key)
    try { localStorage.setItem(key, 'seen') } catch { /* Keep the choice for this page session. */ }
    setFirstOpen(false)
    if (replay) {
      const next = new URLSearchParams(params)
      next.delete('tour')
      setParams(next, { replace: true, preventScrollReset: true })
    }
  }

  return firstOpen || replay ? <WelcomeTour close={close} /> : null
}

export function StudentUserGuide() {
  return <section className="sw-card student-user-guide">
    <div className="sw-section-head">
      <h2>Student User Guide</h2>
      <Link className="outline-button" to="/student/dashboard?tour=1">Replay the welcome tour</Link>
    </div>
    {guides.map(guide => <details key={guide.title}>
      <summary>{guide.title}</summary>
      <ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
      <Link className="primary-button" to={`/student/${guide.path}`}>{guide.label}</Link>
    </details>)}

  </section>
}
