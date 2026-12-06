import { ActivityBadges, ActivityViewed } from '../../components/ActivityIndicators'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { CompanyCompletionForm } from './CompanyCompletionForm'
import { StudentCompletionCertificateUpload } from './StudentCompletionCertificateUpload'
import type { UserRole } from '../../types/auth'
import { completionService as service } from '../../services/completionService'
import type { CompletionRecord, CompletionList } from '../../services/completionService'
import { ActionResultDialog, type ActionResult } from '../student/ActionResultDialog'
import './completion.css'

const human = (text: string) => text.replace(/_/g, ' ')
const date = (text?: string | null) => text ? new Date(text.endsWith('Z') || !text.includes('T') ? text : text + 'Z').toLocaleString() : '—'
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Unable to load completion records.'

export function CompletionPage({ role }: { role: UserRole }) {
  const [params] = useSearchParams()
  const archiveId = role === 'student' ? params.get('id') : null
  const completionId = archiveId || params.get('deployment')
  const archiveOnly = Boolean(archiveId || (role === 'career_center' && params.get('view') === 'archive' && !completionId))
  const [filter, setFilter] = useState(archiveOnly ? 'completed' : 'all')
  const [page, setPage] = useState(1)
  const [list, setList] = useState<CompletionList | null>(null)
  const [selected, setSelected] = useState<CompletionRecord | null>(null)
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [requestResult, setRequestResult] = useState<ActionResult | null>(null)
  const [revision, setRevision] = useState(0)
  const [reason, setReason] = useState('')
  const detailRequest = useRef(0)
  const [certificateUrl, setCertificateUrl] = useState('')
  const certificateRef = useRef('')
  const previewDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (certificateUrl) previewDialog.current?.showModal(); else previewDialog.current?.close() }, [certificateUrl])
  useEffect(() => () => { if (certificateRef.current) URL.revokeObjectURL(certificateRef.current) }, [])

  useEffect(() => {
    let active = true
    setLoading(true)
    void service.list(filter, page).then(value => { if (active) setList(value) })
      .catch(e => { if (active) { setError(errorText(e)); setList(null) } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [filter, page, revision])

  const select = useCallback(async (id: string) => {
    const request = ++detailRequest.current
    setDetailLoading(true); setSelected(null); setError(''); setSuccess(''); setReason('')
    if (certificateRef.current) URL.revokeObjectURL(certificateRef.current)
    certificateRef.current = ''; setCertificateUrl('')
    try {
      const record = await service.detail(id)
      if (request !== detailRequest.current) return
      setSelected(record)
    } catch (e) { if (request === detailRequest.current) setError(errorText(e)) }
    finally { if (request === detailRequest.current) setDetailLoading(false) }
  }, [])

  useEffect(() => {
    if (!completionId) return
    setFilter(archiveOnly ? 'completed' : 'all')
    setPage(1)
    void select(completionId)
  }, [archiveOnly, completionId, select])

  async function act(action: string, extras: Record<string, unknown> = {}) {
    if (!selected || busy) return
    if (['archive', 'reopen'].includes(action) && !window.confirm(
      action === 'archive' ? 'Archive this completed internship?' :
        'Reopen this internship? Fresh company confirmation will be required.')) return
    setBusy(true); setError(''); setSuccess('')
    try {
      const record = await service.action(selected.deployment_id, action, { version: selected.version, ...extras })
      setSelected(record)
      setReason(''); setRevision(v => v + 1)
      if (role === 'student' && action === 'request') {
        setRequestResult({ title: 'Completion request sent', detail: record.company_name,
          nextStep: 'Your company supervisor confirms completion first. Your coordinator gives final approval.' })
      } else setSuccess('Saved: ' + human(action))
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  async function confirm(body: FormData) {
    if (!selected || busy) return
    setBusy(true); setError(''); setSuccess('')
    try { setSelected(await service.confirm(selected.deployment_id, body)); setRevision(v => v + 1); setSuccess('Company confirmation submitted.') }
    finally { setBusy(false) }
  }

  async function openCertificate(kind?: 'journals' | 'documents', recordId?: string) {
    if (!selected) return
    setBusy(true); setError('')
    try {
      const blob = kind && recordId ? await service.archived(selected.deployment_id, kind, recordId) : await service.certificate(selected.deployment_id)
      if (certificateRef.current) URL.revokeObjectURL(certificateRef.current)
      certificateRef.current = URL.createObjectURL(blob); setCertificateUrl(certificateRef.current)
    } catch (e) { setError(errorText(e)) }
    finally { setBusy(false) }
  }

  const writable = selected?.can_write && !busy && !detailLoading
  const pending = selected && ['requested', 'company_confirmed', 'acknowledged'].includes(selected.status)
  return <section className="workspace-page completion-page">
    {requestResult && <ActionResultDialog result={requestResult} onClose={() => setRequestResult(null)} />}
    <ActivityViewed categories={['completion']} ready={Boolean(selected) && !detailLoading} recordIds={selected ? [selected.deployment_id] : []} revision={selected?.version} />
    <header className="completion-heading"><div><h1>Completion & archive</h1><p>{role === 'company' ? 'Confirm workplace completion for your company’s interns.' : role === 'coordinator' ? 'Review final requirements and approve internship completion.' : 'View internship completion progress and completed records.'}</p></div><button className="outline-button" disabled={busy || loading || detailLoading} onClick={() => { setError(''); setRevision(v => v + 1); if (selected) void select(selected.deployment_id) }}>Refresh</button></header>
    {error && <p role="alert" className="completion-error">{error}</p>}
    {success && <p role="status" className="completion-success">{success}</p>}
    <dialog ref={previewDialog} className="completion-preview" onCancel={() => setCertificateUrl('')}><div className="completion-record-heading"><h2>Document preview</h2><button autoFocus onClick={() => setCertificateUrl('')}>Close</button></div>{certificateUrl && <><a href={certificateUrl} target="_blank" rel="noreferrer">Open or save document</a><iframe title="Internship document" src={certificateUrl} /></>}</dialog>
    <div className="completion-filters"><label>Show records <select value={filter} disabled={busy} onChange={e => { setFilter(e.target.value); setPage(1); setSelected(null); ++detailRequest.current; setDetailLoading(false) }}><option value="all">All internships</option><option value="active">Active internships</option><option value="completed">Completed archive</option></select></label><span>{list?.total ?? 0} internships</span></div>
    <div className="completion-layout"><aside className="completion-roster" aria-label="Internship roster">{loading ? <p role="status">Loading internships…</p> : !list?.items.length ? <p>No confirmed internships in this view.</p> : list.items.map(record => <button disabled={busy} key={record.deployment_id} className={selected?.deployment_id === record.deployment_id ? 'is-selected' : ''} onClick={() => void select(record.deployment_id)}><strong>{record.student_name}</strong><ActivityBadges compact categories={['completion']} recordIds={[record.deployment_id]} /><span>{record.company_name}</span><small>AY {record.academic_year} · Semester {record.semester}</small><span className="completion-status">{human(record.status)}</span></button>)}<div className="completion-pagination"><button disabled={page === 1 || loading || busy} onClick={() => setPage(p => p - 1)}>Previous</button><span>{page}</span><button disabled={!list || page * list.limit >= list.total || loading || busy} onClick={() => setPage(p => p + 1)}>Next</button></div></aside>
    <main className="completion-detail">{detailLoading ? <p role="status">Loading completion details…</p> : !selected ? <div className="panel"><h2>Select an internship</h2><p>Review its checklist, company confirmation and decision history.</p></div> : <>
      <section className="panel"><div className="completion-record-heading"><div><h2>{selected.student_name}</h2><p>{selected.company_name} · AY {selected.academic_year} · Semester {selected.semester}</p></div><span className="completion-status">{human(selected.status)}</span></div>
        {selected.status === 'completed' && <p className="completion-success">Completed {date(selected.approved_at)}. DTR, journals and document records are archived and read-only.</p>}
        {selected.status === 'completed_legacy' && <p>Historical completion record.</p>}
        {!selected.can_write && <p className="completion-muted">Read-only access. Changes require the current term and the authorized student, company supervisor or assigned coordinator.</p>}
        <h3>{selected.checklist?.label}</h3>{selected.checklist?.demo_minutes != null && <p className="completion-muted">Demonstration target · {selected.checklist.demo_minutes} min of approved attendance</p>}<p><strong>{selected.checklist?.approved_hours} approved hours{selected.checklist?.required_hours == null ? " · Required hours awaiting configuration" : ` / ${selected.checklist.required_hours} required`}</strong> · {selected.checklist?.dtr_count} DTR · {selected.checklist?.journal_count} journals</p>
        <ul className="completion-checklist">{selected.checklist?.items.map(item => <li key={item.key}><span aria-hidden="true">{item.met ? '✓' : '○'}</span><div><strong>{item.label}</strong><small>{item.met ? 'Satisfied' : 'Needs attention'}</small></div></li>)}</ul>
        {selected.request_note && <p><strong>Student request:</strong> {selected.request_note}</p>}
      </section>
      {role === 'student' && <section className="panel"><h3>Your completion request</h3><p>Complete the checklist, then ask your company and coordinator to confirm your internship.</p>{['not_requested', 'returned'].includes(selected.status) && <><label className="completion-field">Note to your reviewers<textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} /></label><button className="primary-button" disabled={!writable || !selected.checklist?.ready_to_request} onClick={() => void act('request', { note: reason })}>Request internship completion</button>{!selected.checklist?.ready_to_request && <p>Resolve the checklist items before requesting completion.</p>}</>}<p>Check USTP PRISM for your official internship grade.</p></section>}
      {role === 'student' && selected.can_write && selected.status === 'requested' && <section className="panel">
        <h3>Certificate of Completion</h3>
        <StudentCompletionCertificateUpload key={selected.deployment_id} record={selected} onSubmitted={setSelected} />
      </section>}
      <section className="panel"><h3>Company confirmation</h3>
        {role === 'coordinator' && selected.student_certificate_submitted && <p>Certificate submitted by the student. <button type="button" className="outline-button" disabled={busy} onClick={() => void openCertificate()}>View student certificate</button></p>}{selected.company_confirmation ? <><p>{selected.company_confirmation.start_date} – {selected.company_confirmation.end_date} · {selected.company_confirmation.hours} confirmed hours</p><p>{selected.company_confirmation.note}</p>
        {(role === 'coordinator' || role === 'company') && selected.company_confirmation.performance_score != null && <p><strong>Workplace performance:</strong> {selected.company_confirmation.performance_score}/100 · {selected.company_confirmation.evaluation_comment}</p>}<button className="outline-button" disabled={busy} onClick={() => void openCertificate()}>View company certificate</button></> : <p>No company confirmation yet.</p>}
        {role === 'company' && selected.can_write && selected.status === 'requested' && <CompanyCompletionForm key={selected.deployment_id} record={selected} busy={busy} onConfirm={confirm} />}
      </section>
      {role === 'coordinator' && <section className="panel"><h3>Coordinator decision</h3>{pending && <><label className="completion-field">Reason for returning<textarea value={reason} disabled={!writable} maxLength={2000} onChange={e => setReason(e.target.value)} placeholder="Explain what needs correction (at least 10 characters)" /></label><div className="completion-actions"><button disabled={!writable || reason.trim().length < 10} onClick={() => void act('return', { reason })}>Return for correction</button>{selected.status === 'company_confirmed' && <button className="primary-button" disabled={!writable || !selected.checklist?.ready_to_approve} onClick={() => void act('acknowledge')}>Acknowledge</button>}
        {selected.status === 'acknowledged' && <button className="primary-button" disabled={!writable || !selected.checklist?.ready_to_approve} onClick={() => void act('archive')}>Archive student</button>}</div></>}
        {selected.status === 'completed' && <><label className="completion-field">Reason for reopening<textarea value={reason} disabled={!writable} maxLength={2000} onChange={e => setReason(e.target.value)} placeholder="Explain which internship records need correction" /></label><button disabled={!writable || reason.trim().length < 10} onClick={() => void act('reopen', { reason })}>Reopen for corrections</button></>}
        {selected.status === 'not_requested' && <p>The student must request completion from web or mobile before you can review it.</p>}
      </section>}
      {selected.status === 'completed' && selected.checklist?.records && <section className="panel"><h3>Archived attendance & journals</h3><p>This snapshot belongs to AY {selected.academic_year}, Semester {selected.semester}.</p><details><summary>Attendance ({selected.checklist.records.dtr.length} records)</summary>{selected.checklist.records.dtr.map(record => <p key={record.id}><strong>{record.date.slice(0, 10)}</strong> · {record.time_in} – {record.time_out} · {record.hours}h<br />{record.tasks}</p>)}</details><details><summary>Approved journals ({selected.checklist.records.journals.length})</summary>{selected.checklist.records.journals.map(record => <p key={record.id}><strong>Week {record.week}: {record.title}</strong><br />{record.summary}<br /><button disabled={busy} onClick={() => void openCertificate('journals', record.id)}>Open journal PDF</button></p>)}</details>{selected.checklist.records.documents && <details><summary>School documents</summary>{selected.checklist.records.documents.map(record => <p key={record.id}><strong>{human(record.type)}</strong> · {record.status} <button disabled={busy} onClick={() => void openCertificate('documents', record.id)}>Open document</button></p>)}</details>}</section>}
      <section className="panel"><h3>Decision history</h3>{selected.events?.length ? <ol className="completion-history">{selected.events.map(event => <li key={event.id}><strong>{human(event.action)}</strong><small>{event.actor_name} · {date(event.created_at)}</small>{event.reason && <p>{event.reason}</p>}</li>)}</ol> : <p>No completion decisions recorded yet.</p>}</section>
    </>}</main></div>
  </section>
}
