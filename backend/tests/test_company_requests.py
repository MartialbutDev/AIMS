"""Company request workflow tests using disposable records."""
import json
import unittest
from datetime import timedelta
from unittest.mock import patch

import test_direct_placements as fixtures
from app.api.v1.endpoints import company_requests as endpoint
from app.core.config import settings
from app.models.company import Company
from app.models.company_intake import CompanyIntake
from app.models.company_request import CompanyRequest
from app.models.notification import Notification
from app.models.user import UserRole
from app.services import company_requests
from app.services.push_service import phone_preview


class CompanyRequestTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.DirectPlacementTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        self.fixture = fixture
        self.db = fixture.db
        self.client = fixture.client
        self.client.app.include_router(endpoint.router)
        self.path = "/company-requests"
        term = ("2026-2027", "1")
        for target, name, value in [
            (endpoint, "get_current_academic_term", term),
            (company_requests, "get_current_academic_term", term),
        ]:
            patcher = patch.object(target, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for name, value in zip(("CURRENT_ACADEMIC_YEAR", "CURRENT_SEMESTER"), term):
            patcher = patch.object(settings, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.data = {
            "company_name": "North Test Labs",
            "address": "103 Test Avenue",
            "contact_email": "contact@example.com",
            "reason": "The company offers a suitable internship.",
        }

    def submit(self, **changes):
        self.fixture.as_user("s1", UserRole.STUDENT)
        response = self.client.post(self.path, json={**self.data, **changes})
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def review(self, row, action, **changes):
        self.fixture.as_user("career", UserRole.CAREER_CENTER)
        return self.client.put(self.path + "/" + row["id"], json={
            "action": action, "version": row["version"], **changes,
        })

    def notices(self, user_id):
        return [notice for notice in self.db.query(Notification).filter_by(user_id=user_id)
                if json.loads(notice.data or "{}").get("source") == "company_request"]

    def test_existing_company_and_retry_do_not_create_duplicates(self):
        result = self.submit(company_name=" pARTner  Company ")
        self.assertEqual(result["existing_company"]["id"], "partner")
        self.assertEqual(self.db.query(CompanyRequest).count(), 0)
        original = self.submit()
        retry = self.submit(company_name=" NORTH   TEST labs ")
        self.assertTrue(retry["duplicate"])
        self.assertEqual(original["request"]["id"], retry["request"]["id"])
        self.assertEqual(self.db.query(CompanyRequest).count(), 1)
        self.assertEqual(len(self.notices("career")), 1)
        self.assertEqual(len(self.notices("c1")), 1)
        self.assertFalse(self.notices("c2"))

    def test_only_owner_assigned_coordinator_and_career_center_can_read(self):
        row = self.submit()["request"]
        for actor, role, expected in [
            ("s1", UserRole.STUDENT, 1), ("s2", UserRole.STUDENT, 0),
            ("c1", UserRole.COORDINATOR, 1), ("c2", UserRole.COORDINATOR, 0),
            ("career", UserRole.CAREER_CENTER, 1),
        ]:
            self.fixture.as_user(actor, role)
            response = self.client.get(self.path)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json()["total"], expected)
        self.fixture.as_user("c1", UserRole.COORDINATOR)
        self.assertEqual(self.client.put(self.path + "/" + row["id"],
                         json={"action": "decline", "version": 1, "note": "Already reviewed."}).status_code, 403)
        self.assertEqual(self.client.get(self.path + "/partners").status_code, 403)
        self.fixture.as_user("hte", UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.get(self.path).status_code, 403)

    def test_linked_request_requires_moa_and_open_intake(self):
        row = self.submit(company_name="Pending Company")["request"]
        self.assertEqual(row["company"]["id"], "pending")
        marked = self.review(row, "awaiting_moa")
        self.assertEqual(marked.status_code, 200, marked.text)
        self.assertEqual(marked.json()["status"], "awaiting_moa")
        self.assertEqual(self.review(row, "link", company_id="pending").status_code, 409)
        linked = self.review(marked.json(), "link", company_id="pending")
        self.assertEqual(linked.status_code, 200, linked.text)
        self.assertEqual(linked.json()["status"], "awaiting_moa")
        company = self.db.get(Company, "pending")
        company.is_moa_signed = True
        company.moa_signed_at = self.fixture.today - timedelta(days=5)
        company.moa_effective_at = self.fixture.today - timedelta(days=1)
        company.moa_expires_at = self.fixture.today + timedelta(days=100)
        company.moa_reference = "TEST-AGREEMENT"
        intake = self.db.query(CompanyIntake).filter_by(company_id="pending").one()
        intake.accepting = False
        self.db.commit()
        self.assertEqual(company_requests.process_updates(self.db), 1)
        self.fixture.as_user("s1", UserRole.STUDENT)
        self.assertEqual(self.client.get(self.path).json()["items"][0]["status"], "awaiting_intake")
        intake.accepting = True
        self.db.commit()
        self.assertEqual(company_requests.process_updates(self.db), 1)
        self.assertEqual(company_requests.process_updates(self.db), 0)
        self.assertEqual(self.client.get(self.path).json()["items"][0]["status"], "available")
        notice = next(notice for notice in self.notices("s1") if json.loads(notice.data).get("status") == "available")
        self.assertEqual(json.loads(notice.data)["route"], "/(student)/applications/new")
        self.assertEqual(phone_preview(notice)[0], "Requested company available to apply")

    def test_decline_requires_a_reason_and_invalid_contact_creates_no_request(self):
        self.fixture.as_user("s1", UserRole.STUDENT)
        response = self.client.post(self.path, json={**self.data, "contact_email": None})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(self.db.query(CompanyRequest).count(), 0)
        row = self.submit()["request"]
        self.assertEqual(self.review(row, "decline").status_code, 422)
        declined = self.review(row, "decline", note="The company is unable to host interns.")
        self.assertEqual(declined.status_code, 200, declined.text)
        self.assertEqual(declined.json()["status"], "declined")
        self.assertEqual(declined.json()["review_note"], "The company is unable to host interns.")
