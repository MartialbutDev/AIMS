import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationDestination } from '../src/services/notificationRouting.ts'
import { activityCategoriesForSection } from '../src/services/activitySections.ts'
test('coordinator attendance and journals belong to Students', () => {
  assert.deepEqual(activityCategoriesForSection('applications'), ['applications'])
  assert.ok(activityCategoriesForSection('students').includes('attendance'))
  assert.ok(activityCategoriesForSection('students').includes('journals'))
  assert.equal(notificationDestination({ student_id: 'student', journal_id: 'entry' }, 'journal', 'coordinator'), '/coordinator/students?student=student&section=journals&journal=entry')
})
test('correction notifications lead to the correct review workspace',()=>{
  assert.equal(notificationDestination({source:'dtr_correction',web_path:'/coordinator/students'},'dtr','coordinator'),'/coordinator/dtr-corrections')
  assert.equal(notificationDestination({source:'dtr_correction'},'dtr','company'),'/company/dtr-corrections')
  assert.equal(notificationDestination({source:'dtr_correction'},'dtr','student'),'/student/attendance')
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
