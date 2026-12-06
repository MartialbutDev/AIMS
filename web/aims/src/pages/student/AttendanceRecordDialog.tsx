import { AttendanceEvidence, OvertimeSummary } from '../../components/AttendanceEvidence'
import { FormDialog } from '../../components/FormDialog'
import type { Dtr } from '../../services/studentService'
import { useAttendanceBreak } from './AttendanceBreakControls'
import { AttendanceLocation } from './AttendanceLocation'
import { attendanceClockTime, attendanceDuration } from './studentSubmissionResults'
import './attendance-record-dialog.css'

function recordStatus(record: Dtr, isToday: boolean) {
  if (record.status === 'rejected') return { label: 'Rejected', tone: 'bad' }
  if (record.company_status === 'disputed') return { label: 'Attendance disputed', tone: 'bad' }
  if (record.status === 'approved') return { label: 'Approved', tone: 'good' }
  if (record.status === 'pending' && !record.time_out) {
    return { label: !isToday ? 'Clock-out missing' : record.on_break ? 'On break' : 'Shift in progress', tone: 'neutral' }
  }
  return { label: record.company_status === 'confirmed' ? 'Awaiting coordinator approval' : 'Awaiting company confirmation', tone: 'neutral' }
}

const dateLabel = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const manilaDate = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Manila' })

export function attendanceWorkday() {
  const { year, month, day } = Object.fromEntries(manilaDate.formatToParts().map(part => [part.type, part.value]))
  return `${year}-${month}-${day}`
}

export function AttendanceRecordDialog({ record, today, mayEdit, busy, close, clockOut, correct, preview, onBreakChange }: {
  record: Dtr
  today?: string
  mayEdit: boolean
  busy: boolean
  close: () => void
  clockOut: () => void
  correct: () => void
  preview: (phase: 'in' | 'out') => void
  onBreakChange: (record: Dtr) => void
}) {
  const date = record.date.slice(0, 10)
  const isToday = date === (today || attendanceWorkday())
  const breakControl = useAttendanceBreak(record, onBreakChange)
  const status = recordStatus(record, isToday)
  const dateValue = new Date(date + 'T00:00:00Z')
  const heading = Number.isNaN(dateValue.getTime()) ? date : dateLabel.format(dateValue)
  const open = record.status === 'pending' && !record.time_out
  const showClockOut = open && isToday
  const missedClockOut = open && date < (today || attendanceWorkday())
  const actionHint = showClockOut && record.on_break ? 'End your break before clocking out.'
    : showClockOut && !mayEdit ? 'Clock-out requires an active internship.'
    : missedClockOut ? 'Contact your coordinator for help with the missing clock-out.'
    : ''
  const clockIn = attendanceClockTime(record.time_in)
  const clockOutTime = attendanceClockTime(record.time_out)
  const duration = attendanceDuration(record.total_hours)
  const breakTime = attendanceDuration((record.break_seconds ?? 0) / 3600)
  const showCompanyFeedback = record.company_status === 'disputed' && !!record.company_feedback

  return <FormDialog title={`Attendance record · ${heading}`} className="student-attendance-record" busy={breakControl.busy} close={close}>
    <div className="student-attendance-record-body">
      <div><span className={`sw-badge ${status.tone}`}>{status.label}</span></div>
      <dl className="student-attendance-summary">
        <div><dt>Clocked in at</dt><dd>{clockIn || 'Time unavailable'}</dd></div>
        <div><dt>Clock-out</dt><dd>{clockOutTime || 'Clock-out not yet recorded'}</dd></div>
        <div><dt>Break time{record.on_break && <small>Completed breaks</small>}</dt><dd>{breakTime || 'Time unavailable'}</dd></div>
        <div><dt>{record.overtime ? 'Regular work' : 'Worked time'} <small>Breaks excluded</small></dt><dd>{duration || 'Available after clock-out'}</dd></div>
      </dl>
      <small className="student-attendance-timezone">Philippine time</small>
      {record.overtime && <OvertimeSummary overtime={record.overtime} />}
      {(record.feedback || showCompanyFeedback) && <section className="sw-notice student-attendance-feedback" aria-label="Review feedback">
        <strong>Review feedback</strong>
        {showCompanyFeedback && <p>{record.company_feedback}</p>}
        {record.feedback && (!showCompanyFeedback || record.feedback !== record.company_feedback) && <p>{record.feedback}</p>}
      </section>}
      {actionHint && <p className="student-attendance-next">{actionHint}</p>}
      {breakControl.error && <p className="sw-notice error student-attendance-next" role="alert">{breakControl.error}</p>}
      {(showClockOut || (mayEdit && !missedClockOut)) && <div className="sw-actions student-attendance-record-actions">
        {showClockOut && <button type="button" className="primary-button" disabled={!mayEdit || busy || record.on_break || breakControl.busy || breakControl.needsRefresh} onClick={clockOut}>Clock out</button>}
        {showClockOut && mayEdit && !breakControl.needsRefresh && <button type="button"
          className={record.on_break ? 'primary-button' : 'outline-button'}
          disabled={busy || breakControl.busy || !breakControl.canChange} onClick={breakControl.change}>
          {breakControl.busy ? 'Saving…' : record.on_break ? 'End break' : 'Start break'}
        </button>}
        {breakControl.needsRefresh && <button type="button" className="outline-button" disabled={breakControl.busy} onClick={breakControl.refresh}>
          {breakControl.busy ? 'Refreshing…' : 'Refresh break status'}
        </button>}
        {mayEdit && !missedClockOut && <button type="button" className="outline-button" disabled={busy || breakControl.busy} onClick={correct}>Request correction</button>}
      </div>}
      <details className="student-attendance-evidence">
        <summary>View attendance evidence</summary>
        <div className="student-attendance-evidence-body">
          <div className="sw-actions">
            <button type="button" className="outline-button" onClick={() => preview('in')}>View clock-in photo</button>
            {record.time_out && <button type="button" className="outline-button" onClick={() => preview('out')}>View clock-out photo</button>}
          </div>
          <AttendanceEvidence record={record} showOvertime={false} />
          <AttendanceLocation latitude={record.latitude} longitude={record.longitude} address={record.location_address} />
          {record.tasks_completed && <p>{record.tasks_completed}</p>}
        </div>
      </details>
    </div>
  </FormDialog>
}
