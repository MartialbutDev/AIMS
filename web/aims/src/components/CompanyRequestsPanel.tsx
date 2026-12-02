import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { ActivityBadges, ActivityViewed } from './ActivityIndicators'
import { ApiResponseError, apiRequest } from '../services/apiClient'
import './CompanyRequestsPanel.css'

type Partner = { id: string; name: string }
const statuses = {
  under_review: 'Under review',
  awaiting_moa: 'Awaiting MOA',
  awaiting_intake: 'Awaiting intake',
  available: 'Available to apply',
  declined: 'Declined',
}
type RequestRecord = {
  id: string; company_name: string; address: string; contact_person: string | null
  contact_email: string | null; contact_phone: string | null; reason: string
  status: keyof typeof statuses; company: Partner | null; student_name: string | null
  review_note: string | null; version: number
}
type RequestPage = { items: RequestRecord[]; total: number }
type SubmitResult = { request: RequestRecord | null; existing_company: Partner | null; duplicate: boolean }
const base = '/api/v1/company-requests'
const size = 20
const fields = [
  { name: 'company_name', label: 'Company name', required: true, max: 255, min: 2 },
  { name: 'address', label: 'Company address', required: true, max: 500, min: 3 },
  { name: 'contact_person', label: 'Contact person', required: false, max: 100 },
  { name: 'contact_email', label: 'Contact email', required: false, max: 255, type: 'email' },
  { name: 'contact_phone', label: 'Contact phone', required: false, max: 40, min: 5, type: 'tel' },
] as const

function errorMessage(error: unknown, fallback: string) {
  if (error instanceof ApiResponseError && error.status === 422 && error.message.startsWith('{')) {
    return 'Check the fields and try again.'
  }
  return error instanceof Error && !(error instanceof TypeError) ? error.message : fallback
}

