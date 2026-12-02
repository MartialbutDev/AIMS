"""Placement reminders with synthetic recipients and a simulated workweek."""
import json
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import test_direct_placements as fixtures
from app.core.config import settings
from app.models.application import Application, ApplicationStatus
from app.models.direct_placement import DirectPlacement
from app.models.internship_reminder import PlacementReminderReceipt
from app.models.notification import Notification
from app.services.placement_reminders import process_placement_reminders


class PlacementReminderTests(unittest.TestCase):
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

    def proposal(self):
        response = self.fixture.propose(legacy=False)
        self.assertEqual(response.status_code, 201, response.text)
        row = self.db.get(DirectPlacement, response.json()['id'])
        row.created_at = self.friday.replace(tzinfo=None)
        self.db.commit()
        return row

    def application(self, status, **fields):
        row = Application(id='app', student_id='s1', company_id='partner', position='Intern',
                          status=status, academic_year='2026-2027', semester='1', **fields)
        self.db.add(row)
        self.db.commit()
        return row

    def assert_reminder(self, title, recipient, field, identifier):
        notice = self.db.query(Notification).filter_by(title=title).one()
        self.assertEqual(notice.user_id, recipient)
        self.assertEqual(json.loads(notice.data)[field], identifier)
        return notice

    def test_pending_proposal_reminds_student_once_and_stops_after_acknowledgement(self):
        row = self.proposal()
        self.assertEqual(process_placement_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_placement_reminders(self.db, self.tuesday), 1)
        notice = self.assert_reminder('Direct placement awaiting a response', 's1', 'placement_id', row.id)
        self.db.delete(notice)
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)
        self.assertEqual(self.fixture.decision(row.id).status_code, 200)
        self.db.query(PlacementReminderReceipt).delete()
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)

    def test_company_gets_one_reminder_three_business_days_after_forwarding(self):
        row = self.application(ApplicationStatus.ENDORSED, placement_letter={})
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)
        row.placement_letter = {'sent_at': self.friday.isoformat()}
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.tuesday), 0)
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 1)
        self.assert_reminder('Company decision still pending', 'hte', 'application_id', row.id)
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)
        row.status = ApplicationStatus.REJECTED
        self.db.query(PlacementReminderReceipt).delete()
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)

    def test_acceptance_reminder_is_for_assigned_coordinator_and_current_submission(self):
        row = self.application(ApplicationStatus.ACCEPTED, acceptance_letter={
            'status': 'pending', 'submission_id': 'first', 'submitted_at': self.friday.isoformat(),
        })
        self.assertEqual(process_placement_reminders(self.db, self.tuesday - timedelta(minutes=1)), 0)
        self.assertEqual(process_placement_reminders(self.db, self.tuesday), 1)
        self.assert_reminder('Acceptance Letter still awaiting review', 'c1', 'application_id', row.id)
        self.assertEqual(process_placement_reminders(self.db, self.tuesday), 0)
        row.acceptance_letter = {**row.acceptance_letter, 'status': 'verified'}
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)
        row.acceptance_letter = {'status': 'pending', 'submission_id': 'replacement',
                                 'submitted_at': self.tuesday.isoformat()}
        self.db.commit()
        self.assertEqual(process_placement_reminders(self.db, self.wednesday), 0)
        self.assertEqual(process_placement_reminders(self.db, self.tuesday + timedelta(days=2)), 1)
        self.assertEqual(self.db.query(PlacementReminderReceipt).count(), 2)
