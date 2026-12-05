"""Official roster format checks using synthetic PDF files."""
import io
import unittest

import pymupdf
from fastapi import HTTPException, UploadFile

from app.api.v1.endpoints.student_roster import StudentRow, preview


def official_pdf(*, code="IT421", title="PRACTICUM", term="AY 2026-2027 1st Semester", program="CITC-BSIT"):
    with pymupdf.open() as document:
        page = document.new_page()
        for y, value in [
            (30, "OFFICIAL LIST OF ENROLLED STUDENTS"),
            (47, term), (64, f"Subject Code    {code}"), (81, f"Subject Title    {title}"),
        ]:
            page.insert_text((25, y), value, fontsize=9)
        columns = [
            (20, "#", "1."), (39, "Student No", "2026000123"),
            (105, "Full Name", "Santos, Alex Example"), (231, "Program", program),
            (285, "Gender", "F"), (322, "Level", "4th Yr."),
            (365, "OR No.", ""), (407, "Validation Date", "06/22/26"),
            (474, "Email", "alex@example."), (548, "Contact", "(+63) 912-"),
        ]
        for x, heading, value in columns:
            page.insert_text((x, 112), heading, fontsize=8)
            if value:
                page.insert_text((x, 127), value, fontsize=8)
        page.insert_text((474, 135), "com", fontsize=8)
        page.insert_text((548, 135), "345-6789", fontsize=8)
        page.insert_text((40, 157), "TOTAL NO. OF STUDENTS: 1", fontsize=8)
        return document.tobytes()


class OfficialStudentRosterTests(unittest.TestCase):
    term = ("2026-2027", "1", "synthetic-coordinator", "BSIT")

    def preview(self, **options):
        file = UploadFile(io.BytesIO(official_pdf(**options)), filename="class-list.pdf")
        return preview(file, self.term)

    def test_practicum_titles_and_variable_hours_import(self):
        for title in ("PRACTICUM", "PRACTICUM(486 hrs.)", "Practicum (520 hours)"):
            with self.subTest(title=title):
                body = self.preview(title=title)
                row, = [StudentRow.model_validate(row) for row in body["rows"]]
                self.assertEqual(
                    (row.student_id, row.full_name, row.program, row.gender, row.semester, row.email, row.phone),
                    ("2026000123", "Santos, Alex Example", "BSIT", "female", "1", "alex@example.com", "(+63)912-345-6789"),
                )

    def test_rejects_other_subject_wrong_term_and_wrong_program(self):
        for options, message in [
            ({"code": "IT411"}, "Choose the IT421 Practicum class list."),
            ({"title": "CAPSTONE Project and Research 2"}, "Use the IT421 class list titled PRACTICUM."),
            ({"term": "AY 2025-2026 1st Semester"}, "AY 2025-2026, Semester 1"),
            ({"term": "AY 2026-2027 2nd Semester"}, "AY 2026-2027, Semester 2"),
            ({"program": "CITC-BSDS"}, "only BSIT students"),
        ]:
            with self.subTest(options=options), self.assertRaises(HTTPException) as raised:
                self.preview(**options)
            self.assertEqual(raised.exception.status_code, 422)
            self.assertIn(message, raised.exception.detail)

    def test_simple_pdf_still_imports(self):
        with pymupdf.open() as document:
            page = document.new_page()
            page.insert_text((25, 35), "Student ID No. | Full Name | Program | Semester | Email", fontsize=10)
            page.insert_text((25, 50), "2026000123 | Alex Example | BSIT | 1 | alex@example.com", fontsize=10)
            data = document.tobytes()
        file = UploadFile(io.BytesIO(data), filename="simple.pdf")
        self.assertEqual(len(preview(file, self.term)["rows"]), 1)
