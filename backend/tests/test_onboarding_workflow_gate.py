"""Real endpoint regressions for onboarding gates and rejected-write atomicity."""
from datetime import datetime, timezone
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import test_direct_placements as fixtures
from app.api.v1.endpoints import auth, onboarding, student_roster
from app.core.assignment_access import get_current_academic_term
from app.core.config import settings
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.academic_requirement import AcademicRequirement
from app.models.application import Application, ApplicationStatus
from app.models.document import Document, DocumentType
from app.models.direct_placement import DirectPlacement, DirectPlacementEvent
from app.models.internship_deployment import InternshipDeployment, DeploymentStatus
from app.models.notification import Notification
from app.models.student_onboarding import StudentOnboarding, StudentOnboardingSubmission
from app.models.user import User, UserRole
from sqlalchemy import select, update


class OnboardingWorkflowGateTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.DirectPlacementTests()
        self.f.setUp()
        self.addCleanup(self.f.tearDown)
        self.db, self.client = self.f.db, self.f.client
        self.client.app.include_router(onboarding.router)
        self.client.app.include_router(auth.router, prefix='/auth')
        self.client.app.dependency_overrides[get_current_user] = lambda: self.db.get(User, self.f.actor.id)
        for key, value in [('CURRENT_ACADEMIC_YEAR', '2026-2027'), ('CURRENT_SEMESTER', '1')]:
            p = patch.object(settings, key, value)
            p.start()
            self.addCleanup(p.stop)

        def transaction():
            # Match production's rollback-on-session-close for failing requests,
            # while retaining the fixture session for assertions between calls.
            try:
                yield self.db
            except Exception:
                self.db.rollback()
                raise

        self.client.app.dependency_overrides[get_db] = transaction
        self.f.as_user('s1', UserRole.STUDENT)
        self.db.add(Document(id='approved-resume', type=DocumentType.RESUME, uploaded_by='s1',
            file_path='synthetic.pdf', verification_status='verified', academic_year='2026-2027', semester='1'))
        self.db.commit()
        self.body = {'company_id': 'partner', 'position': 'QA analytics intern', 'resume_id': 'approved-resume'}

    def record(self, student='s1'):
        return self.db.query(StudentOnboarding).filter_by(student_id=student).one()

    def submission(self, kind, student='s1'):
        return self.db.get(StudentOnboardingSubmission, getattr(self.record(student), kind + '_submission_id'))

    def snapshot(self):
        tables = [Application, InternshipDeployment, Notification, DirectPlacement, DirectPlacementEvent]
        return json.dumps({model.__tablename__: [dict(row) for row in self.db.execute(
            select(model.__table__).order_by(model.__table__.c.id)).mappings()]
            for model in tables}, sort_keys=True, default=str)

    def deny(self, method, url, **kwargs):
        before = self.snapshot()
        response = getattr(self.client, method)(url, **kwargs)
        self.assertEqual(response.status_code, 409, response.text)
        self.db.expire_all()
        self.assertEqual(self.snapshot(), before)
        return response

    def application(self, status=ApplicationStatus.PENDING):
        row = Application(id='legacy-application', student_id='s1', company_id='partner',
            position='Existing intern application', academic_year='2026-2027', semester='1', status=status)
        self.db.add(row)
        self.db.commit()
        return row

    def test_missing_onboarding_record_does_not_block_application(self):
        self.db.delete(self.record())
        self.db.commit()
        status = self.client.get('/onboarding/me').json()
        self.assertTrue(status['eligible'])
        self.assertFalse(status['onboarding_required'])
        self.assertTrue(self.client.get('/applications/eligibility').json()['allowed'])
        result = self.client.post('/applications/', json=self.body)
        self.assertEqual(result.status_code, 201, result.text)

    def test_old_upload_endpoints_are_closed(self):
        before = self.db.query(StudentOnboardingSubmission).count()
        for kind in ('orientation', 'cor'):
            response = self.client.post(f'/onboarding/{kind}', files={'file': ('retired.pdf', b'test')})
            self.assertEqual(response.status_code, 410, response.text)
        self.assertEqual(self.db.query(StudentOnboardingSubmission).count(), before)

    def test_approved_documents_allow_submission_without_using_account_verified_flag(self):
        self.db.get(User, 's1').is_verified = False
        self.db.commit()
        self.assertTrue(self.client.get('/onboarding/me').json()['eligible'])
        self.assertTrue(self.client.get('/applications/eligibility').json()['allowed'])
        response = self.client.post('/applications/', json=self.body)
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(self.db.query(Application).count(), 1)

    def active_term(self):
        return get_current_academic_term(self.db)

    def test_student_can_withdraw_an_ineligible_existing_application(self):
        self.application()
        self.submission('orientation').review_status = 'rejected'
        self.db.commit()
        self.assertEqual(self.client.post('/applications/legacy-application/withdraw').status_code, 200)

    def test_deployment_can_be_confirmed_with_rejected_legacy_cor(self):
        self.application(ApplicationStatus.ACCEPTED)
        deployment = InternshipDeployment(id='legacy-deployment', application_id='legacy-application',
            student_id='s1', company_id='partner', academic_year='2026-2027', semester='1',
            status=DeploymentStatus.PRE_DEPLOYMENT)
        self.db.add(deployment)
        self.f.documents()
        self.submission('cor').review_status = 'rejected'
        self.db.commit()
        self.f.as_user('c1', UserRole.COORDINATOR)
        snapshot = self.client.get('/deployments/student/s1/approval').json()['items'][0]['approval']
        self.assertTrue(snapshot['ready'], snapshot)
        self.assertNotIn('onboarding', [row['code'] for row in snapshot['checks']])
        self.assertEqual(self.client.post('/deployments/legacy-deployment/confirm',
            json={'deployment_date': self.f.today.isoformat()}).status_code, 200)

    def test_roster_import_and_real_login_allow_internship_access(self):
        self.client.app.include_router(student_roster.router, prefix='/roster')
        self.f.as_user('c1', UserRole.COORDINATOR)
        roster = b'Student ID No.,Full name,Program,Semester,Email\n0099000011,New Fixture,BSIT,1,new-student@example.com'
        mismatch = self.client.post('/roster/preview', files={'file': ('students.csv', roster.replace(b'BSIT', b'BSDS'))})
        self.assertEqual(mismatch.status_code, 422, mismatch.text)
        self.assertIn('BSIT', mismatch.json()['detail'])
        preview = self.client.post('/roster/preview', files={'file': ('students.csv', roster)})
        self.assertEqual(preview.status_code, 200, preview.text)
        batch = preview.json()
        conflict = dict(batch, rows=batch['rows'] * 2)
        self.assertEqual(self.client.post('/roster/confirm', json=conflict).status_code, 422)
        self.assertIsNone(self.db.query(User).filter_by(student_id='0099000011').first())
        result = self.client.post('/roster/confirm', json=batch)
        self.assertEqual(result.json(), {'created': 1, 'skipped': 0})
        self.f.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.post('/roster/confirm', json=batch).status_code, 403)
        self.client.app.dependency_overrides.pop(get_current_user)
        login = {'email': '0099000011', 'password': '0099000011'}
        response = self.client.post('/auth/login/student', json=login)
        self.assertEqual(response.status_code, 200, response.text)
        headers = {'Authorization': 'Bearer ' + response.json()['access_token']}
        self.assertTrue(self.client.get('/onboarding/me', headers=headers).json()['eligible'])
        self.assertTrue(self.client.get('/applications/eligibility', headers=headers).json()['allowed'])
        changed = self.client.post('/auth/change-password', headers=headers, json={
            'current_password': login['password'], 'new_password': 'New-synthetic-pass-42'})
        self.assertEqual(changed.status_code, 200, changed.text)
        self.f.as_user('c1', UserRole.COORDINATOR)
        self.client.app.dependency_overrides[get_current_user] = lambda: self.db.get(User, 'c1')
        self.assertEqual(self.client.post('/roster/confirm', json=batch).json(), {'created': 0, 'skipped': 1})
        self.assertEqual(self.client.post('/auth/login/student', json=login).status_code, 401)
        login['password'] = 'New-synthetic-pass-42'
        self.assertEqual(self.client.post('/auth/login/student', json=login).status_code, 200)


