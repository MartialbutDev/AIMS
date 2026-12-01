import unittest
from datetime import timedelta
from unittest.mock import patch

from fastapi import HTTPException

import test_direct_placements as fixtures
from app.api.v1.endpoints import companies
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.services import company_intake


class PublicCompanyDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.DirectPlacementTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.db = self.fixture.db
        self.client = self.fixture.client
        self.client.app.include_router(companies.router, prefix="/companies")
        self.client.app.dependency_overrides[companies.get_current_user] = self.require_login
        term = patch.object(company_intake, "get_current_academic_term", return_value=("2026-2027", "1"))
        term.start()
        self.addCleanup(term.stop)

    @staticmethod
    def require_login():
        raise HTTPException(401, "Sign in required")

    def test_public_directory_filters_and_paginates_without_exposing_private_fields(self):
        partner = self.db.get(Company, "partner")
        partner.contact_email = "private@example.invalid"
        self.db.commit()
        first = self.client.get("/companies/public-directory?limit=1")
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(first.headers["cache-control"], "no-store")
        page = first.json()
        self.assertEqual([item["id"] for item in page["items"]], ["other"])
        second = self.client.get("/companies/public-directory", params={"offset": page["next_offset"], "limit": 1})
        self.assertEqual(second.status_code, 200, second.text)
        item, = second.json()["items"]
        self.assertEqual(item["id"], "partner")
        self.assertEqual(set(item), {"id", "name", "industry", "address", "ustp_coverage", "remaining_slots"})
        self.assertNotIn("private@example.invalid", second.text)
        self.assertIsNone(second.json()["next_offset"])
        self.assertEqual(self.client.get("/companies/").status_code, 401)

    def test_search_matches_industry_before_pagination_and_preserves_access_rules(self):
        partner = self.db.get(Company, "partner")
        partner.industry = "Cloud Services"
        self.db.commit()
        public = self.client.get("/companies/public-directory", params={"q": "  CLOUD  ", "limit": 1})
        self.assertEqual(public.status_code, 200, public.text)
        self.assertEqual([item["id"] for item in public.json()["items"]], ["partner"])

        self.client.app.dependency_overrides[companies.get_current_user] = lambda: self.fixture.actor
        first_unfiltered = self.client.get("/companies/", params={"limit": 1})
        self.assertEqual(first_unfiltered.json()[0]["id"], "other")
        for query in ("  CLOUD  ", "pArTnEr"):
            result = self.client.get("/companies/", params={"q": query, "limit": 1})
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual([item["id"] for item in result.json()], ["partner"])
        self.assertEqual(self.client.get("/companies/", params={"q": "%"}).json(), [])

        partner.is_active = False
        self.db.commit()
        self.assertEqual(self.client.get("/companies/", params={"q": "cloud"}).json(), [])
        self.assertEqual(self.client.get("/companies/public-directory", params={"q": "cloud"}).json()["items"], [])

    def test_expired_full_and_paused_companies_are_excluded(self):
        partner = self.db.get(Company, "partner")
        partner.moa_expires_at = self.fixture.today - timedelta(days=1)
        other = company_intake.policy(self.db, "other", "2026-2027", "1")
        other.capacity = 1
        self.db.add(Application(id="seat", student_id="s1", company_id="other", position="Intern",
                                academic_year="2026-2027", semester="1", status=ApplicationStatus.ACCEPTED))
        self.db.commit()
        self.assertEqual(self.client.get("/companies/public-directory").json()["items"], [])
        partner.moa_expires_at = self.fixture.today
        policy = company_intake.policy(self.db, "partner", "2026-2027", "1")
        policy.accepting = False
        self.db.commit()
        self.assertEqual(self.client.get("/companies/public-directory?q=partner").json()["items"], [])
        policy.accepting = True
        self.db.commit()
        self.assertEqual([item["id"] for item in self.client.get("/companies/public-directory?q=PARTNER").json()["items"]], ["partner"])
        self.assertEqual(self.client.get("/companies/public-directory?q=%25").json()["items"], [])
