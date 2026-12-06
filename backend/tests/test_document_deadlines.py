"""Deadline management and scheduled delivery against a disposable database."""
import json
import unittest
from datetime import date, datetime
from unittest.mock import patch

from app.api.v1.endpoints import document_deadlines
from app.models.document import Document, DocumentType
from app.models.document_deadline import DocumentDeadline
from app.models.notification import Notification
from app.models.user import UserRole
from app.services import document_deadlines as service
from app.services import internship_reminders as reminders
from app.services.push_service import notification_route, phone_preview
import test_direct_placements as fixtures

TERM = {"academic_year": "2026-2027", "semester": "1"}
TODAY = date(2026, 11, 16)
URL = "/document-deadlines"


class DocumentDeadlineTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.DirectPlacementTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.db, self.client = self.fixture.db, self.fixture.client
        self.client.app.include_router(document_deadlines.router)
        for module in (document_deadlines, reminders):
            self.enterContext(patch.object(module, "get_current_academic_term", return_value=tuple(TERM.values())))
        self.enterContext(patch.object(service, "today_in_manila", return_value=TODAY))

    def save(self, due="2026-11-18", student_id=None, **fields):
        return self.client.put(URL + "/coordinator", json={
            **TERM, "document_type": "resume", "due_date": due, "student_id": student_id, **fields,
        })

    def tick(self, day):
        return reminders.process_internship_reminders(
            self.db, datetime(2026, 11, day, 9, tzinfo=reminders.PHILIPPINE_TIME),
        )

    def test_group_scope_individual_extension_and_term_validation(self):
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.save(student_id="s2").status_code, 404)
        self.assertEqual(self.save(semester="2").status_code, 409)
        self.assertEqual(self.save(document_type="certificate_of_completion").status_code, 422)
        self.assertEqual(self.save("2026-11-27", student_id="s1").status_code, 200)
        view = self.client.get(URL + "/coordinator").json()
        self.assertEqual(view["group_due_date"], "2026-11-18")
        self.assertEqual([student["id"] for student in view["students"]], ["s1"])
        self.fixture.as_user("s1", UserRole.STUDENT)
        individual, = self.client.get(URL + "/my").json()["items"]
        self.assertEqual(individual["due_date"], "2026-11-27")
        self.assertTrue(individual["individual"])
        self.assertEqual(self.save().status_code, 403)
        self.fixture.as_user("s2", UserRole.STUDENT)
        self.assertEqual(self.client.get(URL + "/my").json()["items"], [])
        self.fixture.as_user("c1", UserRole.COORDINATOR)
        self.assertEqual(self.save(None, student_id="s1").status_code, 200)
        self.fixture.as_user("s1", UserRole.STUDENT)
        group, = self.client.get(URL + "/my").json()["items"]
        self.assertEqual(group["due_date"], "2026-11-18")
        self.assertFalse(group["individual"])
        self.assertEqual(group["urgency"], "due_soon")

    def test_deadlines_support_application_letter_and_contract(self):
        options = self.client.get(URL + "/coordinator").json()["document_types"]
        added = {"application_letter": "Application Letter", "internship_contract": "Internship Contract"}
        self.assertEqual(options["acceptance_letter"], "Company Acceptance Letter")
        for kind, label in added.items():
            self.assertEqual(options[kind], label)
            self.assertEqual(self.save(document_type=kind).status_code, 200)
        self.fixture.as_user("s1", UserRole.STUDENT)
        items = self.client.get(URL + "/my").json()["items"]
        self.assertEqual({item["document_type"]: item["label"] for item in items}, added)
        self.assertEqual(self.tick(16), 2)

    def test_retired_insurance_deadline_is_hidden_and_does_not_send_reminders(self):
        self.db.add(DocumentDeadline(id="old-insurance", coordinator_id="c1",
                                    document_type="insurance", due_date=TODAY, **TERM))
        self.db.commit()
        self.assertNotIn("insurance", self.client.get(URL + "/coordinator").json()["document_types"])
        self.assertEqual(self.save(document_type="insurance").status_code, 422)
        self.fixture.as_user("s1", UserRole.STUDENT)
        self.assertEqual(self.client.get(URL + "/my").json()["items"], [])
        self.assertEqual(self.tick(17), 0)
        self.assertIsNotNone(self.db.get(DocumentDeadline, "old-insurance"))

    def test_individual_options_hide_approved_and_pending_documents(self):
        for kind, status in ((DocumentType.RESUME, "verified"),
                             (DocumentType.WAIVER, "pending"),
                             (DocumentType.INTERNSHIP_CONTRACT, "rejected")):
            self.db.add(Document(id=kind.value, uploaded_by="s1", type=kind,
                                 file_path="synthetic.pdf", verification_status=status, **TERM))
        self.db.commit()
        response = self.client.get(URL + "/coordinator", params={"student_id": "s1"})
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertNotIn("resume", result["document_types"])
        self.assertNotIn("waiver", result["document_types"])
        self.assertNotIn("acceptance_letter", result["document_types"])
        self.assertIn("internship_plan_contract", result["document_types"])
        self.assertNotIn("internship_contract", result["document_types"])
        self.assertNotIn("internship_plan", result["document_types"])
        self.assertIn(result["document_type"], result["document_types"])
        self.assertIn("acceptance_letter", self.client.get(URL + "/coordinator").json()["document_types"])
        self.assertEqual(self.client.get(URL + "/coordinator", params={"student_id": "s2"}).status_code, 404)
        self.assertEqual(self.save(student_id="s1").status_code, 409)
        self.assertEqual(self.save(student_id="s1", document_type="internship_plan_contract").status_code, 200)

    def test_deadlines_remind_without_deployment_and_pause_during_review(self):
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.tick(14), 0)
        self.assertEqual(self.tick(15), 1)
        self.assertEqual(self.tick(16), 0)
        notice = self.db.query(Notification).one()
        self.assertEqual(notice.user_id, "s1")
        self.assertEqual(notification_route(notice), "/(student)/documents")
        notice_data = json.loads(notice.data)
        self.assertEqual(phone_preview(notice)[0], notice.title)
        self.assertIn("Nov 18, 2026", phone_preview(notice)[1])
        check_time = datetime(2026, 11, 16, 10, tzinfo=reminders.PHILIPPINE_TIME)
        self.assertTrue(reminders.reminder_is_current(self.db, "s1", notice_data, check_time))
        document = Document(id="deadline-resume", uploaded_by="s1", type=DocumentType.RESUME,
                            file_path="synthetic.pdf", verification_status="pending", **TERM)
        self.db.add(document)
        self.db.commit()
        self.assertFalse(reminders.reminder_is_current(self.db, "s1", notice_data, check_time))
        self.assertEqual(self.tick(19), 0)
        document.verification_status = "rejected"
        self.db.commit()
        self.assertEqual(self.tick(20), 1)
        self.assertEqual(self.tick(21), 0)
        document.verification_status = "verified"
        self.db.commit()
        self.assertEqual(self.tick(26), 0)

    def test_extension_invalidates_old_reminder_and_awaiting_company_is_not_overdue(self):
        self.assertEqual(self.save().status_code, 200)
        self.assertEqual(self.tick(16), 1)
        notice = json.loads(self.db.query(Notification).one().data)
        self.assertEqual(self.save("2026-11-28", student_id="s1").status_code, 200)
        self.assertEqual(self.save("2026-11-01", document_type="acceptance_letter").status_code, 200)
        check_time = datetime(2026, 11, 16, 10, tzinfo=reminders.PHILIPPINE_TIME)
        self.assertFalse(reminders.reminder_is_current(self.db, "s1", notice, check_time))
        self.assertEqual(self.tick(17), 0)
        self.fixture.as_user("s1", UserRole.STUDENT)
        items = self.client.get(URL + "/my").json()["items"]
        letter = next(item for item in items if item["document_type"] == "acceptance_letter")
        self.assertEqual(letter["status"], "awaiting_acceptance")
        self.assertIsNone(letter["urgency"])
