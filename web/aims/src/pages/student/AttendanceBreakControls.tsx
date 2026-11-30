import { useRef, useState } from 'react'
import { ApiResponseError } from '../../services/apiClient'
import { filePath, studentApi, type Dtr } from '../../services/studentService'

export function useAttendanceBreak(record: Dtr, onChange: (record: Dtr) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const sending = useRef(false)
  const requestId = useRef('')
  const active = record.break_periods?.find(period => !period.ended_at)
  const path = `/dtr/${filePath(record.id)}`

  async function update(refresh: boolean) {
    if (sending.current || (needsRefresh && !refresh)) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      if (!refresh && !active && !requestId.current) requestId.current = crypto.randomUUID()
      const signal = AbortSignal.timeout(15_000)
      const saved = refresh ? await studentApi<Dtr>(path, { signal }) : await studentApi<Dtr>(path + '/break', {
        method: 'POST', signal,
        body: JSON.stringify({ action: active ? 'end' : 'start', break_id: active?.id || requestId.current }),
      })
      if (!refresh || saved.break_periods?.some(period => period.id === requestId.current)) requestId.current = ''
      setNeedsRefresh(false)
      onChange(saved)
    } catch (cause) {
      const uncertain = refresh || !(cause instanceof ApiResponseError) || cause.status === 409 || cause.status === 408 || cause.status >= 500
      setNeedsRefresh(uncertain)
      setError(uncertain ? 'Could not confirm the break status. Refresh it before continuing.'
        : cause instanceof Error ? cause.message : 'Could not save the break.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return { busy, error, needsRefresh, change: () => void update(false), refresh: () => void update(true),
    canChange: !record.on_break || Boolean(active) }
}
