import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationDestination } from '../src/services/notificationRouting.ts'
import { activityCategoriesForSection } from '../src/services/activitySections.ts'
test('coordinator attendance and journals belong to Students', () => {
  assert.ok(!activityCategoriesForSection('applications').includes('attendance'))
  assert.ok(!activityCategoriesForSection('applications').includes('journals'))
  assert.ok(activityCategoriesForSection('students').includes('attendance'))
  assert.ok(activityCategoriesForSection('students').includes('journals'))
  assert.equal(notificationDestination({ student_id: 'student', journal_id: 'entry' }, 'journal', 'coordinator'), '/coordinator/students?student=student&section=journals&journal=entry')
})

test('workflow indicators and bell links use the relevant review record', () => {
  assert.ok(activityCategoriesForSection('documents-to-sign').includes('signing'))
  assert.ok(activityCategoriesForSection('applications').includes('acceptance_letters'))
  assert.ok(activityCategoriesForSection('attendance').includes('absences'))
  assert.ok(activityCategoriesForSection('interns').includes('absences'))
  assert.ok(activityCategoriesForSection('companies').includes('company_requests'))
  assert.equal(notificationDestination({source:'faculty_letter',action:'signature_requested',letter_id:'letter'},'application','coordinator'),'/coordinator/documents-to-sign?letter=letter')
  assert.equal(notificationDestination({source:'acceptance_letter',application_id:'app'},'application','coordinator'),'/coordinator/applications?view=reviews&application=app')
  assert.equal(notificationDestination({source:'application',application_id:'app'},'application','student','Acceptance Letter verified'),'/student/applications?id=app')
  assert.equal(notificationDestination({source:'deployment_review',deployment_id:'dep',student_id:'student'},'application','coordinator'),'/coordinator/students?student=student&deployment=dep#deployment-approval-heading')
  assert.equal(notificationDestination({source:'attendance_review',dtr_id:'dtr',deployment_id:'dep'},'dtr','company'),'/company/interns?deployment=dep&dtr=dtr')
  assert.equal(notificationDestination({source:'attendance_review',dtr_id:'dtr'},'dtr','student'),'/student/attendance?dtr=dtr')
  assert.equal(notificationDestination({source:'completion',deployment_id:'dep'},'system','coordinator'),'/coordinator/completion?deployment=dep')
  assert.equal(notificationDestination({source:'attendance_absence',deployment_id:'dep',absence_id:'absence'},'dtr','company'),'/company/interns?deployment=dep&absence=absence')
  assert.equal(notificationDestination({source:'company_request',request_id:'request'},'application','coordinator'),'/coordinator/applications?view=reviews&request=request#company-requests')
  assert.equal(notificationDestination({source:'company_moa',company_id:'partner'},'system','career-center'),'/career-center/companies?partner=partner')
})
test('signature reminders open the letter in the current signer’s workspace', () => {
  const reminder = { source: 'faculty_letter', action: 'signature_reminder', letter_id: 'letter', company_id: 'partner' }
  assert.equal(notificationDestination({ ...reminder, signing_role: 'coordinator' }, 'application', 'coordinator'),
    '/coordinator/applications?company=partner&view=applicants&letter=letter')
  assert.equal(notificationDestination({ ...reminder, signing_role: 'coordinator_department_head' }, 'application', 'coordinator'),
    '/coordinator/documents-to-sign?letter=letter')
  assert.equal(notificationDestination(reminder, 'application', 'department-head'), '/department-head/documents-to-sign?letter=letter')
  assert.equal(notificationDestination(reminder, 'application', 'dean'), '/dean/documents-to-sign?letter=letter')
})

test('correction notifications lead to the correct review workspace',()=>{
  assert.equal(notificationDestination({source:'dtr_correction',web_path:'/coordinator/students'},'dtr','coordinator'),'/coordinator/dtr-corrections')
  assert.equal(notificationDestination({source:'dtr_correction'},'dtr','company'),'/company/dtr-corrections')
  assert.equal(notificationDestination({source:'dtr_correction'},'dtr','student'),'/student/attendance')
})

test('placement reminders open the exact proposal, applicant, or Acceptance Letter', () => {
  assert.equal(notificationDestination({source:'direct_placement',placement_id:'proposal'},'application','student'),
    '/student/direct-placements?placement=proposal')
  assert.equal(notificationDestination({source:'company_placement_letter',application_id:'app'},'application','company'),
    '/company/applications?application=app')
  assert.equal(notificationDestination({source:'acceptance_letter',application_id:'app'},'application','coordinator'),
    '/coordinator/applications?view=reviews&application=app')
})
test('internship review reminders reach the corresponding workbench', () => {
  const start = { source: 'deployment_review', application_id: 'app', deployment_id: 'dep', student_id: 'student' }
  assert.equal(notificationDestination(start, 'application', 'company'), '/company/applications?application=app&view=progress')
  assert.equal(notificationDestination(start, 'application', 'coordinator'), '/coordinator/students?student=student&deployment=dep#deployment-approval-heading')
  const attendance = { source: 'dtr_review_reminder', dtr_id: 'row', deployment_id: 'dep' }
  assert.equal(notificationDestination({ ...attendance, record_count: 1 }, 'dtr', 'company'), '/company/interns?deployment=dep&dtr=row#workplace-attendance')
  assert.equal(notificationDestination({ ...attendance, record_count: 3 }, 'dtr', 'coordinator'), '/coordinator/applications?view=reviews&tab=attendance')
  assert.equal(notificationDestination({ source: 'completion', deployment_id: 'dep' }, 'application', 'company'), '/company/completion?deployment=dep')
  assert.equal(notificationDestination({ source: 'attendance_absence', absence_id: 'absence', deployment_id: 'dep' }, 'dtr', 'company'),
    '/company/interns?deployment=dep&absence=absence')
  const journal = { source: 'journal_review_reminder', journal_id: 'journal', student_id: 'student' }
  assert.equal(notificationDestination({ ...journal, record_count: 1 }, 'journal', 'coordinator'),
    '/coordinator/students?student=student&section=journals&journal=journal')
  assert.equal(notificationDestination({ ...journal, record_count: 2 }, 'journal', 'coordinator'),
    '/coordinator/applications?view=reviews&tab=journals')
})

test('student source-specific activity links do not fall into a generic document or application page',()=>{
  assert.equal(notificationDestination({source:'document_template'},'document','student'),'/student/forms')
  assert.equal(notificationDestination({source:'onboarding'},'document','student'),'/student/onboarding')
  assert.equal(notificationDestination({source:'direct_placement'},'application','student'),'/student/direct-placements')
  assert.equal(notificationDestination({source:'deployment'},'application','student'),'/student/pre-deployment')
})
test('completion notices work for student route payloads without exposing arbitrary destinations',()=>{
  assert.equal(notificationDestination({source:'completion',action:'company_confirmed',application_id:'app'},'system','student'),'/student/applications?id=app')
  assert.equal(notificationDestination({source:'completion',action:'acknowledged',deployment_id:'dep'},'system','company'),'/company/interns?deployment=dep')
  assert.equal(notificationDestination({source:'completion',route:'/(student)/completion'},'system','student'),'/student/completion')
  assert.equal(notificationDestination({source:'completion'},'system','unknown'),null)
})
