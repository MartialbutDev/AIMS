import unittest

from app.utils.untitled_documents import body_candidates


class ApplicationLetterOCRIntentTests(unittest.TestCase):
    def test_recognizes_line_opening_ocr_misread(self):
        for pronoun in ("I", "|"):
            with self.subTest(pronoun=pronoun):
                letter = (
                    "Dear Internship Coordinator\n"
                    f"{pronoun} am applying for a software internship at Cedar Training Services.\n"
                    "Sincerely\nAlex Morgan Rivera"
                )
                self.assertIn("application_letter", body_candidates(letter))

    def test_still_requires_an_internship_application_statement(self):
        for statement in (
            "| am applying for a bank loan.",
            "| am writing about the internship schedule.",
            "Cedar Training Services | am applying for a software internship.",
        ):
            with self.subTest(statement=statement):
                letter = f"Dear Coordinator\n{statement}\nSincerely\nAlex Morgan Rivera"
                self.assertNotIn("application_letter", body_candidates(letter))

    def test_still_requires_a_letter_structure(self):
        text = "| am applying for a software internship at Cedar Training Services."
        self.assertNotIn("application_letter", body_candidates(text))
