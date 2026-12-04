"""Validate recognized wording without requiring an OCR installation."""
import unittest

from app.services.document_identification import confirm_orientation_context, identify_header
from app.utils.document_keywords import validate_application_letter
from app.utils.untitled_documents import body_candidates


class DocumentWordingTests(unittest.TestCase):
    def test_headerless_application_variants_share_the_purpose_check(self):
        for request in (
            "I am writing to express my interest in an OJT placement.",
            "I would like to express my intention to join your practicum.",
            "I hereby submit my application for an internship.",
            "| intend to apply for your student intern role.",
            "I am submitting my application for the O.J.T. placement.",
        ):
            with self.subTest(request=request):
                text = f"Dear Hiring Manager,\n{request} My education and project experience fit the responsibilities advertised by your team.\nSincerely,\nAlex Rivera"
                self.assertIn("application_letter", body_candidates(text))
                result = validate_application_letter(text)
                self.assertIn("purpose", result["found_sections"])
                self.assertTrue(result["is_valid"])

    def test_unrelated_letters_do_not_pass_the_purpose_check(self):
        for body in (
            "I am writing to apply for a scholarship. My internship ended last year.",
            "Dear students, apply for an internship. Submit your application before the advertised deadline.",
            "I am writing to express my appreciation for the internship completed last year.",
        ):
            with self.subTest(body=body):
                text = f"Dear Office Staff,\n{body} My prior education and skills are described in the attached letter.\nSincerely,\nAlex Rivera"
                self.assertNotIn("application_letter", body_candidates(text))
                result = validate_application_letter(text)
                self.assertNotIn("purpose", result["found_sections"])
                self.assertFalse(result["is_valid"])

    def test_orientation_variants_keep_the_event_requirement(self):
        header = "CERTIFICATE OF PARTICIPATION"
        identification = identify_header(header, "orientation")
        for body in (
            "Alex Rivera attended the Orientation Session for O.J.T.",
            "Alex Rivera took part in the Practicum Orientation.",
        ):
            with self.subTest(body=body):
                self.assertEqual(confirm_orientation_context(identification, header, body)["status"], "matched")
        self.assertEqual(confirm_orientation_context(identification, header, "Alex Rivera attended a leadership seminar.")["status"], "uncertain")
        bare = identify_header("CERTIFICATE", "orientation")
        self.assertEqual(confirm_orientation_context(bare, "CERTIFICATE", "")["status"], "uncertain")

    def test_orientation_recovers_qualified_title_from_full_page_ocr(self):
        header = "UNIVERSITY DOCUMENT"
        identification = identify_header(header, "orientation")
        full_text = "CERTIFICATE OF PARTICIPATION\nAlex Rivera attended the Internship Orientation."
        result = confirm_orientation_context(identification, header, full_text)
        self.assertEqual(result["status"], "matched")
        self.assertEqual(result["method"], "full_text_certificate_with_content_confirmation")

        for text in (
            "CERTIFICATE\nAlex Rivera attended the Internship Orientation.",
            "CERTIFICATE OF PARTICIPATION\nAlex Rivera attended a leadership seminar.",
            "MEDICAL CERTIFICATE\n" + full_text,
        ):
            with self.subTest(text=text):
                self.assertEqual(confirm_orientation_context(identification, header, text)["status"], "uncertain")

    def test_contract_title_matching_is_limited_to_titles(self):
        for title in ("INTERNSHIP CONTRACT", "GROUP INTERNSHIP CONTRACT", "INTERNSHIP TRAINING CONTRACT"):
            with self.subTest(title=title):
                self.assertEqual(identify_header(title, "internship_contract")["status"], "matched")
        for text in ("EMPLOYMENT CONTRACT", "Please return the group internship contract tomorrow."):
            with self.subTest(text=text):
                self.assertNotEqual(identify_header(text, "internship_contract")["status"], "matched")
