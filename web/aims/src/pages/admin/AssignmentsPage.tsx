import { useEffect, useRef, useState, type FormEvent } from 'react'
import { assignStudentToCoordinator, getCoordinatorAssignments } from '../../services/coordinatorAssignmentService'
import type { CoordinatorAssignments } from '../../services/coordinatorAssignmentService'
import type { AdminUser } from '../../types/dashboard'
import './user-management.css'

export function StudentCoordinatorDialog({ student, onClose }: { student: AdminUser; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<CoordinatorAssignments | null>(null)
  const [coordinatorId, setCoordinatorId] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedName, setSavedName] = useState('')

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    let active = true
    getCoordinatorAssignments()
      .then(result => { if (active) setData(result) })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Could not load assignments.') })
    return () => { active = false; element?.close() }
  }, [])

  const current = data?.coordinators.find(group => group.students.some(row => row.id === student.id))
  const review = data?.program_review.find(row => row.id === student.id)
  const record = review ?? current?.students.find(row => row.id === student.id) ?? data?.unassigned_students.find(row => row.id === student.id)
  const previousId = review?.previous_coordinator_id ?? current?.id
  const eligible = data?.coordinators.filter(group =>
    group.can_assign && (group.id !== previousId || Boolean(review)) && (!record?.program || record.program === group.program),
  ) ?? []
  const next = eligible.find(group => group.id === coordinatorId)
  const canSave = Boolean(record && next && (record.program || confirmed))

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSave || !data || !next || !record || saving) return
    setSaving(true)
    setError('')
    try {
      await assignStudentToCoordinator(next.id, student.id, data.academic_year, data.semester,
        record.program ? undefined : next.program ?? undefined, previousId)
      setSavedName(next.name)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save the assignment.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog ref={dialog} className="manage-user-dialog" aria-labelledby="student-assignment-title"
      onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
      <header>
        <h2 id="student-assignment-title">Reassign coordinator</h2>
        <button type="button" className="manage-user-close" aria-label="Close dialog" disabled={saving} onClick={onClose}>×</button>
      </header>
      <p><strong>{student.firstName} {student.lastName}</strong></p>
      {!data && !error && <p role="status">Loading current assignment…</p>}
      {data && <p>AY {data.academic_year} · Semester {data.semester} · {record?.program ?? 'Program unconfirmed'}</p>}
      {savedName ? <p role="status">Assigned to {savedName} for the current term.</p> : data && (
        <form onSubmit={save} aria-busy={saving}>
          {record ? <>
            <p>Current coordinator · {review?.previous_coordinator_name ?? current?.name ?? 'Unassigned'}</p>
            {eligible.length > 0 ? <>
              <label>Coordinator
                <select required value={coordinatorId} disabled={saving} onChange={event => {
                  setCoordinatorId(event.target.value)
                  setConfirmed(false)
                }}>
                  <option value="">Select a coordinator</option>
                  {eligible.map(group => <option key={group.id} value={group.id}>{group.name} · {group.program}</option>)}
                </select>
              </label>
              {!record.program && next && <label className="manage-user-program-confirmation">
                <input type="checkbox" checked={confirmed} disabled={saving} onChange={event => setConfirmed(event.target.checked)} />
                {' '}Confirm that the student belongs to {next.program}.
              </label>}
            </> : <p>No other eligible coordinator is available for this term.</p>}
          </> : <p>This student is unavailable for assignment. Close the dialog and refresh User Management.</p>}
          <footer>
            <button type="button" className="manage-user-secondary" onClick={onClose} disabled={saving}>Cancel</button>
            {eligible.length > 0 && <button type="submit" className="manage-user-primary" disabled={!canSave || saving}>
              {saving ? 'Saving…' : 'Save assignment'}
            </button>}
          </footer>
        </form>
      )}
      {error && <p role="alert" className="manage-user-error">{error}</p>}
      {savedName && <footer><button type="button" className="manage-user-primary" onClick={onClose}>Done</button></footer>}
    </dialog>
  )
}
