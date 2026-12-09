import unittest
from datetime import timedelta
from unittest.mock import patch

from fastapi import HTTPException

import test_direct_placements as fixtures
from app.api.v1.endpoints import companies
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.models.document import Document, DocumentType
from app.models.user import UserRole
from app.services import company_intake


class InternshipMatchingTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.DirectPlacementTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        self.fixture = fixture
        self.db = fixture.db
        self.client = fixture.client
        self.client.app.include_router(companies.router, prefix="/companies")
        fixture.as_user("s1", UserRole.STUDENT)
        term = patch.object(company_intake, "get_current_academic_term", return_value=("2026-2027", "1"))
        term.start()
        self.addCleanup(term.stop)
        self.url = "/companies/internship-matches"
        self.partner = self.db.get(Company, "partner")
        self.other = self.db.get(Company, "other")
        self.partner.skills_wanted = ["Java", "C++", "Data analysis"]
        self.other.skills_wanted = ["Python"]
        self.db.get(Company, "pending").skills_wanted = ["Python"]
        self.db.commit()

    def add_resume(self, identifier, text, *, student="s1", status="verified", semester="1"):
        self.db.add(Document(
            id=identifier,
            type=DocumentType.RESUME,
            academic_year="2026-2027",
            semester=semester,
            uploaded_by=student,
            file_path="fixture.pdf",
            verification_status=status,
            extracted_text=text,
        ))
        self.db.commit()

    def test_ranks_companies_by_overlap_and_only_reveals_matched_labels(self):
        self.add_resume("current", "Private name and address. Skills: JavaScript, C++, DATA-ANALYSIS, Python.")
        self.add_resume("pending", "Java", status="pending")
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        items = response.json()["items"]
        self.assertEqual([item["company"]["id"] for item in items], ["other", "partner"])
        self.assertEqual(items[1]["matched_skills"], ["C++", "Data analysis"])
        self.assertEqual(items[1]["published_skill_count"], 3)
        self.assertNotIn("Private name and address", response.text)

    def test_matches_equivalent_labels_once_without_counting_links_or_related_skills(self):
        self.partner.skills_wanted = [
            "JavaScript", "JS", "Microsoft Excel", "Node.js", "C++",
            "Java", "React", "Python", "Data analysis", "GraphQL",
        ]
        self.other.skills_wanted = ["SQL"]
        self.add_resume(
            "current",
            "JS; MS Excel; NodeJS; C plus plus; React Native; "
            "data, analysis; python@example.invalid; https://example.invalid/graphql.",
        )
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.text)
        item, = response.json()["items"]
        self.assertEqual(item["matched_skills"], ["JavaScript", "Microsoft Excel", "Node.js", "C++"])
        self.assertEqual(item["published_skill_count"], 9)

    def test_expanded_vocabulary_matches_skills_from_student_projects(self):
        self.partner.skills_wanted = [
            "Next.js", "Tailwind CSS", "Exploratory Data Analysis", "Pivot Tables",
            "Wireframing", "Active Directory", "Computer Troubleshooting",
            "Technical Writing", "Proofreading",
        ]
        self.other.skills_wanted = ["Microsoft Excel", "Figma", "Interactive Prototyping"]
        self.add_resume(
            "current",
            "Class projects: Used NextJS and Tailwind. Practiced EDA with PivotTables. "
            "Created wireframes in Figma. Lab work: Microsoft Active Directory, PC troubleshooting. "
            "Documentation: Tech Writing and proof-reading. Studied Word and Prototyping.",
        )
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200, response.text)
        partner, other = response.json()["items"]
        self.assertEqual(partner["matched_skills"], self.partner.skills_wanted)
        self.assertEqual(other["matched_skills"], ["Figma"])

    def test_general_tools_do_not_imply_specific_skills(self):
        self.partner.skills_wanted = ["Pivot Tables", "Prototyping", "REST API"]
        self.other.skills_wanted = ["Technical Writing"]
        self.add_resume("current", "Tools: Microsoft Excel and Figma. Coursework: API basics and writing.")
        self.assertEqual(self.client.get(self.url).json(), {"status": "ready", "items": []})

    def test_requires_the_signed_in_students_current_approved_resume(self):
        self.add_resume("another-student", "Python", student="s2")
        self.add_resume("different-term", "Python", semester="2")
        self.add_resume("rejected", "Python", status="rejected")
        self.assertEqual(self.client.get(self.url).json(), {"status": "resume_required", "items": []})
        self.add_resume("unreadable", None)
        self.assertEqual(self.client.get(self.url).json(), {"status": "resume_text_unavailable", "items": []})

    def test_excludes_full_expired_paused_and_unlisted_positions(self):
        self.add_resume("current", "Python and C++")
        self.partner.moa_expires_at = self.fixture.today - timedelta(days=1)
        policy = company_intake.policy(self.db, "other", "2026-2027", "1")
        policy.capacity = 1
        seat = Application(id="seat", student_id="s2", company_id="other", position="Intern",
                           academic_year="2026-2027", semester="1", status=ApplicationStatus.ACCEPTED)
        self.db.add(seat)
        self.db.commit()
        self.assertEqual(self.client.get(self.url).json(), {"status": "ready", "items": []})
        self.db.delete(seat)
        policy.accepting = False
        self.db.commit()
        self.assertEqual(self.client.get(self.url).json()["items"], [])
        policy.accepting = True
        self.other.internship_positions = []
        self.db.commit()
        self.assertEqual(self.client.get(self.url).json()["items"], [])

    def test_matches_are_only_available_to_signed_in_students(self):
        self.fixture.as_user("career", UserRole.CAREER_CENTER)
        self.assertEqual(self.client.get(self.url).status_code, 403)

        def require_login():
            raise HTTPException(401, "Sign in required")

        self.client.app.dependency_overrides[companies.get_current_user] = require_login
        self.assertEqual(self.client.get(self.url).status_code, 401)