export function CompanyRequestsPanel({ role, onApply, onAddPartner }: {
  role: 'student' | 'career-center' | 'coordinator'
  onApply?: (companyId: string) => Promise<void>
  onAddPartner?: () => void
}) {
  const location = useLocation()
  const focus = location.hash === '#company-requests' ? new URLSearchParams(location.search).get('request') : null
  const allRequests = new URLSearchParams(location.search)
  allRequests.delete('request')
  const [open, setOpen] = useState(location.hash === '#company-requests')
  const [page, setPage] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState<RequestPage | null>(null)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [existing, setExisting] = useState<Partner | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [selected, setSelected] = useState('')
  const student = role === 'student'

  useEffect(() => {
    if (location.hash === '#company-requests') {
      setOpen(true)
      if (focus) setSelected(focus)
      document.getElementById('company-requests')?.scrollIntoView({ block: 'nearest' })
    }
  }, [location, focus])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setData(null)
    const query = focus ? new URLSearchParams({ request_id: focus }) : new URLSearchParams({ offset: String(page * size) })
    apiRequest<RequestPage>(base + '?' + query, { signal: controller.signal })
      .then(result => { setData(result); setLoadError('') })
      .catch(cause => {
        if (!controller.signal.aborted) setLoadError(errorMessage(cause, 'Could not load company requests.'))
      })
    return () => controller.abort()
  }, [open, page, refresh, focus])

  function reload(nextPage = page) {
    setData(null)
    setLoadError('')
    setPage(nextPage)
    setRefresh(value => value + 1)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const form = event.currentTarget
    const payload = Object.fromEntries(Array.from(new FormData(form), ([key, value]) => [key, String(value).trim() || null]))
    setError('')
    setMessage('')
    setExisting(null)
    if (!payload.contact_email && !payload.contact_phone) {
      setError('Enter a company contact email or phone number.')
      return
    }
    pending.current = true
    setBusy(true)
    try {
      const result = await apiRequest<SubmitResult>(base, { method: 'POST', body: JSON.stringify(payload) })
      form.reset()
      setExisting(result.existing_company)
      setMessage(result.existing_company ? 'This company is already available in AIMS.' :
        result.duplicate ? 'You already have a request for this company.' : 'Request sent to Career Center.')
      reload(0)
    } catch (cause) {
      setError(errorMessage(cause, 'Could not confirm your request. Try again to check.'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  async function apply(partner: Partner) {
    if (pending.current || !onApply) return
    pending.current = true
    setBusy(true)
    setError('')
    try { await onApply(partner.id) }
    catch (cause) { setError(errorMessage(cause, 'Could not open this company. Try again.')) }
    finally { pending.current = false; setBusy(false) }
  }

  return <details id="company-requests" className="company-requests" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{student ? 'Request a company' : 'Company requests'} <ActivityBadges compact categories={['company_requests']} /></summary>
    <div className="company-requests-body">
      {student && <form className="company-request-form" onSubmit={event => void submit(event)}>
        <p>Suggest an internship company you can’t find in AIMS. Provide an email or phone number.</p>
        <fieldset disabled={busy}>
          {fields.map(field => <label key={field.name}>{field.label}<input name={field.name} type={'type' in field ? field.type : 'text'}
            required={field.required} maxLength={field.max} minLength={'min' in field ? field.min : undefined} /></label>)}
          <label className="company-request-wide">Why are you requesting this company?<textarea name="reason" required minLength={5} maxLength={500} rows={3} /></label>
        </fieldset>
        <button className="primary-button" disabled={busy}>{busy ? 'Please wait…' : 'Send request'}</button>
      </form>}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {existing && <button type="button" className="outline-button" disabled={busy} onClick={() => void apply(existing)}>View &amp; apply</button>}
      <div className="company-request-heading">
        <h3>{student ? 'Your requests' : 'Current term'}</h3>
        {focus && <Link to={{ pathname: location.pathname, search: allRequests.toString(), hash: '#company-requests' }}>View all requests</Link>}
        <button type="button" className="outline-button" onClick={() => reload()}>Refresh</button>
      </div>
      {loadError ? <p role="alert">{loadError}</p> : !data ? <p role="status">Loading requests…</p> :
        !data.items.length ? <p>No company requests on this page.</p> : data.items.map(record => <article className="company-request-record" key={record.id}>
          <ActivityViewed categories={['company_requests']} ready={open && (student || selected === record.id)}
            recordIds={[record.id]} revision={record.version + ':' + record.status} />
          <div className="company-request-heading">
            <h4>{record.company_name}</h4><span className="company-request-status">{statuses[record.status]}</span>
          </div>
          {record.student_name && <p>{record.student_name}</p>}
          {record.review_note && <p>{record.review_note}</p>}
          {record.status === 'awaiting_intake' && <p>Applications open when the company has available slots and is accepting interns.</p>}
          {student && record.status === 'available' && record.company &&
            <button type="button" className="outline-button" disabled={busy} onClick={() => void apply(record.company!)}>View &amp; apply</button>}
          {!student && <details open={selected === record.id} onToggle={event => {
            if (event.currentTarget.open) setSelected(record.id)
            else setSelected(id => id === record.id ? '' : id)
          }}>
            <summary>{role === 'career-center' ? 'Review request' : 'View details'}</summary>
            <p>{record.address}</p>
            <p>{[record.contact_person, record.contact_email, record.contact_phone].filter(Boolean).join(' · ')}</p>
            <p>{record.reason}</p>
            {record.company && <p>Company record: {record.company.name}</p>}
            {role === 'career-center' && record.status !== 'declined' && selected === record.id &&
              <ReviewRequest key={record.id + ':' + record.version} record={record} onSaved={() => reload()} onAddPartner={onAddPartner} />}
          </details>}
        </article>)}
      {!focus && (page > 0 || !!data && data.total > size) && <nav aria-label="Company request pages" className="company-request-heading">
        <button type="button" className="outline-button" disabled={page === 0} onClick={() => reload(page - 1)}>Previous</button>
        <span>Page {page + 1}</span>
        <button type="button" className="outline-button" disabled={!data || (page + 1) * size >= data.total} onClick={() => reload(page + 1)}>Next</button>
      </nav>}
    </div>
  </details>
}

function ReviewRequest({ record, onSaved, onAddPartner }: { record: RequestRecord; onSaved: () => void; onAddPartner?: () => void }) {
  const [action, setAction] = useState(record.company ? 'link' : 'awaiting_moa')
  const [query, setQuery] = useState(record.company_name)
  const [matches, setMatches] = useState<Partner[]>(record.company ? [record.company] : [])
  const [companyId, setCompanyId] = useState(record.company?.id || '')
  const [searching, setSearching] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [searchError, setSearchError] = useState('')
  const [searched, setSearched] = useState(false)
  const [saving, setSaving] = useState(false)
  const pending = useRef(false)

  async function search() {
    setSearching(true)
    setSearchError('')
    try {
      const result = await apiRequest<Partner[]>(base + '/partners?q=' + encodeURIComponent(query.trim()))
      setMatches(result)
      setCompanyId(result.some(partner => partner.id === companyId) ? companyId : result.length === 1 ? result[0].id : '')
      setSearched(true)
    } catch (cause) { setSearchError(errorMessage(cause, 'Could not search partners.')) }
    finally { setSearching(false) }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const note = String(new FormData(event.currentTarget).get('note') || '').trim()
    if (action === 'decline' && !note) { setSaveError('Enter a reason for declining.'); return }
    pending.current = true
    setSaving(true)
    setSaveError('')
    try {
      await apiRequest(base + '/' + encodeURIComponent(record.id), {
        method: 'PUT',
        body: JSON.stringify({ action, company_id: action === 'link' ? companyId : null, note, version: record.version }),
      })
      onSaved()
    } catch (cause) { setSaveError(errorMessage(cause, 'Could not save your decision.')) }
    finally { pending.current = false; setSaving(false) }
  }

  return <form className="company-request-form" onSubmit={event => void save(event)}>
    <fieldset disabled={saving}>
      <label>Decision<select value={action} onChange={event => setAction(event.target.value)}>
        <option value="awaiting_moa">Awaiting MOA</option><option value="link">Link registered company</option><option value="decline">Decline</option>
      </select></label>
      {action === 'link' && <div className="company-request-wide">
        <label>Search registered companies<input type="search" maxLength={255} value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!searching) void search() } }} /></label>
        <button type="button" className="outline-button" disabled={searching} onClick={() => void search()}>{searching ? 'Searching…' : 'Search'}</button>
        {searchError && <p role="alert">{searchError}</p>}
        {searched && !matches.length && <p>No matching companies. Try a shorter name.</p>}
        <label>Registered company<select required value={companyId} onChange={event => setCompanyId(event.target.value)}>
          <option value="">Select a company</option>{matches.map(partner => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
        </select></label>
      </div>}
      <label className="company-request-wide">{action === 'decline' ? 'Reason for declining' : 'Note to student (optional)'}
        <textarea name="note" rows={2} maxLength={500} required={action === 'decline'} defaultValue={record.review_note || ''} />
      </label>
    </fieldset>
    {saveError && <p role="alert">{saveError}</p>}
    <div className="company-request-actions">
      <button className="primary-button" disabled={saving || searching}>{saving ? 'Saving…' : 'Save decision'}</button>
      {onAddPartner && <button type="button" className="outline-button" onClick={onAddPartner}>Add company</button>}
    </div>
  </form>
}
