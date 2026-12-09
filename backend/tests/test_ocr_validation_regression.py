
"""Isolated regression checks; avoids importing the database engine."""
import ast
import unittest
from pathlib import Path
import re
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
source = (ROOT / 'app/services/document_service.py').read_text(encoding='utf-8')
tree = ast.parse(source)
functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in {'_name_tokens','_name_in_context','_edit_distance_one','_fuzzy_contains'}]
klass = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == 'DocumentService')
methods = [n for n in klass.body if isinstance(n, ast.FunctionDef) and n.name in {'_name_match_bonus','_can_auto_verify','_determine_status','_identity_decision','_owner_candidate_decision'}]
service_class = ast.ClassDef(name='DocumentService', bases=[], keywords=[], body=[ast.Assign(targets=[ast.Name(id='AUTO_VERIFY_TYPES',ctx=ast.Store())],value=ast.Set(elts=[ast.Constant(value=v) for v in ['resume','application_letter','internship_plan']]))]+methods, decorator_list=[])
module = ast.fix_missing_locations(ast.Module(body=functions+[service_class],type_ignores=[]))
namespace = {'re':re,'VERIFY_THRESHOLD':80,'REJECT_THRESHOLD':55,
             'WRONG_OWNER_DECISION':'wrong owner','WRONG_TYPE_DECISION':'wrong type'}
exec(compile(module, '<isolated_document_service>', 'exec'),namespace)
Service=namespace['DocumentService']

