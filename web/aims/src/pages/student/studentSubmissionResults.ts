type AttendanceResult = { time_in?: string | null; time_out?: string | null; total_hours?: number | null }

export function attendanceClockTime(value?: string | null) {
  const match = /^(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value ?? '')
  if (!match) return ''
  const hour = Number(match[1])
  if (hour > 23 || Number(match[2]) > 59) return ''
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`
}

export function attendanceDuration(hours?: number | null) {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) return ''
  const minutes = Math.round(hours * 60)
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function attendanceResult(phase: 'in' | 'out', record: AttendanceResult = {}) {
  const clock = attendanceClockTime(phase === 'out' ? record.time_out : record.time_in)
  const time = clock ? clock + ' (Philippine time)' : ''
  const hours = phase === 'out' ? attendanceDuration(record.total_hours) : ''
  const duration = hours ? hours + ' worked, excluding breaks.' : ''
  return {
    title: phase === 'out' ? 'Clock-out recorded' : 'Clock-in recorded',
    detail: [time, duration].filter(Boolean).join(' · '),
    nextStep: phase === 'out' ? 'Your company supervisor confirms this entry first. Your coordinator gives final approval.' : 'Clock out when your shift ends.',
  }
}

export function journalResult(week: number, replaced = false) {
  return {
    title: replaced ? 'Journal PDF replaced' : 'Journal submitted for review',
    detail: `Week ${week}`,
    nextStep: replaced ? 'Submit this draft when it’s ready for your coordinator to review.' : 'Your coordinator will review your journal.',
  }
}
