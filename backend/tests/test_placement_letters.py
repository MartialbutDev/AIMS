"""Exercise both placement entry points and paper-letter controls in isolation."""
import json
from io import BytesIO
from datetime import date, timedelta
from pathlib import Path
from runpy import run_path
from zipfile import ZipFile
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi import HTTPException
import pymupdf
from PIL import Image

from app.api.v1.endpoints import acceptance_letters, deployments, dtr, placement_letters
from app.core.config import settings
from app.models.application import Application, ApplicationStatus
from app.models.company_intake import CompanyIntake
from app.models.document import Document, DocumentType
from app.models.notification import Notification
from app.models.user import UserRole
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.routers import documents
from app.services import completion_service, deployment_service, internship_reminders, placement_ocr
import test_direct_placements as fixtures


class PlacementLetterTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.DirectPlacementTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.tearDown)
        self.db, self.client = self.fixture.db, self.fixture.client
        self.client.app.include_router(placement_letters.router, prefix='/applications')
        from app.core.security import get_current_user
        from app.models.user import User
        self.client.app.dependency_overrides[get_current_user] = lambda: self.db.get(User, self.fixture.actor.id)
        self.client.app.include_router(acceptance_letters.router, prefix='/applications')
        self.client.app.include_router(dtr.router, prefix='/dtr')
        self.assets = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(settings, 'ASSET_DIR', str(self.assets)))
        self.enterContext(patch.object(deployments, 'get_current_academic_term', return_value=('2026-2027', '1')))

    def student_application(self):
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.db.add(Document(id='resume', type=DocumentType.RESUME, uploaded_by='s1',
            file_path='synthetic.pdf', verification_status='verified', academic_year='2026-2027', semester='1'))
        self.db.commit()
        data = {'company_id': 'partner', 'position': 'IT intern'}
        self.assertEqual(self.client.post('/applications/', json=data).status_code, 422)
        result = self.client.post('/applications/', json={**data, 'resume_id': 'resume'})
        self.assertEqual(result.status_code, 201, result.text)
        app = result.json()
        self.assertIsNone(app['application_letter_id'])
        self.assertEqual(self.client.get(f"/applications/{app['id']}/journey").json()['stage'], 'coordinator_letter')
        return app['id']

    def test_student_can_attach_and_open_their_approved_application_letter(self):
        self.fixture.as_user('s1', UserRole.STUDENT)
        term = {'uploaded_by': 's1', 'academic_year': '2026-2027', 'semester': '1'}
        self.db.add_all([
            Document(id='resume', type=DocumentType.RESUME, file_path='resume.pdf',
                     verification_status='verified', **term),
            Document(id='letter', type=DocumentType.APPLICATION_LETTER, file_path='letter.pdf',
                     verification_status='pending', **term),
        ])
        self.db.commit()
        letter_file = b'%PDF-1.4 synthetic application letter'
        (self.assets / 'letter.pdf').write_bytes(letter_file)
        payload = {'company_id': 'partner', 'position': 'IT intern',
                   'resume_id': 'resume', 'application_letter_id': 'letter'}

        response = self.client.post('/applications/', json=payload)
        self.assertEqual(response.status_code, 400)
        self.assertEqual(self.db.query(Application).count(), 0)

        self.db.get(Document, 'letter').verification_status = 'verified'
        self.db.commit()
        response = self.client.post('/applications/', json=payload)
        self.assertEqual(response.status_code, 201, response.text)
        application = response.json()
        self.assertEqual(application['application_letter_id'], 'letter')
        path = f"/applications/{application['id']}/attachments/application_letter"
        download = self.client.get(path)
        self.assertEqual(download.status_code, 200, download.text)
        self.assertEqual(download.content, letter_file)

        self.fixture.as_user('s2', UserRole.STUDENT)
        self.assertEqual(self.client.get(path).status_code, 404)

    def test_company_progress_shares_only_approved_files_and_notifies_once(self):
        term = ('2026-2027', '1')
        self.enterContext(patch.object(documents, 'get_current_academic_term', return_value=term))
        self.client.app.include_router(documents.documents_router)
        identifier = self.student_application()
        self.finish_letter(identifier)
        app_url = f'/applications/{identifier}'
        path = app_url + '/company-pre-deployment'
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put(app_url, json={'status': 'accepted'}).status_code, 200)
        self.assertEqual(self.client.get('/applications/hte?view=applicants').json()['items'], [])
        progress = self.client.get('/applications/hte?view=progress').json()['items']
        self.assertEqual([item['id'] for item in progress], [identifier])
        self.assertEqual(progress[0]['deployment_status'], 'pre_deployment')
        self.assertFalse(self.client.get(path).json()['ready'])

        self.fixture.documents()
        waiver = self.db.get(Document, DocumentType.WAIVER.value)
        waiver.verification_status = 'pending'
        self.db.commit()
        sample = b'%PDF-1.4 synthetic approved document'
        (self.assets / 'fixture.pdf').write_bytes(sample)
        self.assertEqual(self.client.get(path + '/files/' + waiver.id).status_code, 404)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        reviewed = self.client.put(f'/documents/{waiver.id}/review', json={'decision': 'verified'})
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        from app.services.company_predeployment import notify_company_if_ready
        notify_company_if_ready(self.db, 's1', *term)
        self.db.commit()
        notices = self.db.query(Notification).filter_by(title='Pre-deployment requirements complete').all()
        self.assertEqual([notice.user_id for notice in notices], ['hte'])
        self.assertEqual(json.loads(notices[0].data)['application_id'], identifier)

        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        details = self.client.get(path).json()
        self.assertTrue(details['ready'])
        self.assertEqual([file['id'] for file in details['documents']], [waiver.id])
        approved = self.client.get(path + '/files/' + waiver.id)
        self.assertEqual(approved.content, sample)
        self.assertEqual(approved.headers['cache-control'], 'private, no-store')
        self.assertEqual(self.client.get(path + '/files/resume').status_code, 404)
        self.fixture.as_user('hte2', UserRole.HTE_SUPERVISOR)
        self.assertIn(self.client.get(path).status_code, (403, 404))
        self.assertIn(self.client.get(path + '/files/' + waiver.id).status_code, (403, 404))
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.get(path).status_code, 403)

    def test_company_proposes_coordinator_returns_and_confirms_start_date(self):
        self.enterContext(patch.object(settings, 'CURRENT_ACADEMIC_YEAR', '2026-2027'))
        self.enterContext(patch.object(settings, 'CURRENT_SEMESTER', '1'))
        identifier = self.student_application()
        self.finish_letter(identifier)
        app = f'/applications/{identifier}'
        path = app + '/start-schedule'
        schedule = {'start_date': (self.fixture.today + timedelta(days=2)).isoformat(),
                    'reporting_instructions': 'Report to reception at 8:00 AM.'}
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put(path, json=schedule).status_code, 409)
        self.assertEqual(self.client.put(app, json={'status': 'accepted'}).status_code, 200)
        self.fixture.as_user('hte2', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put(path, json=schedule).status_code, 403)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put(path, json={**schedule, 'start_date': '2000-01-01'}).status_code, 422)
        first = self.client.put(path, json=schedule)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(self.client.put(path, json=schedule).json(), first.json())
        notifications = self.db.query(Notification).filter_by(title='Internship start date proposed').all()
        self.assertEqual([note.user_id for note in notifications], ['c1'])
        deployment = self.db.query(InternshipDeployment).one()
        deployment_url = f'/deployments/{deployment.id}'
        request = {'expected_start_date': schedule['start_date'], 'reason': 'Please choose a later reporting date.'}
        self.assertEqual(self.client.post(deployment_url + '/return-start-date', json=request).status_code, 403)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        returned = self.client.post(deployment_url + '/return-start-date', json=request)
        self.assertEqual(returned.status_code, 200, returned.text)
        self.assertEqual(self.client.post(deployment_url + '/return-start-date', json=request).status_code, 409)
        notifications = self.db.query(Notification).filter_by(title='Internship start date needs correction').all()
        self.assertEqual([note.user_id for note in notifications], ['hte'])
        self.fixture.documents()
        self.assertEqual(self.client.post(deployment_url + '/confirm', json={
            'deployment_date': schedule['start_date'],
        }).status_code, 409)
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertIsNone(self.client.get(app + '/journey').json()['start_schedule']['return_reason'])
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.get(app).json()['start_schedule']['return_reason'], request['reason'])
        self.assertEqual(self.client.get('/applications/hte').json()['items'][0]['start_schedule']['return_reason'], request['reason'])
        start = self.fixture.today + timedelta(days=4)
        schedule['start_date'] = start.isoformat()
        self.assertEqual(self.client.put(path, json=schedule).status_code, 200)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.client.post(deployment_url + '/confirm', json={
            'deployment_date': request['expected_start_date'],
        }).status_code, 409)
        self.db.info['workflow_notifications'] = True
        approved = self.client.post(deployment_url + '/confirm', json={'deployment_date': schedule['start_date']})
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertFalse(approved.json()['deployment']['attendance_available'])
        self.assertEqual(approved.json()['deployment']['reporting_instructions'], schedule['reporting_instructions'])
        student_notices = self.db.query(Notification).filter_by(user_id='s1', title='Internship start confirmed').all()
        self.assertEqual(len(student_notices), 1)
        supervisor_notice = self.db.query(Notification).filter_by(user_id='hte', title='Internship start confirmed').one()
        self.assertEqual(json.loads(supervisor_notice.data)['application_id'], identifier)
        self.assertEqual(self.client.post(deployment_url + '/confirm', json={'deployment_date': schedule['start_date']}).status_code, 409)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        company_progress = self.client.get(app + '/company-pre-deployment').json()
        self.assertEqual(company_progress['deployment_date'], schedule['start_date'])
        self.assertEqual(company_progress['status'], 'deployed')
        self.assertEqual(self.client.put(path, json={**schedule, 'start_date': (start + timedelta(days=1)).isoformat()}).status_code, 409)
        self.fixture.as_user('s1', UserRole.STUDENT)
        current = self.client.get(app + '/journey').json()
        self.assertEqual(current['start_schedule']['status'], 'confirmed')
        self.assertEqual(current['start_schedule']['start_date'], schedule['start_date'])
        self.assertEqual(current['start_schedule']['reporting_instructions'], schedule['reporting_instructions'])
        self.assertEqual(current['stage'], 'start_scheduled')
        self.assertEqual(current['checklist']['acceptance_letter_status'], 'verified')
        _, schedule_today = internship_reminders.student_attendance_today(self.db, 's1')
        self.assertEqual(schedule_today.status, 'not_started')
        locked = self.client.post('/dtr/capture', json={'phase': 'in'})
        self.assertEqual(locked.status_code, 403, locked.text)
        self.assertIn('Attendance and journals open on', locked.json()['detail'])
        with patch.object(deployment_service, 'manila_today', return_value=date.fromisoformat(schedule['start_date'])):
            self.assertTrue(self.client.get('/deployments/my').json()['deployment']['attendance_available'])
            self.assertEqual(self.client.get(app + '/journey').json()['stage'], 'deployed')
            self.assertEqual(deployment_service.DeploymentService.require_active_deployment(self.db, 's1').id, deployment.id)

    def finish_letter(self, identifier):
        app = f'/applications/{identifier}'
        base = app + '/placement-letter'
        self.fixture.as_user('c2', UserRole.COORDINATOR)
        self.assertIn(self.client.post(base + '/generate').status_code, (403, 404))
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.client.put(app, json={'status': 'endorsed'}).status_code, 409)
        self.assertEqual(self.client.post(base + '/generate').status_code, 200)
        word = self.client.get(base + '/word-template')
        self.assertEqual(word.status_code, 200)
        with ZipFile(BytesIO(word.content)) as archive:
            document = archive.read('word/document.xml')
        for expected in (b'<w:sdt>', b'student_name', b's1 Fixture', b'Partner Company', b'Department Head name'):
            self.assertIn(expected, document)
        self.assertNotIn(b'Example Technology Solutions', document)
        self.assertNotIn(b'Letter of Intent &amp; Endorsement', document)
        result = self.client.get(base + '/draft')
        self.assertEqual(result.status_code, 200, result.text)
        with pymupdf.open(stream=result.content, filetype='pdf') as pdf:
            rendered = ''.join(page.get_text() for page in pdf)
        self.assertNotIn('Letter of Intent & Endorsement', rendered)
        for value in ('Partner Company', 's1 Fixture', 'Internship Coordinator', 'Department Head', 'Dean',
                      'Student ID No.', 'Acceptance Letter', 'c1@example.invalid'):
            self.assertIn(value, rendered)
        self.assertEqual(self.client.post(base + '/signatures', json={'signer': 'dean'}).status_code, 409)
        for signer in ('coordinator', 'department_head', 'dean'):
            self.assertEqual(self.client.post(base + '/signatures', json={'signer': signer}).status_code, 200)
        self.assertEqual(self.client.put(app, json={'status': 'endorsed'}).status_code, 409)
        files = {'file': ('signed.pdf', result.content, 'application/pdf')}
        uploaded = self.client.post(base + '/signed', files=files)
        self.assertEqual(uploaded.status_code, 200, uploaded.text)
        version = uploaded.json()['signed_pdf_version']
        self.assertFalse(uploaded.json()['ready'])
        blocked = self.client.put(app, json={'status': 'endorsed'})
        self.assertEqual(blocked.status_code, 409, blocked.text)
        self.assertIn('Preview and confirm', blocked.json()['detail'])
        preview = self.client.get(base + '/signed', params={'version': version})
        self.assertEqual(preview.content, result.content)
        with patch.object(placement_ocr.OCRService, 'extract_text_from_pdf', side_effect=HTTPException(503)):
            warning = self.client.get(base + '/signed/ocr', params={'version': version})
        self.assertEqual(warning.status_code, 200, warning.text)
        self.assertEqual(warning.json(), {'status': 'inconclusive'})
        confirmed = self.client.post(base + '/signed/confirm', json={'version': version})
        self.assertEqual(confirmed.status_code, 200, confirmed.text)
        self.assertTrue(confirmed.json()['ready'])
        forwarded = self.client.put(app, json={'status': 'endorsed'})
        self.assertEqual(forwarded.status_code, 200, forwarded.text)
        self.db.expire_all()
        self.assertTrue(self.db.get(Application, identifier).placement_letter['sent_at'])
        self.assertEqual(self.client.post(base + '/signed', files=files).status_code, 409)

    def test_student_selection_to_forwarding(self):
        identifier = self.student_application()
        self.finish_letter(identifier)
        app = f'/applications/{identifier}'
        path = app + '/acceptance-letter'
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.get(app + '/attachments/placement_letter').status_code, 200)
        self.fixture.as_user('s2', UserRole.STUDENT)
        self.assertEqual(self.client.get(app + '/attachments/placement_letter').status_code, 404)
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.get(app + '/attachments/placement_letter').status_code, 200)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        invalid_file = {'file': ('bad.pdf', b'invalid')}
        self.assertEqual(self.client.post(path, files=invalid_file).status_code, 409)
        accepted = self.client.put(app, json={'status': 'accepted'})
        self.assertEqual(accepted.status_code, 200, accepted.text)
        self.assertEqual(accepted.json()['acceptance_letter_status'], 'missing')
        self.assertEqual(accepted.json()['acceptance_letter']['status'], 'missing')
        deployment = self.db.query(InternshipDeployment).one()
        deployment_id = deployment.id
        self.assertEqual(deployment.status, DeploymentStatus.PRE_DEPLOYMENT)
        confirm = f'/deployments/{deployment_id}/confirm'
        details = {'deployment_date': self.fixture.today.isoformat()}
        self.fixture.as_user('hte2', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.post(path, files=invalid_file).status_code, 403)
        self.assertEqual(self.client.get(path + '/file').status_code, 403)
        self.fixture.as_user('s2', UserRole.STUDENT)
        self.assertEqual(self.client.get(path + '/file').status_code, 404)
        self.fixture.as_user('s1', UserRole.STUDENT)
        journey = self.client.get(app + '/journey').json()
        self.assertEqual(journey['stage'], 'pre_deployment')
        checklist = self.client.get('/deployments/my').json()['deployment']['checklist']
        self.assertEqual(checklist['acceptance_letter_status'], 'missing')
        self.assertTrue(any(item['required'] and item['status'] == 'missing' for item in checklist['items']))
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        blocked = self.client.post(confirm, json=details)
        self.assertEqual(blocked.status_code, 409)
        blockers = blocked.json()['detail']['blockers']
        self.assertIn('Orientation Certificate is verified', blockers)
        self.assertIn('Other required pre-deployment documents are verified', blockers)
        self.fixture.documents(include_acceptance=False)
        self.assertEqual(self.client.post(confirm, json=details).status_code, 409)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put(app + '/start-schedule', json={'start_date': details['deployment_date']}).status_code, 200)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        result = self.client.post(confirm, json=details)
        self.assertEqual(result.status_code, 409, result.text)
        self.assertEqual(result.json()['detail']['blockers'], ['Company Acceptance Letter is verified'])
        # Older accepted applications can have no stored letter state.
        self.db.get(Application, identifier).acceptance_letter = None
        self.db.commit()
        legacy = self.client.post(confirm, json=details)
        self.assertEqual(legacy.status_code, 409, legacy.text)
        self.assertEqual(legacy.json()['detail']['blockers'], ['Company Acceptance Letter is verified'])
        deployment = self.db.get(InternshipDeployment, deployment_id)
        self.assertIsNone(deployment.confirmed_at)
        self.assertEqual(deployment.status, DeploymentStatus.PRE_DEPLOYMENT)
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.post(path, files=invalid_file).status_code, 422)
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((30, 30), 'Synthetic acceptance evidence')
            files = {'file': ('acceptance.pdf', pdf.tobytes(), 'application/pdf')}
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        upload = self.client.post(path, files=files)
        self.assertEqual(upload.status_code, 200, upload.text)
        first_id = upload.json()['submission_id']
        self.assertEqual(self.client.get(app).json()['acceptance_letter']['submission_id'], first_id)
        self.assertEqual(self.client.get(path + '/file').content, files['file'][1])
        self.assertEqual(self.client.post(path + '/review', json={'submission_id': first_id, 'decision': 'verified'}).status_code, 403)
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.get(path + '/file').content, files['file'][1])
        self.assertEqual(self.client.post(path, files=files).status_code, 409)
        journey = self.client.get(app + '/journey').json()
        self.assertEqual(journey['stage'], 'pre_deployment')
        self.assertEqual(journey['checklist']['acceptance_letter_status'], 'pending')
        self.fixture.as_user('c2', UserRole.COORDINATOR)
        self.assertIn(self.client.post(path + '/review', json={'submission_id': first_id, 'decision': 'verified'}).status_code, (403, 404))
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.client.get(path + '/file').status_code, 200)
        self.assertEqual(self.client.post(confirm, json=details).json()['detail']['blockers'],
                         ['Company Acceptance Letter is verified'])
        rejected = self.client.post(path + '/review', json={'submission_id': first_id, 'decision': 'rejected', 'notes': 'Wrong company.'})
        self.assertEqual(rejected.status_code, 200, rejected.text)
        self.assertEqual(self.db.get(Application, identifier).status.value, 'accepted')
        self.assertEqual(self.db.query(InternshipDeployment).one().id, deployment_id)
        self.assertEqual(self.client.post(confirm, json=details).status_code, 409)
        self.fixture.as_user('s1', UserRole.STUDENT)
        journey = self.client.get(app + '/journey').json()
        self.assertEqual(journey['stage'], 'pre_deployment')
        self.assertEqual(journey['checklist']['acceptance_letter_status'], 'rejected')
        upload = self.client.post(path, files=files)
        self.assertEqual(upload.status_code, 200, upload.text)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.client.post(path + '/review', json={'submission_id': first_id, 'decision': 'verified'}).status_code, 409)
        verified = self.client.post(path + '/review', json={'submission_id': upload.json()['submission_id'], 'decision': 'verified'})
        self.assertEqual(verified.status_code, 200, verified.text)
        self.assertEqual(self.db.query(InternshipDeployment).one().id, deployment_id)
        result = self.client.post(confirm, json=details)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['deployment']['status'], 'deployed')
        items = completion_service.checklist(self.db, deployment)['items']
        self.assertTrue(next(item['met'] for item in items if item['key'] == 'acceptance_letter'))
        self.fixture.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.get(app + '/journey').json()['stage'], 'deployed')

    def test_backfill_opens_pre_deployment_for_already_accepted_student(self):
        from app.models.application import ApplicationStatus
        self.enterContext(patch.object(settings, 'CURRENT_ACADEMIC_YEAR', '2026-2027'))
        self.enterContext(patch.object(settings, 'CURRENT_SEMESTER', '1'))
        identifier = self.student_application()
        application = self.db.get(Application, identifier)
        application.status = ApplicationStatus.ACCEPTED
        application.acceptance_letter = {'status': 'pending'}
        self.db.commit()
        migration = Path(__file__).resolve().parents[1] / 'alembic' / 'versions' / 'hc15ab94ab6d_open_pre_deployment_on_acceptance.py'
        upgrade = run_path(str(migration))['upgrade']
        with Operations.context(MigrationContext.configure(self.db.connection())):
            upgrade()
            upgrade()
        self.db.commit()
        deployment = self.db.query(InternshipDeployment).one()
        self.assertEqual(deployment.application_id, identifier)
        self.assertEqual(deployment.status, DeploymentStatus.PRE_DEPLOYMENT)
        self.assertIsNone(deployment.confirmed_at)
        self.assertEqual(self.db.get(Application, identifier).acceptance_letter, {'status': 'pending'})

    def test_department_match_enters_same_letter_workflow_after_acknowledgement(self):
        proposal = self.fixture.propose(legacy=False).json()
        self.assertIsNone(proposal['application_id'])
        result = self.fixture.decision(proposal['id'])
        self.assertEqual(result.status_code, 200, result.text)
        record = result.json()
        self.assertEqual(record['application_status'], 'pending')
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.put('/applications/' + record['application_id'],
            json={'status': 'accepted'}).status_code, 409)
        self.finish_letter(record['application_id'])

    def test_company_can_accept_two_applicants_with_one_letter(self):
        first = self.student_application()
        self.finish_letter(first)
        original = self.db.get(Application, first)
        second = Application(id='batch-student-two', student_id='s2', company_id='partner',
                             academic_year='2026-2027', semester='1', position='Intern', endorsed_by='c1',
                             placement_letter=dict(original.placement_letter), status=ApplicationStatus.ENDORSED)
        self.db.add(second)
        self.db.query(fixtures.Assignment).filter_by(student_id='s2').one().coordinator_id = 'c1'
        capacity = self.db.query(CompanyIntake).filter_by(company_id='partner').one()
        capacity.capacity = 1
        self.db.commit()
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((30, 30), 'Synthetic group Acceptance Letter')
            content = pdf.tobytes()
        path = '/applications/batch-acceptance-letter'
        selected = {'application_ids': [first, second.id]}
        files = {'file': ('acceptance.pdf', content, 'application/pdf')}
        self.fixture.as_user('hte2', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.post(path, data=selected, files=files).status_code, 403)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        rejected = self.client.post(path, data=selected, files=files)
        self.assertEqual(rejected.status_code, 409, rejected.text)
        self.assertEqual(self.db.get(Application, first).status, ApplicationStatus.ENDORSED)
        self.assertEqual(self.db.get(Application, second.id).status, ApplicationStatus.ENDORSED)
        self.assertFalse(list(self.assets.glob('uploads/acceptance_letters/*.pdf')))
        capacity.capacity = 2
        self.db.commit()
        sent = self.client.post(path, data=selected, files=files)
        self.assertEqual(sent.status_code, 200, sent.text)
        self.assertEqual(sent.json()['count'], 2)
        self.assertEqual(self.client.post(path, data=selected, files=files).json(), sent.json())
        self.assertEqual(len(list(self.assets.glob('uploads/acceptance_letters/*.pdf'))), 1)
        for user, identifier in [('s1', first), ('s2', second.id)]:
            self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
            app = '/applications/' + identifier
            self.assertEqual(self.client.get(app + '/acceptance-letter/file').content, content)
            self.assertEqual(self.client.get(app).json()['status'], 'accepted')
            self.assertEqual(self.client.get(app + '/attachments/placement_letter').status_code, 200)
            self.fixture.as_user(user, UserRole.STUDENT)
            self.assertTrue(self.client.get(app).json()['acceptance_letter']['group_copy'])
            self.assertEqual(self.client.get(app + '/acceptance-letter/file').status_code, 403)
            self.assertEqual(self.db.query(Notification).filter_by(user_id=user, title='Company Acceptance Letter uploaded').count(), 1)
        self.fixture.as_user('c1', UserRole.COORDINATOR)
        checked = self.client.post('/applications/' + first + '/acceptance-letter/review',
                                   json={'submission_id': sent.json()['submission_id'], 'decision': 'verified'})
        self.assertEqual(checked.status_code, 200, checked.text)
        self.assertEqual(self.db.get(Application, second.id).acceptance_letter['status'], 'pending')

    def test_company_can_send_an_acceptance_photo(self):
        identifier = self.student_application()
        self.finish_letter(identifier)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        app = '/applications/' + identifier
        self.assertEqual(self.client.put(app, json={'status': 'accepted'}).status_code, 200)
        content = BytesIO()
        with Image.new('RGB', (300, 400), 'white') as image:
            image.save(content, 'JPEG')
        upload = self.client.post(app + '/acceptance-letter', files={'file': ('acceptance.jpg', content.getvalue(), 'image/jpeg')})
        self.assertEqual(upload.status_code, 200, upload.text)
        self.assertEqual(upload.json()['status'], 'pending')
        saved = self.client.get(app + '/acceptance-letter/file')
        with pymupdf.open(stream=saved.content, filetype='pdf') as pdf:
            self.assertEqual(pdf.page_count, 1)
        student_alert = self.db.query(Notification).filter_by(user_id='s1', title='Company Acceptance Letter uploaded').one()
        self.assertIn('ready for pickup', student_alert.message)
        self.assertEqual(self.db.query(Notification).filter_by(user_id='c1', title='Acceptance Letter ready for review').count(), 1)

    def test_decline_preserves_record_and_allows_another_application(self):
        identifier = self.student_application()
        self.finish_letter(identifier)
        self.fixture.as_user('hte', UserRole.HTE_SUPERVISOR)
        missing = self.client.put('/applications/' + identifier, json={'status': 'rejected'})
        self.assertEqual(missing.status_code, 422)
        declined = self.client.put('/applications/' + identifier, json={'status': 'rejected', 'feedback': 'All slots are filled.'})
        self.assertEqual(declined.status_code, 200, declined.text)
        self.assertEqual(declined.json()['feedback'], 'All slots are filled.')
        for user in ('c1','s1'):
            self.assertEqual(self.db.query(Notification).filter_by(user_id=user, title='Application declined by company').one().message, 'All slots are filled.')
        self.assertIsNone(self.db.get(Application, identifier).acceptance_letter)
        self.fixture.as_user('s1', UserRole.STUDENT)
        result = self.client.post('/applications/', json={'company_id': 'other', 'position': 'Intern', 'resume_id': 'resume'})
        self.assertEqual(result.status_code, 201, result.text)
        self.assertEqual(self.db.query(Application).count(), 2)


if __name__ == '__main__':
    unittest.main()
