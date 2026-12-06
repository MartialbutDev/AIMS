import { FormDialog } from '../../components/FormDialog'
import { AttendanceAbsences } from '../shared/AttendanceAbsences'
import { TodaySchedule } from './TodaySchedule'
import { AttendanceCapture, type FreshAttendanceCapture } from './AttendanceCapture'
import { AttendanceRecordDialog, attendanceWorkday } from './AttendanceRecordDialog'
import { AttendanceLocation, type CapturedLocation } from './AttendanceLocation'
import { ActivityViewed } from '../../components/ActivityIndicators'
import { useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { filePath, saveStudentFile, studentApi, studentWrite, type Correction, type Deployment, type Dtr, type DtrSummary, type Page, type TodayAttendanceSchedule } from '../../services/studentService'
import { Badge, Empty, FilePreview, Heading, Loading, Notice, Pagination, StudentLink } from './StudentUI'
import { human, localDate, localTime, useStudentAction, useStudentLoad } from './studentHooks'
import { ActionResultDialog, type ActionResult } from './ActionResultDialog'
import { attendanceResult } from './studentSubmissionResults'

export function StudentAttendance() {
  const [params] = useSearchParams()
  const focusedDtr = params.get('dtr')
  const focusedRecord = useStudentLoad(() => focusedDtr
    ? studentApi<Dtr>(`/dtr/${filePath(focusedDtr)}`)
    : Promise.resolve(null), [focusedDtr])
  const [page, setPage] = useState(1), [selected, setSelected] = useState<Dtr | null>(null), [preview, setPreview] = useState<{ path: string; name: string } | null>(null)
  const [location, setLocation] = useState<CapturedLocation | null>(null), [locationMessage, setLocationMessage] = useState(''), [locating, setLocating] = useState(false)
  const [actionsRecord, setActionsRecord] = useState<Dtr | null>(null)
  useEffect(() => {
    if (focusedRecord.data && focusedRecord.data.id === focusedDtr) setActionsRecord(focusedRecord.data)
  }, [focusedRecord.data, focusedDtr])
  const [correctionRecord, setCorrectionRecord] = useState<Dtr | null>(null)
  const [result, setResult] = useState<ActionResult | null>(null)
  const [capture, setCapture] = useState<FreshAttendanceCapture | null>(null), [captureReset, setCaptureReset] = useState(0)
  const [exportTerm, setExportTerm] = useState(''), [approvedOnly, setApprovedOnly] = useState(false)
  const state = useStudentLoad(async () => { const [records, summary, deployment, corrections, terms] = await Promise.all([studentApi<Page<Dtr>>(`/dtr/?page=${page}&limit=20`), studentApi<DtrSummary>('/dtr/summary'), studentApi<{ deployment: Deployment | null }>('/deployments/my'), studentApi<Correction[]>('/dtr-corrections'), studentApi<{ items: { academic_year: string; semester: string }[] }>('/excel/export/dtr/terms')]); return { records, summary, deployment: deployment.deployment, corrections, terms: terms.items } }, [page])
  const schedule = useStudentLoad(() => studentApi<TodayAttendanceSchedule>('/dtr/today-schedule'))
  const refreshSchedule = schedule.refresh
  useEffect(() => {
    window.addEventListener('focus', refreshSchedule)
    return () => window.removeEventListener('focus', refreshSchedule)
  }, [refreshSchedule])
  const action = useStudentAction(() => { state.refresh(); setSelected(null) })
  const correctionAction = useStudentAction(state.refresh)
  const exportAction = useStudentAction()
  const approved = state.data?.deployment?.status.toLowerCase() === 'deployed'
  const waitingForStart = approved && (schedule.data ? schedule.data.status === 'not_started' : state.data?.deployment?.attendance_available === false)
  const deployed = approved && !waitingForStart
  const workday = schedule.data?.date || attendanceWorkday()
  const openShift = state.data?.records.items.find(record => record.status === 'pending' && !record.time_out && record.date.slice(0, 10) === workday)
  const clockInBlock = selected ? null : schedule.data?.clock_in_block_reason
  async function submitAttendance(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (clockInBlock) return
    const form = event.currentTarget, body = new FormData(form)
    body.set(selected ? 'time_out' : 'time_in', localTime())
    if (!selected) body.set('date', localDate())
    if (!capture || Date.now() - new Date(capture.capturedAt).getTime() > 300000) { window.alert('Take a fresh selfie and location before submitting.'); return }
    body.set(selected ? 'image_out' : 'image_in', capture.photo); body.set('capture_token', capture.token); body.set('location_captured_at', capture.capturedAt); body.set('accuracy', String(capture.location.accuracy)); body.set('latitude', String(capture.location.latitude)); body.set('longitude', String(capture.location.longitude))
    const ok = await action.run(() => studentWrite<Dtr>(selected ? `/dtr/${filePath(selected.id)}/time-out` : '/dtr/', body), record => {
      setResult(attendanceResult(selected ? 'out' : 'in', record))
      setCapture(null); setCaptureReset(value => value + 1); form.reset(); setLocation(null); setLocationMessage('')
    })
    if (!ok) state.refresh()
  }
  function submitCorrection(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!correctionRecord || !deployed || correctionAction.busy) return
    const body = new FormData(event.currentTarget)
    void correctionAction.run(() => studentWrite(`/dtr-corrections/${filePath(correctionRecord.id)}`, {
      time_in: body.get('time_in'), time_out: body.get('time_out'), reason: body.get('reason'),
    }), 'Correction request sent to your company supervisor, then coordinator.').then(saved => {
      if (saved) { setCorrectionRecord(null); setActionsRecord(null) }
    })
  }
  function startClockOut(record: Dtr) {
    setActionsRecord(null)
    setCapture(null)
    setLocation(null)
    setLocationMessage('')
    setSelected(record)
    requestAnimationFrame(() => document.getElementById('student-attendance-entry')?.focus())
  }

  return <>{focusedRecord.error && <p role="alert">{focusedRecord.error}</p>}
    {actionsRecord && <ActivityViewed categories={['attendance']} recordIds={[actionsRecord.id]} revision={actionsRecord.status} />}
    {actionsRecord && <AttendanceRecordDialog key={actionsRecord.id} record={actionsRecord} today={workday}
    mayEdit={deployed} busy={action.busy || correctionAction.busy || locating}
    close={() => setActionsRecord(null)} clockOut={() => startClockOut(actionsRecord)}
    correct={() => { correctionAction.setError(''); setCorrectionRecord(actionsRecord) }}
    onBreakChange={record => {
      setActionsRecord(record)
      state.setData(current => current && ({ ...current, records: { ...current.records,
        items: current.records.items.map(item => item.id === record.id ? record : item),
      } }))
      if (selected?.id === record.id) {
        setSelected(null); setCapture(null); setLocation(null); setLocationMessage('')
      }
    }}
    preview={phase => setPreview({ path: `/dtr/${filePath(actionsRecord.id)}/photo/${phase}`, name: phase === 'in' ? 'Clock-in photo' : 'Clock-out photo' })} />}
  {correctionRecord && <FormDialog title="Request a time correction" busy={correctionAction.busy}
    close={() => { setCorrectionRecord(null); correctionAction.setError('') }}>
    <Notice error={correctionAction.error} />
    <form className="sw-form" onSubmit={submitCorrection}>
      <p>Attendance for {correctionRecord.date.slice(0, 10)}</p>
      <label>Correct time in<input type="time" name="time_in" step="1" defaultValue={correctionRecord.time_in} required disabled={correctionAction.busy} /></label>
      <label>Correct time out<input type="time" name="time_out" step="1" defaultValue={correctionRecord.time_out || localTime()} required disabled={correctionAction.busy} /></label>
      <label>Reason<textarea name="reason" minLength={10} maxLength={1000} required disabled={correctionAction.busy} /></label>
      <button className="primary-button" disabled={!deployed || correctionAction.busy}>Send correction request</button>
    </form>
  </FormDialog>}{result && <ActionResultDialog result={result} onClose={() => setResult(null)} />}<ActivityViewed categories={['attendance']} revision={state.data?.records.items.map(item => `${item.id}:${item.status}:${item.total_hours}`).join('|')} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.records.items.map(record => record.id) || []} /><ActivityViewed categories={['corrections']} revision={state.data?.corrections.map(item => `${item.id}:${item.status}`).join('|')} ready={Boolean(state.data) && !state.loading} recordIds={state.data?.corrections.map(record => record.id) || []} /><Heading title="Attendance & time corrections" description="Record your workday after deployment approval. Company-confirmed and coordinator-approved attendance contributes to completion hours." /><Notice error={state.error || action.error || exportAction.error} message={action.message || correctionAction.message || exportAction.message} retry={action.retrySubmission} retrying={action.retrying} /><TodaySchedule data={schedule.data} loading={schedule.loading} retry={refreshSchedule} /><AttendanceAbsences role="student" active={deployed} />{state.loading ? <Loading /> : state.data && <><div className="sw-stats">{[['Approved hours', `${state.data.summary.total_hours}h`], ['Remaining', state.data.summary.remaining_hours == null ? 'Not configured' : `${state.data.summary.remaining_hours}h`], ['Awaiting review', state.data.summary.submitted], ['Approved entries', state.data.summary.approved]].map(([label, value]) => <section className="sw-card" key={label}><span>{label}</span><strong>{value}</strong></section>)}</div>{state.data.summary.required_hours == null && <p className="sw-notice">Required hours awaiting configuration. Approved attendance continues to accumulate. {state.data.summary.program_notice}</p>}{!deployed && <p className="sw-notice">{'You can clock in on your confirmed start date after your coordinator approves deployment.'} <StudentLink to="pre-deployment">View deployment status</StudentLink></p>}{openShift && <section className="sw-card student-current-shift" aria-label="Current shift">
    <div className="sw-section-head"><h2>Today’s shift</h2>
      <span className="sw-badge neutral" role="status">{openShift.on_break ? 'On break' : 'Working'}</span>
      <button type="button" className="outline-button" aria-haspopup="dialog" onClick={() => setActionsRecord(openShift)}>View record</button>
    </div>
  </section>}{(!openShift || selected) && <section className="sw-card"><h2 id="student-attendance-entry" tabIndex={-1}>{selected ? `Clock out · ${selected.date.slice(0, 10)}` : 'Clock in today'}</h2><p>The time is captured when you submit. Record incorrect times through a correction request.</p>{clockInBlock && <p className="sw-notice" role="status">{clockInBlock}</p>}<form className="sw-form" onSubmit={e => void submitAttendance(e)}><AttendanceCapture key={`${selected?.id || 'in'}:${captureReset}`} dtrId={selected?.id} disabled={!deployed || action.busy || Boolean(clockInBlock)} onBusy={setLocating} onCapture={value => { setCapture(value); setLocation(value?.location ?? null); setLocationMessage(value ? 'Fresh selfie and location captured.' : '') }} />{!selected && <label>Tasks for today<textarea name="tasks_completed" maxLength={4000} /></label>}<div className="sw-actions"><button className="primary-button" disabled={!deployed || action.busy || locating || !capture || Boolean(clockInBlock)}>{selected ? 'Submit clock-out' : 'Record clock-in'}</button>{selected && <button type="button" disabled={action.busy || locating} onClick={() => { setSelected(null); setLocation(null); setLocationMessage('') }}>Cancel clock-out</button>}</div>{locationMessage && <p role="status">{locationMessage}</p>}{location && <AttendanceLocation {...location} draft />}</form></section>}<section className="sw-card"><div className="sw-section-head"><h2>Attendance history</h2><button disabled={action.busy} onClick={() => { state.refresh(); refreshSchedule() }}>Refresh records</button></div><div className="sw-table-scroll"><table><thead><tr><th>Date</th><th>Time in</th><th>Time out</th><th>Working hours (breaks excluded)</th><th>Status</th><th>Actions</th></tr></thead><tbody>{state.data.records.items.map(record => <tr key={record.id}><td>{record.date.slice(0, 10)}</td><td>{record.time_in}</td><td>{record.time_out || '—'}</td><td>{record.total_hours ?? '—'}</td><td><Badge value={record.status} /></td><td><button type="button" className="outline-button" aria-haspopup="dialog"
      onClick={() => setActionsRecord(record)}>View record</button></td></tr>)}</tbody></table></div>{!state.data.records.items.length && <Empty>No attendance records yet.</Empty>}<Pagination page={page} total={state.data.records.total} change={setPage} /></section><section className="sw-card"><h2>Export attendance</h2><form className="sw-form" onSubmit={e => { e.preventDefault(); const term = exportTerm || (state.data!.terms[0] ? `${state.data!.terms[0].academic_year}|${state.data!.terms[0].semester}` : ''); const [year, semester] = term.split('|'); if (year && semester) void exportAction.run(() => saveStudentFile(`/excel/export/dtr?academic_year=${encodeURIComponent(year)}&semester=${encodeURIComponent(semester)}&format=pdf&approved_only=${approvedOnly}`, `AIMS-DTR-${year}-S${semester}.pdf`), 'Attendance export downloaded.') }}><label>Academic term<select value={exportTerm} onChange={e => setExportTerm(e.target.value)} disabled={!state.data.terms.length}>{state.data.terms.map(term => <option key={`${term.academic_year}|${term.semester}`} value={`${term.academic_year}|${term.semester}`}>AY {term.academic_year} · Semester {term.semester}</option>)}</select></label><label className="sw-inline"><input type="checkbox" checked={approvedOnly} onChange={e => setApprovedOnly(e.target.checked)} />Approved records only</label><button disabled={exportAction.busy || !state.data.terms.length}>Download DTR PDF</button></form></section><section className="sw-card"><h2>Correction history</h2>{state.data.corrections.length ? state.data.corrections.map(correction => <article className="sw-row" key={correction.id}><Badge value={correction.status} /><p>{correction.reason || correction.history?.[0]?.reason}</p><p>Requested times: {correction.proposed?.time_in} – {correction.proposed?.time_out}</p>{correction.history?.map((event, index) => <p key={index}>{human(event.action)} · {event.reason}</p>)}</article>) : <Empty>No time correction requests.</Empty>}</section></>}{preview && <FilePreview {...preview} close={() => setPreview(null)} />}</>
}