class OCRValidationTests(unittest.TestCase):
    def match(self, text, first='Juan Miguel', last='Dela Cruz', middle='Santos'):
        return Service._name_match_bonus(text, first, last, middle)[1]

    def test_full_name(self):
        info=self.match('JUAN MIGUEL SANTOS DELA CRUZ')
        self.assertTrue(info['name_in_context'])
        self.assertTrue(info['middle_present'])

    def test_optional_middle_name(self):
        self.assertTrue(self.match('JUAN MIGUEL DELA CRUZ')['name_in_context'])

    def test_short_surname(self):
        self.assertTrue(self.match('ANA LI', 'Ana','Li',None)['name_in_context'])

    def test_separated_names_do_not_auto_verify(self):
        info=self.match('JUAN MIGUEL '+('OTHER WORDS '*20)+'DELA CRUZ')
        self.assertTrue(info['first_exact'])
        self.assertFalse(info['name_in_context'])
        self.assertFalse(Service._can_auto_verify('resume',{'is_valid':True,'confidence':100},'X'*150,info))

    def test_fuzzy_is_not_auto_verified(self):
        info=self.match('JUAN MIGUEL DELA CRVZ')
        self.assertFalse(info['last_exact'])
        self.assertFalse(Service._can_auto_verify('resume',{'is_valid':True,'confidence':100},'X'*150,info))

    def test_official_document_requires_review(self):
        info=self.match('JUAN MIGUEL DELA CRUZ')
        self.assertFalse(Service._can_auto_verify('endorsement_letter',{'is_valid':True,'confidence':100},'X'*150,info))

    def test_insufficient_text_requires_review(self):
        info=self.match('JUAN MIGUEL DELA CRUZ')
        self.assertFalse(Service._can_auto_verify('resume',{'is_valid':True,'confidence':100},'X'*50,info))

    def identity(self, text, **options):
        info = self.match(text)
        info.update(Service._identity_decision(text, info, **options))
        return info

    def test_explicit_different_owner_rejected(self):
        text = 'FULL NAME: Kenneth Ampolitod\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text)
        self.assertEqual(info['identity_status'], 'mismatched')
        self.assertEqual(Service._determine_status('resume', {'is_valid':True,'confidence':85}, text, info)[0], 'rejected')

    def test_unlabeled_name_stays_uncertain(self):
        text = 'Kenneth Ampolitod\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text)
        self.assertEqual(info['identity_status'], 'uncertain')
        self.assertEqual(Service._determine_status('resume', {'is_valid':True,'confidence':85}, text, info)[0], 'pending')

    def test_corroborated_resume_heading_with_different_owner_is_rejected(self):
        text = 'Elena Mae C. Reyes\nSOFTWARE DEVELOPER\nelena.reyes@example.com\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text, check_resume_heading=True)
        self.assertEqual(info['identity_status'], 'mismatched')
        self.assertEqual(Service._determine_status('resume', {'is_valid':True,'confidence':85}, text, info)[0], 'rejected')

    def test_resume_contact_after_wrapped_summary_corroborates_the_heading(self):
        text = (
            "Elena Mae C. Reyes\n"
            "SOFTWARE DEVELOPER\nPROFESSIONAL SUMMARY\n"
            + "Experience developing reliable software for clients.\n" * 8
            + "elena.reyes@example.com\n"
        )
        self.assertEqual(self.identity(text, check_resume_heading=True)["identity_status"], "mismatched")

    def test_prominent_resume_heading_can_use_an_unrelated_email_or_phone(self):
        from tempfile import TemporaryDirectory
        import pymupdf
        from app.services.ocr_service import OCRService

        for contact in ("contact@example.com", "+63 912 345 6789"):
            with self.subTest(contact=contact), TemporaryDirectory() as directory:
                path = Path(directory) / "resume.pdf"
                with pymupdf.open() as pdf:
                    page = pdf.new_page()
                    page.insert_text((54, 58), "Elena Mae Reyes", fontsize=22)
                    page.insert_text((54, 85), contact, fontsize=10)
                    page.insert_text((54, 345), "EDUCATION AND SKILLS", fontsize=10)
                    pdf.save(path)
                heading = OCRService.resume_contact_heading(str(path))
                self.assertEqual(heading, "Elena Mae Reyes")
                info = self.identity(f"{heading}\n{contact}", check_resume_heading=True,
                                     resume_layout_heading=heading, require_owner_context=True)
                self.assertEqual((info["identity_status"], info["identity_source"]), ("mismatched", "résumé heading"))

    def test_resume_name_in_upper_third_uses_contact_in_other_column(self):
        from tempfile import TemporaryDirectory
        import pymupdf
        from app.services.ocr_service import OCRService

        with TemporaryDirectory() as directory:
            path = Path(directory) / "resume.pdf"
            with pymupdf.open() as pdf:
                page = pdf.new_page(width=600, height=840)
                page.insert_text((260, 270), "Elena Mae Reyes", fontsize=23)
                page.insert_text((54, 400), "contact@example.com", fontsize=10)
                page.insert_text((260, 435), "Education and experience", fontsize=10)
                pdf.save(path)
            self.assertEqual(OCRService.resume_contact_heading(str(path)), "Elena Mae Reyes")

    def test_wrapped_surname_first_resume_heading_matches_full_name(self):
        from tempfile import TemporaryDirectory
        import pymupdf
        from app.services.ocr_service import OCRService

        with TemporaryDirectory() as directory:
            path = Path(directory) / "wrapped.pdf"
            with pymupdf.open() as pdf:
                page = pdf.new_page()
                for y, text, size in ((60, "RIVERA, ALEX", 24), (83, "MIGUEL C.", 24),
                                      (117, "TECHNICAL SUPPORT ENGINEER", 14)):
                    page.insert_text((220, y), text, fontsize=size)
                page.insert_text((50, 240), "+63 912 345 6789", fontsize=10)
                page.insert_text((220, 350), "EDUCATION AND SKILLS", fontsize=10)
                pdf.save(path)
            heading = OCRService.resume_contact_heading(str(path))
        self.assertEqual(heading, "RIVERA, ALEX MIGUEL C.")
        info = self.match(heading, first="Alex Miguel", last="Rivera", middle="C.")
        identity = Service._identity_decision(heading, info, check_resume_heading=True,
                                             resume_layout_heading=heading, require_owner_context=True)
        self.assertEqual(identity["identity_status"], "matched")

    def test_expertise_with_skill_entries_is_a_resume_skills_section(self):
        from app.utils.document_keywords import validate_resume
        text = (
            "Sample Student\ncontact@example.com\n"
            "Education: Bachelor of Science in Information Technology.\n"
            "Work Experience: Built web applications and documented project requirements.\n"
            "Expertise          Professional Experience\n"
            "Coding             Worked on a university project.\n"
            "UI / UX\n"
        )
        result = validate_resume(text)
        self.assertTrue(result["is_valid"], result)
        self.assertIn("skills", result["found_sections"])
        heading_only = validate_resume(text.replace("Coding", "General").replace("UI / UX", ""))
        self.assertNotIn("skills", heading_only["found_sections"])

    def test_resume_reference_name_does_not_identify_the_owner(self):
        text = "Software Developer\nReferences\nStudent Name: Elena Mae Reyes\nelena.reyes@example.com"
        self.assertEqual(self.identity(text, check_resume_heading=True,
                                       require_owner_context=True)["identity_status"], "uncertain")

    def test_application_recipient_name_alone_cannot_pass_identity(self):
        text = "Dear Juan Miguel Dela Cruz,\nI am applying for an internship."
        info = self.identity(text, check_application_signer=True, require_owner_context=True)
        self.assertEqual(info["identity_status"], "uncertain")
        info["owner_context_required"] = True
        self.assertFalse(Service._can_auto_verify("application_letter", {"is_valid": True, "confidence": 100},
                                                  text * 4, info))

    def test_resume_heading_without_corroboration_stays_uncertain(self):
        text = 'SOFTWARE ENGINEER\njdoe@example.com\n' + 'EDUCATION SKILLS CONTACT ' * 12
        self.assertEqual(self.identity(text, check_resume_heading=True)['identity_status'], 'uncertain')

    def test_resume_heading_with_similar_name_is_not_rejected(self):
        text = 'Juan Miguel Dela Crvz\njuan.miguel@example.com\n' + 'EDUCATION SKILLS CONTACT ' * 12
        self.assertEqual(self.identity(text, check_resume_heading=True)['identity_status'], 'uncertain')

    def test_different_application_letter_signer_is_rejected(self):
        text = ("Dear Juan Miguel Dela Cruz,\n"
                "I am writing to apply for an internship with your software development team. "
                "My coursework and projects have prepared me to contribute during my placement.\n"
                "Respectfully yours,\n\nElena Mae C. Reyes\nStudent Applicant")
        info = self.identity(text, check_application_signer=True)
        status, reason = Service._determine_status(
            "application_letter", {"is_valid": True, "confidence": 100}, text, info,
        )
        self.assertEqual((status, reason), ("rejected", "wrong owner"))

    def test_similar_application_letter_signer_stays_uncertain(self):
        text = "Dear Hiring Manager,\nSincerely,\nJuan Miguel Dela Crvz"
        self.assertEqual(self.identity(text, check_application_signer=True)["identity_status"], "uncertain")

    def test_office_line_is_not_an_application_letter_signer(self):
        text = "Dear Hiring Manager,\nBest regards,\nRecruitment Office"
        self.assertEqual(self.identity(text, check_application_signer=True)["identity_status"], "uncertain")

    def test_exact_name_verified(self):
        text = 'Juan Miguel Santos Dela Cruz\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text)
        self.assertEqual(info['identity_status'], 'matched')
        self.assertEqual(Service._determine_status('resume', {'is_valid':True,'confidence':85}, text, info)[0], 'verified')

    def test_internship_plan_name_mismatch_requires_coordinator_review(self):
        text = 'Student Name: Kenneth Ampolitod\n' + 'INTERNSHIP PLAN OBJECTIVES ACTIVITIES ' * 8
        info = self.identity(text)
        self.assertEqual(info['identity_status'], 'mismatched')
        result = {'is_valid': True, 'confidence': 100, 'found_sections': ['objectives', 'activities']}
        status, reason = Service._determine_status('internship_plan', result, text, info)
        self.assertEqual(status, 'pending')
        self.assertIn('coordinator review', reason)

    def test_wrong_document_type_is_still_rejected_for_internship_plan(self):
        text = 'Student Name: Kenneth Ampolitod\n' + 'SHOPPING RECEIPT CASH TOTAL ' * 8
        result = {'is_valid': False, 'confidence': 10, 'found_sections': []}
        self.assertEqual(
            Service._determine_status('internship_plan', result, text, self.identity(text)),
            ('rejected', 'wrong type'),
        )

    def test_official_mismatch_remains_pending(self):
        text = 'NAME: Kenneth Ampolitod\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text)
        self.assertEqual(Service._determine_status('endorsement_letter', {'is_valid':True,'confidence':85}, text, info)[0], 'pending')

    def test_partial_name_does_not_reject(self):
        text = 'NAME: Juan Ampolitod\n' + 'EDUCATION SKILLS CONTACT ' * 12
        info = self.identity(text)
        self.assertEqual(info['identity_status'], 'uncertain')

    def test_phrase_punctuation(self):
        import importlib.util
        path=ROOT/'app/utils/document_keywords.py'
        spec=importlib.util.spec_from_file_location('aims_document_keywords_test',path)
        mod=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        self.assertTrue(mod._matches('TECHNICAL-SKILLS', 'TECHNICAL SKILLS'))
        self.assertFalse(mod._matches('NETWORK', 'WORK'))
        self.assertFalse(mod.validate_resume('EDUCATION SKILLS CONTACT ' * 12)['is_valid'])

if __name__=='__main__':
    unittest.main()
