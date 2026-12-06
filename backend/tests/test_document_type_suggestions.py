"""Type preview creates no records, keeps files temporary and requires student access."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_document_versions as fixtures
from app.routers import documents
from app.models.document import Document
from app.models.document_review import DocumentReview
from app.models.notification import Notification
from app.models.user import UserRole
from app.utils.document_keywords import validate_application_letter

class DocumentTypeSuggestionTests(unittest.TestCase):
    def setUp(self):
        self.f=fixtures.DocumentVersionTests();self.f.setUp()
        self.client,self.db=self.f.client,self.f.db
    def tearDown(self): self.f.doCleanups()
    def preview(self,header='CURRICULUM VITAE',name='file.pdf',data=b'preview fixture',body=''):
        with patch.object(documents.OCRService,'extract_header',return_value=header), patch.object(documents.OCRService,'extract_text',return_value=body):
            return self.client.post('/documents/identify',files={'file':(name,data,'application/pdf')})

    def test_suggests_untitled_letter_from_body(self):
        result = self.preview('March 3', body='Dear HR Manager,\nI am writing to apply for an internship at your company.').json()
        self.assertEqual(result['suggested_type'], 'application_letter')
        self.assertNotIn('method', result)

    def test_formal_student_intern_request_outweighs_resume_keywords(self):
        body = (
            'Dear Hiring Manager,\nI am writing to formally apply as a Student Intern in your technical team.\n'
            'My education, experience, technical skills and academic projects prepared me for this internship.\n'
            'I attached my resume for your review.\nSincerely,\nAlex Rivera'
        )
        self.assertEqual(self.preview('March 3', body=body).json()['suggested_type'], 'application_letter')
        self.assertTrue(validate_application_letter(body)['is_valid'])

    def test_apply_for_a_non_internship_job_does_not_suggest_application_letter(self):
        body = (
            'Dear Hiring Manager,\nI am writing to formally apply for a permanent developer position.\n'
            'My internship ended last month.\nSincerely,\nAlex Rivera'
        )
        self.assertIsNone(self.preview('March 3', body=body).json()['suggested_type'])

    def test_clear_titles_suggest_supported_types(self):
        for title,kind in [('CURRICULUM VITAE','resume'),('APPLICATION LETTER','application_letter'),('LETTER OF INTENT','application_letter'),('WAIVER','waiver'),('MEDICAL CERTIFICATE','medical_certificate'),('INTERNSHIP PLAN','internship_plan'),('ENDORSEMENT LETTER','endorsement_letter'),('ACCEPTANCE LETTER','acceptance_letter'),('CERTIFICATE OF COMPLETION','certificate_of_completion')]:
            response=self.preview(title);self.assertEqual(response.status_code,200,response.text)
            self.assertEqual(response.json()['suggested_type'],kind);self.assertEqual(response.json()['status'],'suggested')

    def test_orientation_certificate_is_a_predeployment_upload_type(self):
        response = self.preview('OJT ORIENTATION CERTIFICATE')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()['suggested_type'], 'orientation')
        self.assertEqual(response.json()['status'], 'suggested')

    def test_split_titles_and_combined_endorsement(self):
        for title, kind in (
            ('Medical\nCertificate', 'medical_certificate'),
            ('Internship\nTraining Plan', 'internship_plan'),
            ('Parental Consent and Waiver', 'waiver'),
            ('Letter of Intent & Endorsement', 'endorsement_letter'),
            ('Internship Acceptance Letter', 'acceptance_letter'),
        ):
            with self.subTest(kind=kind):
                self.assertEqual(self.preview(title).json()['suggested_type'], kind)

    def test_certificate_of_completion_title_checks_which_event_was_completed(self):
        case = self.preview(
            'CERTIFICATE OF COMPLETION',
            body='Certificate of Completion\nPresented to Mila Rivera for completing OJT Orientation.',
        ).json()
        self.assertEqual(case['suggested_type'], 'orientation')
        case = self.preview(
            'CERTIFICATE OF COMPLETION',
            body='This is to certify that Mila Rivera successfully completed her internship at the company.',
        ).json()
        self.assertEqual(case['suggested_type'], 'certificate_of_completion')

    def test_untitled_official_documents_use_affirmative_wording(self):
        for body, kind in (
            ('I hereby give my permission for my child to participate in the practicum. I am the parent.', 'waiver'),
            ('This agreement is entered into by and between the school and the company. The parties agree as follows for the internship.', 'internship_contract'),
            ('This is to certify that Mila Rivera completed her internship with our company.', 'certificate_of_completion'),
        ):
            with self.subTest(kind=kind):
                self.assertEqual(self.preview('March 3', body=body).json()['suggested_type'], kind)

    def test_competing_body_evidence_returns_ambiguous(self):
        body = (
            'Dear Hiring Manager,\nI am writing to apply for an internship at your company.\n'
            'This agreement is entered into by and between the school and the company. The parties agree as follows.'
        )
        self.assertEqual(self.preview('March 3', body=body).json()['status'], 'ambiguous')

    def test_uncertain_or_conflicting_headers_do_not_guess(self):
        for header,status in [('Unknown document','uncertain'),('RESUME\nMEDICAL CERTIFICATE','ambiguous')]:
            result=self.preview(header).json();self.assertIsNone(result['suggested_type']);self.assertEqual(result['status'],status)

    def test_registration_certificates_and_retired_types_are_not_suggested_as_internship_types(self):
        for header in ['CERTIFICATE OF REGISTRATION','OFFICIAL RECEIPT','INSURANCE POLICY']:
            result=self.preview(header).json();self.assertIsNone(result['suggested_type']);self.assertEqual(result['status'],'unsupported')

    def test_other_roles_cannot_invoke_student_preview(self):
        for identifier,role in [('admin',UserRole.ADMIN),('dean1',UserRole.DEAN),('c1',UserRole.COORDINATOR),('career',UserRole.CAREER_CENTER),('hte',UserRole.HTE_SUPERVISOR)]:
            self.f.f.as_user(identifier,role);self.assertEqual(self.preview().status_code,403)

    def test_preview_does_not_mutate_documents_reviews_or_notifications(self):
        before=[self.db.query(model).count() for model in [Document,DocumentReview,Notification]]
        result=self.preview().json()
        self.assertNotIn('extracted_text',result);self.assertNotIn('file_path',result)
        self.assertEqual(before,[self.db.query(model).count() for model in [Document,DocumentReview,Notification]])

    def test_temp_files_cleaned_after_success_and_engine_failure(self):
        for failed in [False,True]:
            seen=[]
            def read_header(path,kind):
                path=Path(path);seen.append(path);self.assertTrue(path.exists())
                self.assertEqual(path.read_bytes(),b'preview fixture')
                if failed: raise RuntimeError('OCR unavailable')
                return 'RESUME'
            with patch.object(documents.OCRService,'extract_header',side_effect=read_header),patch.object(documents.OCRService,'extract_text',side_effect=AssertionError('Preview must not read body')):
                response=self.client.post('/documents/identify',files={'file':('file.pdf',b'preview fixture','application/pdf')})
            self.assertEqual(response.status_code,200)
            self.assertEqual(response.json()['status'],'unavailable' if failed else 'suggested')
            self.assertEqual(len(seen),1);self.assertFalse(seen[0].exists());self.assertFalse(seen[0].parent.exists())

    def test_invalid_empty_and_oversize_files(self):
        self.assertEqual(self.preview(name='script.exe').status_code,400)
        self.assertEqual(self.preview(data=b'').status_code,400)
        self.assertEqual(self.preview(data=b'x'*(10*1024*1024+1)).status_code,413)

    def test_no_authentication_is_rejected(self):
        from app.core.security import get_current_user
        override=self.client.app.dependency_overrides.pop(get_current_user)
        try: self.assertEqual(self.preview().status_code,401)
        finally: self.client.app.dependency_overrides[get_current_user]=override

if __name__ == '__main__': unittest.main()
