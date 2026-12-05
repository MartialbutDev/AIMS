"""Coordinator company workbench tests with isolated synthetic records."""
import asyncio
import json
from datetime import datetime, timedelta, timezone
from io import BytesIO
from xml.etree import ElementTree
from zipfile import ZipFile
import unittest
from unittest.mock import patch

from fastapi import HTTPException
import test_direct_placements as fixtures
from app.api.v1.endpoints import auth, coordinator, coordinator_companies, department_overview, faculty_signing, student_roster, users
from app.models.student_onboarding import StudentOnboardingSubmission
from app.models.faculty_signing import FacultyLetter
from tempfile import TemporaryDirectory
import pymupdf
from app.core.config import settings
from app.core.assignment_access import coordinator_student_ids, get_coordinator_student_assignment
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.models.notification import Notification
from app.models.user import User, UserRole
from app.services.faculty_signing import process_signature_reminders


class CoordinatorCompanyTests(unittest.TestCase):
    def setUp(self):
        fixture = fixtures.DirectPlacementTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        self.db = fixture.db
        self.client = fixture.client
        self.client.app.include_router(coordinator_companies.router)
        self.client.app.include_router(faculty_signing.router)
        self.client.app.include_router(department_overview.router)
        self.db.get(User, "c2").is_department_head = True
        self.db.get(User, "c2").department_program = "BSIT"
        for row in self.db.query(fixtures.Assignment):
            row.roster_program = "BSIT"
        self.db.get(User, "dean1").is_signing_dean = True
        self.fixture = fixture
        self.path = "/coordinator/companies"
        term = ("2026-2027", "1")
        for manager in [
            patch.object(coordinator_companies, "get_current_academic_term", return_value=term),
            patch.object(settings, "CURRENT_ACADEMIC_YEAR", term[0]),
            patch.object(settings, "CURRENT_SEMESTER", term[1]),
        ]:
            manager.start()
            self.addCleanup(manager.stop)
        self.db.get(Company, "partner").ustp_coverage = "CITC, BSIT, Computer Science"
        self.db.get(Company, "pending").ustp_coverage = "CITC"
        self.db.get(Company, "other").ustp_coverage = "Engineering"
        self.db.add_all([
            Application(id="mine", student_id="s1", company_id="partner", academic_year=term[0], semester=term[1],
                        position="QA intern", placement_letter={}, status=ApplicationStatus.PENDING),
            Application(id="private", student_id="s2", company_id="partner", academic_year=term[0], semester=term[1],
                        position="Data intern", placement_letter={}, status=ApplicationStatus.PENDING),
            Application(id="history", student_id="s1", company_id="other", academic_year=term[0], semester="2",
                        position="Support intern", placement_letter={}, status=ApplicationStatus.PENDING),
        ])
        self.db.commit()
        self.as_coordinator("c1")

    def as_coordinator(self, identifier):
        self.fixture.actor = self.db.get(User, identifier)

    def removal(self, application):
        return self.client.post(f"{self.path}/partner/applications/{application}/remove", json={"reason": "Student changed placement."})

    def test_directory_only_shows_active_citc_moa_partners(self):
        response = self.client.get(self.path + "/directory")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json(), {"total": 1, "items": [
            {"id": "partner", "name": "Partner Company", "programs": ["BSIT", "BSCS"]},
        ]})
        self.fixture.as_user("s1", UserRole.STUDENT)
        self.assertEqual(self.client.get(self.path + "/directory").status_code, 403)

    def test_active_partner_profile_can_be_viewed_without_applicants(self):
        company = self.db.get(Company, "other")
        company.ustp_coverage = "BSCS"
        company.industry = "Software development"
        company.address = "100 Example Avenue"
        company.contact_email = "partner@example.invalid"
        self.db.commit()
        response = self.client.get(self.path + "/other")
        self.assertEqual(response.status_code, 200, response.text)
        detail = response.json()
        self.assertEqual(detail["items"], [])
        self.assertEqual(detail["total"], 0)
        self.assertEqual(detail["profile"]["moa_status"], "active")
        self.assertEqual(detail["profile"]["industry"], "Software development")
        self.assertEqual(detail["profile"]["address"], "100 Example Avenue")
        self.assertEqual(detail["profile"]["contact_email"], "partner@example.invalid")
        self.assertIsNotNone(detail["profile"]["moa_expires_at"])
        profile = self.client.get(self.path + "/other/profile")
        self.assertEqual(profile.status_code, 200, profile.text)
        self.assertEqual(profile.json()["profile"], detail["profile"])
        self.assertNotIn("items", profile.json())
        self.assertNotIn("total", profile.json())
        self.assertEqual(self.client.get(self.path + "/pending/profile").status_code, 404)

    def test_counts_and_student_lists_are_assignment_scoped(self):
        for coordinator, expected in [("c1", "mine"), ("c2", "private")]:
            self.as_coordinator(coordinator)
            grouped = self.client.get(self.path).json()["items"]
            self.assertEqual([item["id"] for item in grouped], ["partner"])
            self.assertEqual(grouped[0]["total"], 1)
            detail = self.client.get(self.path + "/partner").json()
            self.assertEqual([item["id"] for item in detail["items"]], [expected])
            self.assertEqual(detail["awaiting_review"], 1)
            other_id = "private" if expected == "mine" else "mine"
            focused = self.client.get(self.path + "/partner", params={"focus_application": other_id, "limit": 1})
            self.assertEqual(focused.status_code, 200, focused.text)
            self.assertEqual([item["id"] for item in focused.json()["items"]], [expected])
            self.assertEqual(self.client.get(self.path + "/other").status_code, 404)

    def test_combined_word_letter_includes_only_selected_assigned_students(self):
        assignment = self.db.query(fixtures.Assignment).filter_by(student_id="s2").one()
        assignment.coordinator_id = "c1"
        self.db.get(User, "s2").middle_name = "M."
        self.db.get(User, "s2").gender = "female"
        self.db.get(User, "s2").phone = "09123456789"
        self.db.add(fixtures.Assignment(student_id="s3", coordinator_id="c1",
                    academic_year="2026-2027", semester="1", roster_program="BSIT"))
        self.db.add(Application(id="unselected", student_id="s3", company_id="partner",
                    academic_year="2026-2027", semester="1", position="Other intern",
                    placement_letter={}, status=ApplicationStatus.PENDING))
        self.db.commit()
        url = self.path + "/partner/letters"
        self.assertEqual(self.client.post(url, json={"application_ids": ["mine", "history"]}).status_code, 409)
        self.assertEqual(self.client.post(url, json={"application_ids": ["mine", "mine"]}).status_code, 422)
        response = self.client.post(url, json={"application_ids": ["private", "mine"]})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("private, no-store", response.headers["cache-control"])
        self.assertIn("group-letter-of-intent-and-endorsement.docx", response.headers["content-disposition"])
        with ZipFile(BytesIO(response.content)) as archive:
            document = ElementTree.fromstring(archive.read("word/document.xml"))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        rows = [["".join(node.text or "" for node in cell.findall(".//w:t", ns))
                 for cell in row.findall("./w:tc", ns)] for row in document.findall(".//w:tr", ns)]
        self.assertEqual(rows, [
            ["Student ID No.", "Student name", "Gender", "Email", "Phone number"],
            ["s1", "s1 Fixture", "Not provided", "s1@example.invalid", "Not provided"],
            ["s2", "s2 M. Fixture", "Female", "s2@example.invalid", "09123456789"],
        ])
        eligible = self.client.get(url + "/eligible")
        self.assertEqual(eligible.status_code, 200, eligible.text)
        self.assertEqual({row["id"] for row in eligible.json()}, {"mine", "private", "unselected"})
        self.assertNotIn("email", eligible.json()[0])
        self.assertIn("endorse the students below", "".join(document.itertext()))
        roster = document.findall(".//w:tr", ns)
        self.assertTrue(all(not row.findall(".//w:sdt", ns) for row in roster))
        self.assertIsNotNone(roster[0].find("./w:trPr/w:tblHeader", ns))
        tracked = self.db.get(Application, "mine").placement_letter
        self.assertEqual(tracked["faculty_letter_id"], self.db.get(Application, "private").placement_letter["faculty_letter_id"])
        self.assertEqual(self.db.get(Application, "unselected").placement_letter, {})
        assignment.coordinator_id = "c2"
        self.db.commit()
        self.assertEqual(self.client.post(url, json={"application_ids": ["mine", "private"]}).status_code, 409)
        self.assertEqual({row["id"] for row in self.client.get(url + "/eligible").json()}, {"mine", "unselected"})

    def test_department_overview_counts_students_across_coordinators_and_terms(self):
        self.assertEqual(self.client.get("/department-overview").status_code, 403)
        self.as_coordinator("c2")
        cor = self.db.query(StudentOnboardingSubmission).filter_by(student_id="s3", document_kind="cor").one()
        cor.validation_result = {"details": {"detected_academic_year": "2026-2027", "detected_semester": "1",
                                             "detected_program_code": "BSIT"}}
        self.db.commit()
        response = self.client.get("/department-overview", params={"program": "BSCS"})
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["program"]["code"], "BSIT")
        self.assertEqual(result["overview"]["students_in_oversight"], 3)
        self.assertEqual({row["coordinator_id"] for row in result["coordinators"]}, {"c1", "c2"})
        self.db.query(fixtures.Assignment).filter_by(student_id="s1").one().roster_program = "BSCS"
        self.db.commit()
        scoped = self.client.get("/department-overview").json()
        self.assertEqual(scoped["overview"]["students_in_oversight"], 2)
        self.assertEqual([row["coordinator_id"] for row in scoped["coordinators"]], ["c2"])
        past = self.client.get("/department-overview", params={"academic_year": "2025-2026", "semester": "1"})
        self.assertEqual(past.json()["overview"]["students_in_oversight"], 0)

    def test_department_head_does_not_see_coordinators_from_other_programs(self):
        matching = self.db.get(User, "c2")
        matching.department_program = "BSDS"
        matching.is_department_head = False
        for assignment in self.db.query(fixtures.Assignment):
            assignment.roster_program = "BSDS"
        for app_id in ("mine", "private"):
            self.db.get(Application, app_id).status = ApplicationStatus.ACCEPTED
        self.db.add(User(id="head", first_name="Data", last_name="Science Head",
                         email="head@example.invalid", hashed_password="test", is_active=True,
                         role=UserRole.DEPARTMENT_HEAD, is_department_head=True, department_program="BSDS"))
        self.db.commit()
        self.as_coordinator("head")

        response = self.client.get("/department-overview")
        self.assertEqual(response.status_code, 200, response.text)
        result = response.json()
        self.assertEqual(result["overview"]["students_in_oversight"], 2)
        self.assertEqual([row["coordinator_id"] for row in result["coordinators"]], ["c2"])
        attention = {row["id"]: row["coordinator"] for row in result["attention"]}
        self.assertEqual(attention, {"s1": "Assignment needs review", "s2": "c2 Fixture"})
        self.assertEqual(self.db.query(fixtures.Assignment).filter_by(student_id="s1").one().coordinator_id, "c1")

    def test_group_letter_select_all_excludes_cross_program_assignments(self):
        row = self.db.query(fixtures.Assignment).filter_by(student_id="s2").one()
        row.coordinator_id = "c1"
        row.roster_program = "BSCS"
        self.db.commit()
        company_path = self.path + "/partner"
        detail = self.client.get(company_path).json()
        self.assertEqual(detail["coordinator_program"], "BSIT")
        self.assertEqual([student["id"] for student in detail["items"]], ["mine"])
        url = company_path + "/letters"
        eligible = self.client.get(url + "/eligible?unassigned_only=true")
        self.assertEqual(eligible.status_code, 200, eligible.text)
        self.assertEqual([student["id"] for student in eligible.json()], ["mine"])
        self.assertEqual(self.client.get(url + "/eligible?program=BSCS").json(), [])
        self.assertEqual(self.client.post(url, json={"application_ids": ["mine", "private"]}).status_code, 409)

    def test_each_coordinator_program_requires_a_matching_owned_assignment(self):
        coordinator = self.db.get(User, "c1")
        assignment = self.db.query(fixtures.Assignment).filter_by(student_id="s1").one()
        for program, other in [("BSIT", "BSCS"), ("BSCS", "BSTCM"), ("BSTCM", "BSDS"), ("BSDS", "BSIT")]:
            with self.subTest(program=program):
                coordinator.department_program = program
                assignment.roster_program = program
                self.db.flush()
                self.assertEqual(coordinator_student_ids(self.db, coordinator, "2026-2027", "1"), {"s1"})
                self.assertEqual(get_coordinator_student_assignment(self.db, coordinator, "s1", mode="write").id, assignment.id)
                assignment.roster_program = other
                self.db.flush()
                self.assertEqual(coordinator_student_ids(self.db, coordinator, "2026-2027", "1"), set())
                with self.assertRaises(HTTPException) as denied:
                    get_coordinator_student_assignment(self.db, coordinator, "s1", mode="write")
                self.assertEqual(denied.exception.status_code, 404)

    def test_program_mismatch_can_be_reassigned_without_deleting_legacy_row(self):
        coordinator = self.db.get(User, "c2")
        coordinator.department_program = "BSCS"
        self.db.commit()
        admin = self.db.get(User, "admin")
        term = {"academic_year": "2026-2027", "semester": "1"}
        original = self.db.query(fixtures.Assignment).filter_by(student_id="s1").one()
        original.roster_program = "BSCS"
        original_id = original.id
        self.db.commit()
        with patch.object(users, "get_current_academic_term", return_value=tuple(term.values())):
            review = asyncio.run(users.get_coordinator_assignments(self.db, admin))["program_review"]
            self.assertIn("s1", {student["id"] for student in review})
            with self.assertRaises(HTTPException) as mismatch:
                asyncio.run(users.create_coordinator_assignment(users.CoordinatorAssignmentInput(
                    coordinator_id="c1", student_id="s1", previous_coordinator_id="c1", **term,
                ), self.db, admin))
            self.assertEqual(mismatch.exception.status_code, 409)
            self.db.rollback()
            asyncio.run(users.create_coordinator_assignment(users.CoordinatorAssignmentInput(
                coordinator_id="c2", student_id="s1", previous_coordinator_id="c1", **term,
            ), self.db, admin))
        self.assertEqual(self.db.get(fixtures.Assignment, original_id).coordinator_id, "c2")

    def test_roster_previews_and_saves_profile_details_from_csv_and_pdf(self):
        from io import BytesIO
        from fastapi import UploadFile

        term = ('2026-2027', '1', 'c1', 'BSIT')
        header = 'Student ID No.,Full name,Program,Semester,Email,Gender,Contact Number'
        csv = f'{header}\n9907284321,Test Student,BSIT,1,roster-one@example.com,Female,+1 202-555-0121'
        pdf_text = (header.replace(',', ' ') + '\n'
                    '9907284322 Test Second BSIT 1 roster-two@example.com MALE +1 202-555-0122')
        csv_preview = student_roster.preview(UploadFile(BytesIO(csv.encode()), filename='test.csv'), term)
        with pymupdf.open() as document:
            page = document.new_page()
            page.insert_text((30, 40), pdf_text, fontsize=10)
            pdf_bytes = document.tobytes()
        pdf_preview = student_roster.preview(UploadFile(BytesIO(pdf_bytes), filename='test.pdf'), term)
        payload = student_roster.ImportRequest(
            academic_year=term[0], semester=term[1], rows=csv_preview['rows'] + pdf_preview['rows'],
        )
        self.assertEqual(student_roster.confirm(payload, term, self.db), {'created': 2, 'skipped': 0})
        for number, gender, phone in [('9907284321', 'female', '+1 202-555-0121'),
                                      ('9907284322', 'male', '+1 202-555-0122')]:
            student = self.db.query(User).filter_by(student_id=number).one()
            self.assertEqual((student.gender, student.phone), (gender, phone))
        legacy_csv = header.rsplit(',', 2)[0] + '\n9907284323,Legacy Student,BSIT,1,roster-three@example.com'
        legacy = student_roster.preview(UploadFile(BytesIO(legacy_csv.encode()), filename='test.csv'), term)
        legacy_row = student_roster.StudentRow.model_validate(legacy['rows'][0])
        self.assertIsNone(legacy_row.gender)
        self.assertIsNone(legacy_row.phone)

    def test_roster_confirm_rolls_back_when_second_row_has_other_program(self):
        rows = [
            {"student_id": "2026999901", "full_name": "Synthetic Student", "program": "BSIT",
             "semester": "1", "email": "synthetic.one@example.com"},
            {"student_id": "2026999902", "full_name": "Other Student", "program": "BSCS",
             "semester": "1", "email": "synthetic.two@example.com"},
        ]
        payload = student_roster.ImportRequest(academic_year="2026-2027", semester="1", rows=rows)
        with self.assertRaises(HTTPException) as error:
            student_roster.confirm(payload, ("2026-2027", "1", "c1", "BSIT"), self.db)
        self.assertEqual(error.exception.status_code, 422)
        self.assertIn("Row 2", error.exception.detail)
        self.assertIsNone(self.db.query(User).filter_by(student_id="2026999901").first())
        successful = student_roster.ImportRequest(academic_year="2026-2027", semester="1", rows=rows[:1])
        self.assertEqual(student_roster.confirm(successful, ("2026-2027", "1", "c1", "BSIT"), self.db)["created"], 1)
        student = self.db.query(User).filter_by(student_id="2026999901").one()
        self.assertEqual(self.db.query(fixtures.Assignment).filter_by(student_id=student.id).one().roster_program, "BSIT")

    def test_unsigned_letter_reminds_only_the_current_signer_once_per_turn(self):
        generated = self.client.post(self.path + '/partner/letters', json={'application_ids': ['mine']})
        self.assertEqual(generated.status_code, 200, generated.text)
        identifier = generated.headers['X-AIMS-Letter-Id']
        path = '/faculty-letters/' + identifier + '/sign'
        letter = self.db.get(FacultyLetter, identifier)
        friday = datetime(2026, 11, 27, 2, tzinfo=timezone.utc)
        letter.data = {**letter.data, 'created_at': friday.isoformat()}
        self.db.add_all([
            FacultyLetter(id='voided', coordinator_id='c1', company_name=letter.company_name,
                          academic_year=letter.academic_year, semester=letter.semester,
                          data={**letter.data, 'voided_at': friday.isoformat()}),
            FacultyLetter(id='historical', coordinator_id='c1', company_name=letter.company_name,
                          academic_year='2025-2026', semester=letter.semester, data=letter.data),
        ])
        self.db.commit()
        tuesday = friday + timedelta(days=4)
        self.assertEqual(process_signature_reminders(self.db, tuesday - timedelta(minutes=1)), 0)

        notices = self.db.query(Notification).filter_by(title='Letter of Intent still awaiting your signature')
        for signer, role, due in (
            ('c1', 'coordinator', tuesday),
            ('c2', 'department_head', tuesday + timedelta(days=2)),
            ('dean1', 'dean', tuesday + timedelta(days=6)),
        ):
            self.assertEqual(process_signature_reminders(self.db, due), 1)
            notice = notices.filter_by(user_id=signer).one()
            self.assertEqual(json.loads(notice.data)['letter_id'], identifier)
            self.assertEqual(json.loads(notice.data)['signing_role'], role)
            self.assertEqual(process_signature_reminders(self.db, due), 0)
            self.as_coordinator(signer)
            with patch.object(faculty_signing, 'now', return_value=due.isoformat()):
                signed = self.client.post(path, json={'role': role})
            self.assertEqual(signed.status_code, 200, signed.text)
            self.assertEqual(process_signature_reminders(self.db, due), 0)

        self.assertEqual({notice.user_id for notice in notices}, {'c1', 'c2', 'dean1'})
        self.assertEqual(process_signature_reminders(self.db, tuesday + timedelta(days=30)), 0)

    def test_faculty_timeline_and_handoffs(self):
        self.db.query(fixtures.Assignment).filter_by(student_id="s2").one().coordinator_id = "c1"
        self.db.get(User, "s1").student_id = "9907284101"
        self.db.get(User, "s2").student_id = "9907284102"
        self.db.commit()
        url = self.path + "/partner/letters"
        selection = {"application_ids": ["mine", "private"]}
        response = self.client.post(url, json=selection)
        self.assertEqual(response.status_code, 200, response.text)
        app = self.db.get(Application, "mine")
        identifier = app.placement_letter["faculty_letter_id"]
        path = "/faculty-letters/" + identifier
        self.assertEqual(response.headers["X-AIMS-Letter-Id"], identifier)
        tracked = self.client.get(url + "/tracking")
        self.assertEqual(tracked.status_code, 200, tracked.text)
        self.assertEqual([(row["id"], row["student_count"]) for row in tracked.json()], [(identifier, 2)])
        self.assertNotIn("mine", [item["id"] for item in self.client.get(url + "/eligible?unassigned_only=true").json()])
        self.as_coordinator("c2")
        self.assertEqual(self.client.get(url + "/tracking").json(), [])
        self.as_coordinator("c1")
        self.client.app.include_router(coordinator.router, prefix='/coordinator')
        queue = self.client.get('/coordinator/review-queue?limit=1')
        self.assertEqual(queue.status_code, 200, queue.text)
        applications = queue.json()['applications']
        self.assertEqual({item['id'] for item in applications}, {'mine', 'private'})
        self.assertEqual({item['endorsement']['faculty_letter_id'] for item in applications}, {identifier})
        self.assertEqual(self.client.post(url, json=selection).content, response.content)
        self.assertEqual(self.db.query(FacultyLetter).count(), 1)
        for person in ("c1", "c2", "dean1"):
            notices = self.db.query(Notification).filter_by(user_id=person).all()
            self.assertEqual([json.loads(n.data).get("letter_id") for n in notices], [identifier])
        self.as_coordinator("dean2")
        self.assertEqual(self.client.get(path).status_code, 404)
        self.assertEqual(self.client.get(path + '/preview').status_code, 404)
        self.assertEqual(self.client.get("/faculty-letters/coordinators").json()["items"], [])
        self.as_coordinator("dean1")
        preview = self.client.get(path + '/preview')
        self.assertEqual(preview.status_code, 200, preview.text)
        self.assertIn('9907284101', preview.text)
        self.assertTrue(any('rows' in block for block in preview.json()['blocks']))
        self.assertEqual(self.client.post(path + "/sign", json={"role": "dean"}).status_code, 409)
        for role, user, next_role in (("coordinator", "c1", "department_head"),
                                      ("department_head", "c2", "dean"), ("dean", "dean1", None)):
            self.as_coordinator(user)
            before = self.client.get(path).json()
            self.assertTrue(before["can_sign"])
            self.assertFalse(before["signed_by_viewer"])
            inbox = self.client.get("/faculty-letters/coordinators").json()
            self.assertEqual(inbox["awaiting"], 1)
            self.assertEqual(inbox["signed"], 0)
            self.assertEqual([item["id"] for item in inbox["items"]], ["c1"])
            self.assertEqual([item["id"] for item in self.client.get("/faculty-letters?coordinator_id=c1").json()["items"]], [identifier])
            signed = self.client.post(path + "/sign", json={"role": role})
            self.assertEqual(signed.status_code, 200, signed.text)
            self.assertTrue(signed.json()["signed_by_viewer"])
            self.assertFalse(signed.json()["can_sign"])
            self.assertEqual(signed.json()["next_role"], next_role)
            self.assertTrue(next(step["signed_at"] for step in signed.json()["steps"] if step["role"] == role))
            self.assertEqual(self.client.get("/faculty-letters/coordinators").json()["signed"], 1)
        for user, application_id in (("s1", "mine"), ("s2", "private")):
            self.as_coordinator(user)
            self.assertEqual(self.client.get("/applications/" + application_id).json()["student_letter_status"], "signed")
            notice = self.db.query(Notification).filter_by(user_id=user, title="Letter of Intent signed").one()
            self.assertEqual(json.loads(notice.data)["application_id"], application_id)
        for person in ("c2", "dean1"):
            alerts = self.db.query(Notification).filter_by(user_id=person).all()
            self.assertEqual([notice.title for notice in alerts], ["Letter of Intent in progress",
                              "Letter of Intent ready for your signature"])
        self.as_coordinator("c1")
        complete = self.db.query(Notification).filter_by(user_id="c1", title="Letter of Intent for Partner Company: signatures complete").one()
        self.assertIn("ready for pickup", complete.message)
        self.assertEqual(json.loads(complete.data)["company_id"], app.company_id)
        with TemporaryDirectory() as temp, patch.object(settings, "ASSET_DIR", temp):
            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((50, 50), "Unrelated Company\nThis placement letter lists student 9907284101.")
                data = pdf.tobytes()
            uploaded = self.client.post(path + "/signed", files={"file": ("signed.pdf", data, "application/pdf")})
            self.assertEqual(uploaded.status_code, 200, uploaded.text)
            first = uploaded.json()["signed_pdf_version"]
            self.assertTrue(self.client.get(path).json()["signed_file"])
            blocked = self.client.put("/applications/mine", json={"status": "endorsed"})
            self.assertEqual(blocked.status_code, 409, blocked.text)
            self.assertIn("Preview and confirm", blocked.json()["detail"])
            self.assertEqual(self.client.get(path + "/signed", params={"version": first}).content, data)
            ocr = path + "/signed/ocr"
            warning = self.client.get(ocr, params={"version": first})
            self.assertEqual(warning.status_code, 200, warning.text)
            self.assertEqual(warning.json(), {"status": "possible_mismatch",
                "issues": ["company_not_matched", "student_numbers_not_matched"]})
            self.assertEqual(warning.headers["cache-control"], "private, no-store")
            self.as_coordinator("dean2")
            self.assertEqual(self.client.get(ocr, params={"version": first}).status_code, 404)
            self.as_coordinator("c2")
            self.assertEqual(self.client.post(path + "/signed/confirm", json={"version": first}).status_code, 403)
            self.as_coordinator("c1")
            confirmed = self.client.post(path + "/signed/confirm", json={"version": first})
            self.assertEqual(confirmed.status_code, 200, confirmed.text)
            self.assertTrue(confirmed.json()["signed_pdf_confirmed_at"])

            with pymupdf.open() as pdf:
                pdf.new_page().insert_text((50, 50),
                    "Partner Company\nCorrect signed copy for 9907284101 and 9907284102.")
                replacement = pdf.tobytes()
            files = {"file": ("replacement.pdf", replacement, "application/pdf")}
            rejected = self.client.post(path + "/signed", files={"file": ("bad.pdf", b"bad", "application/pdf")})
            self.assertEqual(rejected.status_code, 422)
            self.assertEqual(self.client.get(path).json()["signed_pdf_confirmed_at"],
                             confirmed.json()["signed_pdf_confirmed_at"])
            replaced = self.client.post(path + "/signed", files=files)
            self.assertEqual(replaced.status_code, 200, replaced.text)
            details = replaced.json()
            second = details["signed_pdf_version"]
            self.assertNotEqual(first, second)
            self.assertIsNone(details["signed_pdf_confirmed_at"])
            self.assertEqual(details["steps"], confirmed.json()["steps"])
            self.assertEqual(details["previous_signed_pdf_count"], 1)
            self.assertEqual(self.db.get(FacultyLetter, identifier).data["signed_pdf_history"][0]["version"], first)
            self.assertEqual(self.client.get(path + "/signed", params={"version": first}).status_code, 409)
            self.assertEqual(self.client.get(ocr, params={"version": first}).status_code, 409)
            self.assertEqual(self.client.get(ocr, params={"version": second}).json(), {"status": "matched"})
            self.assertEqual(self.client.post(path + "/signed/confirm", json={"version": first}).status_code, 409)
            self.assertEqual(self.client.put("/applications/mine", json={"status": "endorsed"}).status_code, 409)

            self.assertEqual(self.client.get(path + "/signed", params={"version": second}).content, replacement)
            send = path + "/signed/confirm-and-forward"
            self.as_coordinator("c2")
            self.assertEqual(self.client.post(send, json={"version": second}).status_code, 403)
            self.as_coordinator("c1")
            self.assertEqual(self.client.post(send, json={"version": first}).status_code, 409)
            prepare = faculty_signing.prepare_coordinator_forwarding

            def fail_second(db, application, actor):
                if application.id == "private":
                    raise HTTPException(409, "Fixture: second applicant cannot be forwarded.")
                prepare(db, application, actor)

            with patch.object(faculty_signing, "prepare_coordinator_forwarding", side_effect=fail_second):
                failed = self.client.post(send, json={"version": second})
            self.assertEqual(failed.status_code, 409, failed.text)
            after_failure = self.client.get(path).json()
            self.assertIsNone(after_failure["signed_pdf_confirmed_at"])
            self.assertEqual(after_failure["forwarded_count"], 0)
            for app_id in ("mine", "private"):
                self.assertEqual(self.db.get(Application, app_id).status, ApplicationStatus.PENDING)
                self.assertFalse(self.db.get(Application, app_id).placement_letter.get("signed_pdf_review"))
            self.assertEqual(self.db.query(Notification).filter_by(title="Letter of Intent has been sent").count(), 0)

            forwarded = self.client.post(send, json={"version": second})
            self.assertEqual(forwarded.status_code, 200, forwarded.text)
            self.assertEqual(forwarded.json(), {"sent": 2})
            self.assertEqual(self.client.post(send, json={"version": second}).json(), {"sent": 0})
            sent = self.client.get(path).json()
            self.assertTrue(sent["signed_pdf_confirmed_at"])
            self.assertEqual(sent["forwarded_count"], 2)
            self.assertEqual(sent["awaiting_company_decision_count"], 2)
            self.assertEqual(self.client.post(path + "/void").status_code, 409)
            self.assertEqual(self.client.post(path + "/signed", files=files).status_code, 409)
            other = self.db.get(Application, "private").placement_letter
            self.assertEqual(other["signed_file"], self.db.get(Application, "mine").placement_letter["signed_file"])
            self.assertEqual(other["signed_pdf_review"]["version"], second)
            self.assertTrue(other.get("sent_at"))
            self.assertEqual(self.db.query(Notification).filter_by(user_id="s1", title="Signed Letter of Intent uploaded").count(), 1)
            self.assertEqual(self.db.query(Notification).filter_by(user_id="hte", title="Letter of Intent received").count(), 1)
            self.as_coordinator("s1")
            self.assertEqual(self.client.get("/applications/mine").json()["student_letter_status"], "sent")
            self.assertEqual(self.db.query(Notification).filter_by(user_id="s1", title="Letter of Intent has been sent").count(), 1)
            self.as_coordinator("s2")
            self.assertEqual(self.client.get("/applications/private").json()["student_letter_status"], "sent")
            self.assertEqual(self.db.query(Notification).filter_by(user_id="s2", title="Letter of Intent has been sent").count(), 1)
            self.as_coordinator("c1")
            self.assertEqual(self.client.post(path + "/forward").json(), {"sent": 0})
            self.as_coordinator("hte")
            inbox = self.client.get("/applications/hte?focus_application=private").json()
            self.assertEqual(inbox["items"][0]["id"], "private")
            self.assertEqual(inbox["items"][0]["coordinator_id"], "c1")
            self.assertEqual(inbox["items"][0]["faculty_letter_id"], identifier)
        self.assertTrue(self.db.get(Application, "mine").placement_letter["signed_file"])

    def test_different_deans_require_a_signing_dean_in_user_management(self):
        self.db.get(User, "dean1").is_signing_dean = False
        self.db.commit()
        response = self.client.post(self.path + "/partner/letters", json={"application_ids": ["mine"]})
        self.assertEqual(response.status_code, 409)
        self.assertIn("signing Dean in User Management", response.json()["detail"])
        self.db.get(User, "dean2").is_active = False
        self.db.commit()
        response = self.client.post(self.path + "/partner/letters", json={"application_ids": ["mine"]})
        self.assertEqual(response.status_code, 200, response.text)

    def test_standalone_department_head_account_scope_and_signing(self):
        self.client.app.include_router(users.router, prefix="/users")
        self.client.app.include_router(auth.router, prefix="/auth")
        self.client.app.include_router(student_roster.router, prefix="/roster")
        self.as_coordinator("admin")
        payload = {"first_name": "Standalone", "last_name": "Head", "email": "qa-head@example.com",
                   "password": "Synthetic-Head-Pass-42", "role": "department_head"}
        missing = self.client.post("/users/managed", json=payload)
        self.assertEqual(missing.status_code, 422, missing.text)
        occupied = self.client.post("/users/managed", json={**payload, "department_program": "BSIT"})
        self.assertEqual(occupied.status_code, 409, occupied.text)
        self.db.get(User, "c2").is_department_head = False
        self.db.query(fixtures.Assignment).filter_by(student_id="s2").one().roster_program = "BSCS"
        self.db.commit()
        created = self.client.post("/users/managed", json={**payload, "department_program": "BSIT"})
        self.assertEqual(created.status_code, 201, created.text)
        head = created.json()["id"]
        self.assertEqual(created.json()["role"], "department_head")
        login = self.client.post("/auth/login/web", headers={"X-AIMS-Web-Role": "department_head"},
                                 json={"email": payload["email"], "password": payload["password"]})
        self.assertEqual(login.status_code, 200, login.text)
        self.assertEqual(login.json()["user"]["role"], "department_head")
        self.as_coordinator(head)
        overview = self.client.get("/department-overview")
        self.assertEqual(overview.status_code, 200, overview.text)
        self.assertEqual(overview.json()["program"]["code"], "BSIT")
        self.assertEqual(overview.json()["overview"]["students_in_oversight"], 1)
        roster = self.client.post("/roster/preview", files={"file": ("students.csv", b"synthetic")})
        self.assertEqual(roster.status_code, 403, roster.text)
        self.assertEqual(self.client.get(self.path + "/directory").status_code, 403)
        self.as_coordinator("c1")
        issued = self.client.post(self.path + "/partner/letters", json={"application_ids": ["mine"]})
        self.assertEqual(issued.status_code, 200, issued.text)
        path = "/faculty-letters/" + self.db.get(Application, "mine").placement_letter["faculty_letter_id"]
        self.as_coordinator(head)
        self.assertEqual(self.client.get("/faculty-letters").json()["total"], 1)
        self.assertEqual(self.client.post(path + "/sign", json={"role": "department_head"}).status_code, 409)
        self.as_coordinator("c1")
        self.assertEqual(self.client.post(path + "/sign", json={"role": "coordinator"}).status_code, 200)
        self.as_coordinator(head)
        self.assertTrue(self.client.get(path).json()["can_sign"])
        signed = self.client.post(path + "/sign", json={"role": "department_head"})
        self.assertEqual(signed.status_code, 200, signed.text)
        self.assertEqual(signed.json()["next_role"], "dean")
        notice = self.db.query(Notification).filter_by(user_id=head, title="Letter of Intent ready for your signature").one()
        self.assertEqual(json.loads(notice.data)["web_path"], "/department-head/documents-to-sign")
        self.as_coordinator("admin")
        self.assertEqual(self.client.delete("/users/" + head).status_code, 409)

    def test_dual_role_has_one_signature_in_document_and_timeline(self):
        self.db.get(User, "c2").is_department_head = False
        self.db.flush()
        self.db.get(User, "c1").is_department_head = True
        self.db.get(User, "c1").department_program = "BSIT"
        self.db.commit()
        self.as_coordinator("c1")
        response = self.client.post(self.path + "/partner/letters", json={"application_ids": ["mine"]})
        self.assertEqual(response.status_code, 200, response.text)
        with ZipFile(BytesIO(response.content)) as archive:
            xml = archive.read("word/document.xml").decode()
        self.assertIn("Department Head / Coordinator", xml)
        self.assertNotIn('w:val="department_head"', xml)
        identifier = self.db.get(Application, "mine").placement_letter["faculty_letter_id"]
        response = self.client.post("/faculty-letters/" + identifier + "/sign", json={"role": "coordinator_department_head"})
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["next_role"], "dean")
        self.assertEqual(len(response.json()["steps"]), 2)

    def deployment(self, stage):
        self.db.get(Application, "mine").status = ApplicationStatus.ACCEPTED
        self.db.add(InternshipDeployment(id="placement", application_id="mine", student_id="s1", company_id="partner",
                    academic_year="2026-2027", semester="1", status=stage))
        self.db.commit()

    def test_removal_cancels_pre_deployment_and_notifies_student_once(self):
        self.deployment(DeploymentStatus.PRE_DEPLOYMENT)
        self.db.info["workflow_notifications"] = True
        self.assertEqual(self.removal("private").status_code, 404)
        response = self.removal("mine")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.removal("mine").status_code, 200)
        row = self.db.get(Application, "mine")
        self.assertEqual(row.status, ApplicationStatus.WITHDRAWN)
        self.assertEqual(row.feedback, "Student changed placement.")
        self.assertEqual(self.db.get(InternshipDeployment, "placement").status, DeploymentStatus.CANCELLED)
        student_notices = [json.loads(notice.data) for notice in self.db.query(Notification).filter_by(user_id="s1")]
        self.assertEqual(len(student_notices), 1)
        self.assertEqual(student_notices[0]["action"], "coordinator_removed")
        self.assertEqual(self.client.get(self.path + "/partner").json()["total"], 0)

    def test_deployed_applications_stay_in_place(self):
        self.deployment(DeploymentStatus.DEPLOYED)
        self.assertEqual(self.removal("mine").status_code, 409)
        self.assertEqual(self.db.get(Application, "mine").status, ApplicationStatus.ACCEPTED)
        self.assertFalse(self.client.get(self.path + "/partner").json()["items"][0]["can_remove"])
