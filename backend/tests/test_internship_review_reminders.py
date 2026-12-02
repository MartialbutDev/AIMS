"""Check timing, handoffs and deduplication with synthetic internship records."""
import json
import unittest
from datetime import datetime, time, timedelta, timezone
from unittest.mock import patch

import test_direct_placements as fixtures
from app.core.config import settings
from app.models.application import Application
from app.models.document import Document, DocumentType
from app.models.document_deadline import DocumentDeadline
from app.models.dtr import DTR, DTRStatus
from app.models.dtr_correction import DTRCorrection
from app.models.internship_completion import InternshipCompletionCase, InternshipCompletionEvent
from app.models.internship_deployment import DeploymentStatus
from app.models.internship_reminder import AttendanceAbsenceRequest
from app.models.journal import Journal, JournalStatus
from app.models.notification import Notification
from app.services.internship_review_reminders import process_internship_review_reminders
from app.services.push_service import notification_route, phone_preview


class InternshipReviewReminderTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.DirectPlacementTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.db = self.fixture.db
        for name, value in [('CURRENT_ACADEMIC_YEAR', '2026-2027'), ('CURRENT_SEMESTER', '1')]:
            setting = patch.object(settings, name, value)
            setting.start()
            self.addCleanup(setting.stop)
        self.friday = datetime(2026, 11, 27, 2, tzinfo=timezone.utc)
        self.tuesday = self.friday + timedelta(days=4)
        self.wednesday = self.friday + timedelta(days=5)
        _, self.deployment = self.fixture.accepted()
        self.deployment.created_at = self.friday.replace(tzinfo=None)
        self.application = self.db.get(Application, self.deployment.application_id)
        self.db.commit()

    def reminders(self, title):
        return self.db.query(Notification).filter_by(title=title).all()

    def deploy(self):
        self.deployment.status = DeploymentStatus.DEPLOYED
        self.deployment.deployment_date = self.friday.date() - timedelta(days=10)
        self.deployment.confirmed_at = self.friday.replace(tzinfo=None)
        self.deployment.confirmed_by = 'c1'
        self.db.commit()

    def test_start_date_waits_for_readiness_and_is_sent_only_once(self):
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        self.fixture.documents()
        for document in self.db.query(Document).filter_by(uploaded_by='s1'):
            document.reviewed_at = self.friday.replace(tzinfo=None)
        self.application.acceptance_letter = {'status': 'verified', 'reviewed_at': self.friday.isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 1)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 1)
        notice, = self.reminders('Start date still needed')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['application_id'], self.application.id)
        self.db.delete(notice)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)

    def test_predeployment_notice_requires_verified_acceptance_and_document_checklist(self):
        title = 'Your pre-deployment documents are verified'
        self.fixture.documents(include_acceptance=False)
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)
        self.application.acceptance_letter = {'status': 'verified', 'reviewed_at': self.friday.isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 1)
        notice, = self.reminders(title)
        self.assertEqual(notice.user_id, 's1')
        self.assertEqual(notification_route(notice), '/(student)/pre-deployment')
        self.assertEqual(phone_preview(notice)[0], title)
        self.db.delete(notice)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)

    def test_monday_start_reminds_coordinator_on_friday_and_skips_returned_dates(self):
        start = (self.friday + timedelta(days=3)).date()
        self.application.start_schedule = {'status': 'returned', 'start_date': start.isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)
        self.application.start_schedule = {'status': 'proposed', 'start_date': start.isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday - timedelta(days=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 1)
        notice, = self.reminders('Proposed start date is approaching')
        self.assertEqual(notice.user_id, 'c1')
        self.assertEqual(json.loads(notice.data)['deployment_id'], self.deployment.id)
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)

    def test_dtr_reminders_group_records_and_follow_the_review_turn(self):
        self.deploy()
        records = [
            DTR(id=f'dtr-{index}', student_id='s1', deployment_id=self.deployment.id,
                academic_year='2026-2027', semester='1', date=self.friday - timedelta(days=index),
                time_in=time(8), time_out=time(12), image_in_path='in.jpg', image_out_path='out.jpg',
                status=DTRStatus.SUBMITTED, company_status='awaiting',
                submitted_date=self.friday.replace(tzinfo=None))
            for index in range(2)
        ]
        self.db.add_all(records)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 2)
        notice, = self.reminders('DTR review still pending')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['record_count'], 2)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        for record in records:
            record.company_status = 'confirmed'
            record.company_review_revision = record.attendance_revision
            record.company_reviewed_by = 'hte'
            record.company_reviewed_at = self.tuesday.replace(tzinfo=None)
        records[1].status = DTRStatus.APPROVED
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday + timedelta(days=2)), 1)
        self.assertEqual({notice.user_id for notice in self.reminders('DTR review still pending')}, {'hte', 'c1'})

    def test_passed_start_date_reminds_on_next_weekday_once(self):
        self.application.start_schedule = {'status': 'proposed', 'start_date': self.friday.date().isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday + timedelta(days=2)), 0)
        monday = self.friday + timedelta(days=3)
        self.assertEqual(process_internship_review_reminders(self.db, monday), 1)
        notice, = self.reminders('Proposed start date passed — deployment still pending')
        self.assertEqual(notice.user_id, 'c1')
        self.assertEqual(json.loads(notice.data)['deployment_id'], self.deployment.id)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)

    def test_start_correction_waits_two_business_days_and_stops_when_replaced(self):
        returned = {'status': 'returned', 'start_date': self.friday.date().isoformat(),
                    'updated_at': self.friday.isoformat()}
        self.application.start_schedule = returned
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 1)
        notice, = self.reminders('Start date correction still needed')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['application_id'], self.application.id)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        self.application.start_schedule = {**returned, 'status': 'proposed',
                                           'start_date': (self.tuesday + timedelta(days=14)).date().isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)

    def test_monday_absence_reminds_on_friday_and_skips_decided_or_emergency_requests(self):
        self.deploy()
        monday = self.friday.date() + timedelta(days=3)
        for identifier, workday, kind, status in (
            ('planned', monday, 'planned', 'pending'),
            ('approved', monday - timedelta(days=1), 'planned', 'approved'),
            ('emergency', monday - timedelta(days=2), 'emergency', 'pending'),
        ):
            self.db.add(AttendanceAbsenceRequest(id=identifier, deployment_id=self.deployment.id, workday=workday,
                                                 kind=kind, status=status, reason='Private fixture reason'))
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday - timedelta(days=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 1)
        notice, = self.reminders('Absence request needs a decision')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['absence_id'], 'planned')
        self.assertNotIn('Private fixture reason', notice.message)
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)

    def test_journal_reminders_group_due_records_for_only_the_assigned_coordinator(self):
        for index, status in enumerate((JournalStatus.SUBMITTED, JournalStatus.REVIEWING, JournalStatus.APPROVED)):
            self.db.add(Journal(id=f'journal-{index}', student_id='s1', week=index + 1, title='Fixture',
                                academic_year='2026-2027', semester='1', file_path='fixture.pdf', status=status,
                                submitted_date=self.friday.replace(tzinfo=None)))
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 2)
        notice, = self.reminders('Weekly journals still awaiting review')
        self.assertEqual(notice.user_id, 'c1')
        self.assertEqual(json.loads(notice.data)['record_count'], 2)
        self.db.delete(notice)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)

    def test_completion_reminders_restart_the_clock_at_company_confirmation(self):
        self.deploy()
        case = InternshipCompletionCase(id='completion', deployment_id=self.deployment.id, status='requested',
                                        submitted_at=self.friday.replace(tzinfo=None))
        self.db.add(case)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 1)
        notice, = self.reminders('Completion review still pending')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)
        case.status = 'company_confirmed'
        case.version += 1
        case.company_confirmation = {'confirmed_at': self.wednesday.isoformat()}
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday + timedelta(days=4)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday + timedelta(days=5)), 1)
        self.assertEqual({notice.user_id for notice in self.reminders('Completion review still pending')}, {'hte', 'c1'})
        case.status = 'acknowledged'
        case.version += 1
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday + timedelta(days=10)), 0)

    def disputed_attendance(self):
        self.deploy()
        record = DTR(id='disputed', student_id='s1', deployment_id=self.deployment.id,
                     academic_year='2026-2027', semester='1', date=self.friday,
                     time_in=time(8), time_out=time(12), image_in_path='in.jpg', image_out_path='out.jpg',
                     status=DTRStatus.SUBMITTED, company_status='disputed', company_reviewed_by='hte',
                     company_reviewed_at=self.friday.replace(tzinfo=None), submitted_date=self.friday.replace(tzinfo=None))
        self.db.add(record)
        self.db.commit()
        return record

    def test_time_correction_follows_review_stage_and_suppresses_dispute_reminder(self):
        record = self.disputed_attendance()
        correction = DTRCorrection(id='fix', dtr_id=record.id, deployment_id=self.deployment.id,
                                   student_id='s1', status='company_review', original={}, proposed={},
                                   history=[], created_at=self.friday.replace(tzinfo=None))
        self.db.add(correction)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 1)
        notice, = self.reminders('Time correction awaiting review')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['correction_id'], correction.id)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        correction.status = 'coordinator_review'
        correction.history = [{'action': correction.status, 'at': self.tuesday.isoformat()}]
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday + timedelta(days=2)), 1)
        self.assertEqual({notice.user_id for notice in self.reminders('Time correction awaiting review')}, {'hte', 'c1'})
        self.assertEqual(self.reminders('Attendance dispute still unresolved'), [])
        correction.status = 'declined'
        record.status = DTRStatus.REJECTED
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday + timedelta(days=3)), 0)

    def test_dispute_only_reminds_linked_supervisor_once_and_stops_when_resolved(self):
        record = self.disputed_attendance()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 1)
        notice, = self.reminders('Attendance dispute still unresolved')
        self.assertEqual(notice.user_id, 'hte')
        self.assertEqual(json.loads(notice.data)['dtr_id'], record.id)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        record.company_status = 'confirmed'
        record.status = DTRStatus.APPROVED
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)

    def test_returned_completion_uses_return_time_and_reminds_only_student(self):
        self.deploy()
        case = InternshipCompletionCase(id='returned', deployment_id=self.deployment.id, status='returned',
                                        version=2, submitted_at=(self.friday - timedelta(days=8)).replace(tzinfo=None))
        self.db.add(case)
        self.db.flush()
        self.db.add(InternshipCompletionEvent(case_id=case.id, actor_id='c1', action='returned',
                    reason='Private return feedback', details={}, created_at=self.friday.replace(tzinfo=None)))
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 1)
        notice, = self.reminders('Completion request returned — action still needed')
        self.assertEqual(notice.user_id, 's1')
        self.assertEqual(json.loads(notice.data)['deployment_id'], self.deployment.id)
        self.assertEqual(notification_route(notice), '/(student)/completion')
        self.assertNotIn('Private return feedback', ' '.join(phone_preview(notice)))
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
        case.status = 'requested'
        case.version += 1
        case.submitted_at = self.wednesday.replace(tzinfo=None)
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.wednesday), 0)

    def test_overdue_documents_are_grouped_and_skip_pending_verified_and_extended_items(self):
        for kind in ('resume', 'application_letter', 'waiver', 'medical_certificate', 'orientation'):
            self.db.add(DocumentDeadline(id=kind, coordinator_id='c1', academic_year='2026-2027',
                                         semester='1', document_type=kind, due_date=self.friday.date()))
        self.db.add(DocumentDeadline(id='extended', coordinator_id='c1', student_id='s1', academic_year='2026-2027',
                                     semester='1', document_type='orientation', due_date=self.wednesday.date()))
        for kind, status in (('waiver', 'pending'), ('medical_certificate', 'verified')):
            self.db.add(Document(id=kind, uploaded_by='s1', type=DocumentType(kind), academic_year='2026-2027',
                                 semester='1', file_path='fixture.pdf', verification_status=status))
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db, self.friday), 0)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 2)
        notice, = self.reminders('Required document still missing after the deadline')
        self.assertEqual(notice.user_id, 'c1')
        self.assertEqual(json.loads(notice.data)['record_count'], 2)
        self.assertEqual(process_internship_review_reminders(self.db, self.tuesday), 0)
