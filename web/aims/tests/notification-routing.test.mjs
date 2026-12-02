import assert from 'node:assert/strict'
import test from 'node:test'
import { notificationDestination } from '../src/services/notificationRouting.ts'

test('student notification honors a school-placement destination ahead of generic application fallback', () => {
  assert.equal(notificationDestination({web_path:'/student/direct-placements'}, 'application', 'student'), '/student/direct-placements')
})

test('student attendance and pre-deployment follow-ups open the relevant screen', () => {
  assert.equal(notificationDestination({ source: 'attendance_schedule_changed' }, 'dtr', 'student'), '/student/attendance')
  assert.equal(notificationDestination({ source: 'scheduled_internship_reminder', reminder_kind: 'previous_attendance_open', dtr_id: 'old-dtr' }, 'dtr', 'student'), '/student/attendance?dtr=old-dtr')
  assert.equal(notificationDestination({ source: 'predeployment_verified' }, 'document', 'student'), '/student/pre-deployment')
})
test('student attendance and journal notifications reach the corresponding student records', () => {
  assert.equal(notificationDestination(null, 'dtr', 'student'), '/student/attendance')
  assert.equal(notificationDestination(null, 'journal', 'student'), '/student/journals')
})
test('notification links cannot point students into staff workspaces or external sites', () => {
  assert.equal(notificationDestination({web_path:'/admin/users'}, 'system', 'student'), null)
  assert.equal(notificationDestination({web_path:'https://example.invalid/student/documents'}, 'system', 'student'), null)
  assert.equal(notificationDestination({web_path:'/student/documents/../../admin'}, 'system', 'student'), null)
})
test('completion and existing staff notification destinations remain supported', () => {
  assert.equal(notificationDestination({source:'completion',web_path:'/student/completion'}, 'system', 'student'), '/student/completion')
  assert.equal(notificationDestination(null, 'application', 'company'), '/company/applications')
  assert.equal(notificationDestination({web_path:'/coordinator/students'}, 'system', 'coordinator'), '/coordinator/students')
})

test('follow-up reminders link to the relevant record or deadline panel', () => {
  const correction = { source: 'dtr_correction', correction_id: 'fix-1' }
  assert.equal(notificationDestination(correction, 'dtr', 'company'), '/company/dtr-corrections?correction=fix-1')
  assert.equal(notificationDestination(correction, 'dtr', 'coordinator'), '/coordinator/dtr-corrections?correction=fix-1')
  assert.equal(notificationDestination({ source: 'completion', action: 'returned_reminder', deployment_id: 'dep-1' }, 'system', 'student'), '/student/completion?deployment=dep-1')
  assert.equal(notificationDestination({ source: 'attendance_review', dtr_id: 'dtr-1', deployment_id: 'dep-1' }, 'dtr', 'company'), '/company/interns?deployment=dep-1&dtr=dtr-1')
  assert.equal(notificationDestination({ source: 'overdue_document_summary', document_type: 'orientation' }, 'document', 'coordinator'), '/coordinator/document-verification?deadlines=overdue&document=orientation#document-submission-deadlines')
})
