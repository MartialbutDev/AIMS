from attendance_fixtures import approved_attendance_fields
"""Completion lifecycle, ownership, privacy, archive and migration regression tests."""
import importlib.util
import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
sys.path.insert(0,str(Path(__file__).resolve().parent))
import test_direct_placements as fixtures
import pymupdf
from fastapi import HTTPException
from sqlalchemy import create_engine, inspect
from alembic.migration import MigrationContext
from alembic.operations import Operations
from app.core.config import settings
from app.models.user import UserRole
from app.models.internship_deployment import DeploymentStatus
from app.models.internship_completion import InternshipCompletionCase as Case, InternshipCompletionEvent as Event
from app.models.dtr import DTR,DTRStatus
from app.models.journal import Journal,JournalStatus
from app.models.document import Document,DocumentType
from app.models.coordinator_evaluation import CoordinatorEvaluation
from app.models.notification import Notification
from app.api.v1.endpoints import internship_completion as endpoint
from app.services import completion_service as service
from app.services.internship_review_reminders import process_internship_review_reminders
from app.services.push_service import notification_route, phone_preview, push_allowed


class CompletionTests(unittest.TestCase):
    def setUp(self):
        self.f=fixtures.DirectPlacementTests();self.f.setUp()
        self.db=self.f.db;self.client=self.f.client
        self.client.app.include_router(endpoint.router)
        _,self.deployment=self.f.accepted();self.f.documents()
        self.deployment.status=DeploymentStatus.DEPLOYED
        self.deployment.confirmed_by='c1';self.deployment.confirmed_at=datetime.now()
        self.start=service.today()-timedelta(days=5)
        self.deployment.deployment_date=self.start;self.db.commit()
        self.tmp=tempfile.TemporaryDirectory()
        self.patches=[patch.object(settings,'REQUIRED_INTERNSHIP_HOURS',16),patch.object(settings,'ASSET_DIR',self.tmp.name),
            patch.object(settings,'CURRENT_ACADEMIC_YEAR','2026-2027'),patch.object(settings,'CURRENT_SEMESTER','1'),
            patch.object(service,'get_current_academic_term',return_value=('2026-2027','1'))]
        for p in self.patches:p.start()
        with pymupdf.open() as pdf:
            pdf.new_page().insert_text((72,72),'Test certificate')
            self.pdf=pdf.tobytes()
        (Path(self.tmp.name)/'journal.pdf').write_bytes(self.pdf)
        for day in range(2):
            self.db.add(DTR(id=f'time{day}',student_id='s1',academic_year='2026-2027',semester='1',
                date=datetime.combine(self.start+timedelta(days=day),time()),time_in=time(8),time_out=time(16),total_hours=8,status=DTRStatus.APPROVED,**approved_attendance_fields()))
        self.db.add(Journal(id='journal',student_id='s1',academic_year='2026-2027',semester='1',week=1,title='Approved work',
                           file_path='journal.pdf',status=JournalStatus.APPROVED,summary='Completed helpdesk tasks'))
        self.db.commit();self.db.query(Notification).delete();self.db.commit()
        self.base='/completion/'+self.deployment.id
        self.as_user('s1',UserRole.STUDENT)

    def tearDown(self):
        self.f.tearDown()
        for p in reversed(self.patches):p.stop()
        self.tmp.cleanup()

    def as_user(self,id,role): self.f.as_user(id,role)
    def detail(self): return self.client.get(self.base)
    def version(self): return self.detail().json()['version']
    def request(self):
        self.as_user('s1',UserRole.STUDENT)
        return self.client.post(self.base+'/request',json={'version':self.version(),'note':'Please review my internship.'})
    def company(self,**changes):
        self.as_user('hte',UserRole.HTE_SUPERVISOR)
        data={'version':str(self.version()),'start_date':self.start.isoformat(),'end_date':service.today().isoformat(),'hours':'16','note':'Confirmed company records.',
              'performance_score':'93','evaluation_comment':'Private workplace evaluation.'}
        data.update(changes)
        return self.client.post(self.base+'/company-confirmation',data=data,files={'certificate':('certificate.pdf',self.pdf,'application/pdf')})
    def action(self,name,**payload):
        self.as_user('c1',UserRole.COORDINATOR)
        method=self.client.put if name=='grade' else self.client.post
        return method(self.base+'/'+name,json={'version':self.version(),**payload})
    def completed(self):
        for response in [self.request(),self.company(),self.action('acknowledge'),self.action('archive')]:self.assertEqual(response.status_code,200,response.text)

    def test_ready_notice_follows_real_checklist_and_is_sent_once_to_student(self):
        title = 'You’re ready to request internship completion'
        pending = Journal(id='needs-review', student_id='s1', academic_year='2026-2027', semester='1',
                          week=2, title='Still in review', file_path='journal.pdf', status=JournalStatus.SUBMITTED)
        self.db.add(pending)
        self.db.commit()
        self.assertFalse(self.detail().json()['checklist']['ready_to_request'])
        process_internship_review_reminders(self.db)
        self.assertEqual(self.db.query(Notification).filter_by(title=title).count(), 0)
        pending.status = JournalStatus.APPROVED
        self.db.commit()
        self.assertTrue(self.detail().json()['checklist']['ready_to_request'])
        self.assertEqual(process_internship_review_reminders(self.db), 1)
        notice = self.db.query(Notification).filter_by(title=title).one()
        self.assertEqual(notice.user_id, 's1')
        self.assertEqual(json.loads(notice.data)['deployment_id'], self.deployment.id)
        self.assertEqual(notification_route(notice), '/(student)/completion')
        self.assertEqual(phone_preview(notice)[0], title)
        self.assertTrue(push_allowed(self.db, 's1', notice))
        pending.status = JournalStatus.REVIEWING
        self.db.commit()
        self.assertFalse(push_allowed(self.db, 's1', notice))
        pending.status = JournalStatus.APPROVED
        self.db.commit()
        self.assertEqual(process_internship_review_reminders(self.db), 0)
        self.assertEqual(self.request().status_code, 200)
        self.assertFalse(push_allowed(self.db, 's1', notice))

    def test_ready_notice_skips_already_submitted_and_returned_requests(self):
        title = 'You’re ready to request internship completion'
        self.assertEqual(self.request().status_code, 200)
        process_internship_review_reminders(self.db)
        self.assertEqual(self.db.query(Notification).filter_by(title=title).count(), 0)
        self.assertEqual(self.action('return', reason='Please review your submitted work.').status_code, 200)
        process_internship_review_reminders(self.db)
        self.assertEqual(self.db.query(Notification).filter_by(title=title).count(), 0)

    def test_approval_archives_without_grade_and_retires_grade_actions(self):
        self.assertTrue(self.detail().json()['checklist']['ready_to_request'])
        self.completed()
        self.assertEqual(self.db.get(service.Deployment,self.deployment.id).status,DeploymentStatus.COMPLETED)
        case=self.db.query(Case).one()
        version=case.version
        self.assertEqual(self.action('grade',grade=1.25,notes='Retired action').status_code,404)
        self.assertEqual(self.action('release-grade').status_code,404)
        self.db.refresh(case)
        self.assertEqual(case.version,version)
        self.assertIsNone(case.draft_grade)
        self.assertIsNone(case.released_grade)
        for id,role in [('s1',UserRole.STUDENT),('c1',UserRole.COORDINATOR),('hte',UserRole.HTE_SUPERVISOR)]:
            self.as_user(id,role)
            record=self.detail().json()
            self.assertEqual(record['status'],'completed')
            self.assertEqual(len(record['checklist']['records']['dtr']),2)
            self.assertFalse({'draft_grade','released_grade','grade_released_at'} & record.keys())
            self.assertEqual(self.client.get('/completion?status=completed').json()['total'],1)
            self.assertNotIn('storage_name',record['company_confirmation'])

    def test_wrong_student_company_and_coordinator_cannot_access(self):
        for id,role in [('s2',UserRole.STUDENT),('hte2',UserRole.HTE_SUPERVISOR),('c2',UserRole.COORDINATOR)]:
            self.as_user(id,role)
            self.assertEqual(self.detail().status_code,404)
            self.assertEqual(self.client.get(self.base+'/certificate').status_code,404)
            self.assertEqual(self.client.get('/completion').json()['items'],[])

    def test_role_boundaries_for_mutations(self):
        self.request()
        for id,role in [('admin',UserRole.ADMIN),('dean1',UserRole.DEAN),('career',UserRole.CAREER_CENTER),('hte',UserRole.HTE_SUPERVISOR),('s1',UserRole.STUDENT)]:
            self.as_user(id,role)
            for action in ['approve','return','reopen']:
                response=self.client.post(self.base+'/'+action,json={'version':1,**({'reason':'Needs a correction'} if action in ('return','reopen') else {})})
                self.assertEqual(response.status_code,403,(id,action,response.text))

    def test_eligibility_excludes_unapproved_hours_and_pending_journals(self):
        record=self.db.get(DTR,'time1');record.status=DTRStatus.SUBMITTED;self.db.commit()
        self.assertEqual(self.detail().json()['checklist']['approved_hours'],8)
        self.assertEqual(self.request().status_code,409)
        record.status=DTRStatus.APPROVED;self.db.get(Journal,'journal').status=JournalStatus.DRAFT;self.db.commit()
        self.assertEqual(self.request().status_code,409)

    def test_missing_predeployment_documents_block_request(self):
        self.db.query(Document).delete();self.db.commit()
        self.assertEqual(self.request().status_code,409)

    def test_future_and_predeployment_hours_never_count(self):
        record=self.db.get(DTR,'time0');record.date=datetime.combine(self.start-timedelta(days=1),time());self.db.commit()
        self.assertEqual(self.detail().json()['checklist']['approved_hours'],8)
        self.assertEqual(self.request().status_code,409)
        record.date=datetime.combine(service.today()+timedelta(days=1),time());self.db.commit()
        self.assertEqual(self.request().status_code,409)

    def test_request_and_company_decision_use_versions(self):
        self.request();self.as_user('s1',UserRole.STUDENT)
        self.assertEqual(self.client.post(self.base+'/request',json={'version':0}).status_code,409)
        self.assertEqual(self.company(version='0').status_code,409)
        self.assertEqual(self.db.query(Case).count(),1)

    def test_company_dates_hours_and_pdf_validation(self):
        self.request()
        for change in [{'hours':'8'},{'end_date':(self.start-timedelta(days=1)).isoformat()},
                       {'end_date':(service.today()+timedelta(days=1)).isoformat()}, {'start_date':service.today().isoformat()}]:
            self.assertEqual(self.company(**change).status_code,422)
        self.pdf=b'not a PDF';self.assertEqual(self.company().status_code,422)
        self.pdf=b'%PDF- invalid';self.assertEqual(self.company().status_code,422)
        self.assertIsNone(self.db.query(Case).one().company_confirmation)

    def test_coordinator_rechecks_after_company_confirmation(self):
        self.request();self.company()
        self.db.get(DTR,'time0').status=DTRStatus.REJECTED;self.db.commit()
        self.assertEqual(self.action('approve').status_code,409)
        self.assertEqual(self.db.query(Case).one().status,'company_confirmed')

    def test_return_resubmit_requires_fresh_company_confirmation(self):
        self.request();self.company()
        self.assertEqual(self.action('return',reason='Please correct the pending items.').status_code,200)
        self.assertEqual(self.request().status_code,200)
        self.assertIsNone(self.db.query(Case).one().company_confirmation)
        self.assertEqual(self.action('approve').status_code,409)
        self.assertEqual(self.db.query(Event).filter(Event.action=='company_confirmed').count(),1)

    def test_archive_blocks_record_changes_even_through_other_endpoints(self):
        self.completed()
        for model,id,field,new_value in [(DTR,'time0','total_hours',9),(Journal,'journal','summary','Changed'),
                (Document,DocumentType.WAIVER.value,'verification_status','rejected')]:
            obj=self.db.get(model,id);setattr(obj,field,new_value)
            with self.assertRaises(HTTPException) as caught:self.db.commit()
            self.assertEqual(caught.exception.status_code,409);self.db.rollback()
        self.db.delete(self.db.get(Journal,'journal'))
        with self.assertRaises(HTTPException):self.db.commit()
        self.db.rollback()

    def test_archive_blocks_term_reassignment_and_legacy_grades(self):
        self.completed()
        self.db.get(DTR,'time0').semester='2'
        with self.assertRaises(HTTPException):self.db.commit()
        self.db.rollback()
        self.db.add(CoordinatorEvaluation(id='grade',student_id='s1',coordinator_id='c1',grade=1.5))
        with self.assertRaises(HTTPException):self.db.commit()
        self.db.rollback()

    def test_reopening_preserves_historical_grade_without_exposing_it(self):
        self.completed()
        case=self.db.query(Case).one()
        case.released_grade={'grade':1.5,'notes':'Historical feedback'}
        case.grade_released_at=service.utcnow()
        case.grade_released_by='c1'
        self.db.add(Event(id='historical-release',case_id=case.id,actor_id='c1',
                          action='grade_released',reason='',details={},created_at=service.utcnow()))
        self.db.commit()
        response=self.action('reopen',reason='Correct attendance before reapproval.')
        self.assertEqual(response.status_code,200,response.text)
        self.assertNotIn('released_grade',response.json())
        self.assertNotIn('grade_released',[item['action'] for item in response.json()['events']])
        self.assertEqual(case.released_grade['grade'],1.5)
        self.assertIsNotNone(case.grade_released_at)
        self.assertIsNone(case.company_confirmation)
        self.assertEqual(self.db.query(Event).filter_by(action='grade_released').count(),1)
        self.assertEqual(self.db.query(Event).filter_by(action='reopened').count(),1)
        self.db.get(DTR,'time0').tasks_completed='Corrected tasks';self.db.commit()
        self.assertEqual(self.action('approve').status_code,409)

    def test_historical_archive_survives_term_change_and_is_read_only(self):
        self.completed()
        with patch.object(service,'get_current_academic_term',return_value=('2027-2028','1')):
            self.as_user('s1',UserRole.STUDENT)
            archive=self.client.get('/completion?status=completed').json()
            self.assertEqual(archive['total'],1);self.assertFalse(archive['items'][0]['can_write'])
            self.assertEqual(self.detail().json()['checklist']['approved_hours'],16)
            self.assertEqual(self.action('reopen',reason='Historical records must remain locked.').status_code,403)

    def test_archive_certificate_and_journal_download_ownership(self):
        self.completed();self.as_user('s1',UserRole.STUDENT)
        self.assertEqual(self.client.get(self.base+'/certificate').content,self.pdf)
        self.assertEqual(self.client.get(self.base+'/journals/journal/file').content,self.pdf)
        self.assertEqual(self.client.get(self.base+'/journals/other/file').status_code,404)
        self.as_user('s2',UserRole.STUDENT)
        self.assertEqual(self.client.get(self.base+'/journals/journal/file').status_code,404)

    def test_school_archive_documents_remain_private(self):
        (Path(self.tmp.name)/'fixture.pdf').write_bytes(self.pdf)
        self.completed();self.as_user('s1',UserRole.STUDENT)
        path=self.base+'/documents/'+DocumentType.WAIVER.value+'/file'
        self.assertEqual(self.client.get(path).content,self.pdf)
        self.assertTrue(all(e['actor_name'] for e in self.detail().json()['events']))
        self.as_user('hte',UserRole.HTE_SUPERVISOR)
        self.assertNotIn('documents',self.detail().json()['checklist']['records'])
        self.assertEqual(self.client.get(path).status_code,403)
        self.as_user('s2',UserRole.STUDENT)
        self.assertEqual(self.client.get(path).status_code,404)

    def test_admin_cannot_view_completion_records_or_downloads(self):
        (Path(self.tmp.name) / 'fixture.pdf').write_bytes(self.pdf)
        self.completed()
        self.as_user('admin', UserRole.ADMIN)
        for path in (
            '/completion',
            '/completion/career-directory',
            self.base,
            self.base + '/certificate',
            self.base + '/journals/journal/file',
            self.base + '/documents/' + DocumentType.WAIVER.value + '/file',
        ):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 403)

    def test_tampered_company_certificate_blocks_acknowledgment(self):
        self.request();self.company()
        service.certificate_path(self.db.query(Case).one().company_confirmation).write_bytes(b'changed')
        self.assertEqual(self.action('acknowledge').status_code,409)

    def test_notifications_reach_correct_parties_without_grades(self):
        self.db.info['workflow_notifications']=True
        self.request()
        recipients={n.user_id for n in self.db.query(Notification)}
        self.assertEqual(recipients,{'c1','hte'})
        self.company();self.action('acknowledge');self.action('archive')
        for n in self.db.query(Notification):
            data=json.loads(n.data or '{}')
            if data.get('source')=='completion':
                self.assertNotIn('1.25',n.message);self.assertNotIn('Private academic',n.message)
                self.assertNotIn(n.user_id,{'s2','c2','hte2','dean2','admin'})
                self.assertTrue(data.get('route','').endswith('/completion') or data.get('web_path','').endswith('/completion'))
        released=[n for n in self.db.query(Notification) if json.loads(n.data or '{}').get('action')=='grade_released']
        self.assertEqual(released,[])

    def test_workplace_evaluation_is_private_and_archive_requires_acknowledgment(self):
        self.assertEqual(self.request().status_code, 200)
        self.assertEqual(self.company(performance_score='101').status_code, 422)
        self.assertEqual(self.company(evaluation_comment='   ').status_code, 422)
        self.assertEqual(self.company().status_code, 200)

        self.as_user('s1', UserRole.STUDENT)
        student_record = self.detail().json()
        privacy = json.dumps(student_record)
        self.assertNotIn('performance_score', privacy)
        self.assertNotIn('evaluation_comment', privacy)
        self.assertNotIn('Private workplace evaluation.', privacy)
        self.assertEqual(self.client.get(self.base+'/certificate').status_code, 200)

        self.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.post(self.base+'/archive', json={'version': self.version()}).status_code, 409)
        self.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.detail().json()['company_confirmation']['performance_score'], 93)
        result = self.action('acknowledge')
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json()['status'], 'acknowledged')
        self.assertEqual(self.db.get(service.Deployment, self.deployment.id).status, DeploymentStatus.DEPLOYED)
        alerts = [row for row in self.db.query(Notification) if json.loads(row.data or '{}').get('action') == 'acknowledged']
        self.assertEqual({row.user_id for row in alerts}, {'hte'})
        self.assertEqual(alerts[0].title, 'Student ready to archive')

        self.as_user('hte2', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.client.post(self.base+'/archive', json={'version': result.json()['version']}).status_code, 404)
        self.as_user('hte', UserRole.HTE_SUPERVISOR)
        archived = self.client.post(self.base+'/archive', json={'version': self.version()})
        self.assertEqual(archived.status_code, 200, archived.text)
        self.assertEqual(archived.json()['status'], 'completed')
        self.assertEqual(self.db.query(Case).one().approved_by, 'c1')

    def test_student_certificate_can_be_reused_for_company_evaluation(self):
        self.assertEqual(self.request().status_code, 200)
        upload_path = self.base + '/student-certificate'
        data = {'version': self.version()}
        files = {'certificate': ('certificate.pdf', self.pdf, 'application/pdf')}
        self.as_user('s2', UserRole.STUDENT)
        self.assertEqual(self.client.post(upload_path, data=data, files=files).status_code, 404)
        self.as_user('s1', UserRole.STUDENT)
        self.assertEqual(self.client.post(upload_path, data=data, files={'certificate': ('invalid.pdf', b'wrong format')}).status_code, 422)
        submitted = self.client.post(upload_path, data=data, files=files)
        self.assertEqual(submitted.status_code, 200, submitted.text)
        self.assertTrue(submitted.json()['student_certificate_submitted'])
        self.assertEqual(self.client.post(upload_path, data=data, files=files).json()['version'], submitted.json()['version'])
        replacement = self.client.post(upload_path, data={'version': submitted.json()['version']}, files={
            'certificate': ('replacement.pdf', self.pdf + b'\n% replacement\n', 'application/pdf'),
        })
        self.assertEqual(replacement.status_code, 409, replacement.text)
        self.assertEqual(self.client.get(self.base + '/certificate').content, self.pdf)
        self.as_user('c1', UserRole.COORDINATOR)
        self.assertEqual(self.client.get(self.base + '/certificate').content, self.pdf)

        self.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertTrue(self.detail().json()['student_certificate_submitted'])
        confirmation = self.client.post(self.base + '/company-confirmation', data={
            'version': submitted.json()['version'], 'start_date': self.start.isoformat(),
            'end_date': service.today().isoformat(), 'hours': '16', 'performance_score': '94',
            'evaluation_comment': 'Verified by the workplace supervisor.',
        })
        self.assertEqual(confirmation.status_code, 200, confirmation.text)
        self.assertEqual(confirmation.json()['company_confirmation']['certificate_source'], 'student')
        self.assertEqual(self.client.get(self.base + '/certificate').content, self.pdf)
        self.assertEqual(self.action('acknowledge').status_code, 200)
        self.assertEqual(self.action('archive').status_code, 200)

    def test_career_directory_progress_is_grouped_and_read_only(self):
        path = '/completion/career-directory'

        def directory():
            self.as_user('career', UserRole.CAREER_CENTER)
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, response.text)
            return response.json()

        def student(status):
            result = directory()
            self.assertEqual((result['academic_year'], result['semester']), ('2026-2027', '1'))
            program = next(program for program in result['programs'] if program['code'] == 'BSIT')
            first = next(row for row in program['coordinators'] if row['id'] == 'c1')
            second = next(row for row in program['coordinators'] if row['id'] == 'c2')
            self.assertEqual([row['id'] for row in first['students']], ['s1'])
            self.assertEqual([row['id'] for row in second['students']], ['s2'])
            record = first['students'][0]
            self.assertEqual(record['stage'], status)
            return record

        self.assertEqual(self.client.get(path).status_code, 403)
        self.deployment.status = DeploymentStatus.PRE_DEPLOYMENT
        self.db.commit()
        self.assertIsNone(student('pre_deployment')['deployment_id'])
        self.deployment.status = DeploymentStatus.DEPLOYED
        self.db.commit()
        self.assertEqual(student('active')['deployment_id'], self.deployment.id)
        self.assertEqual(self.request().status_code, 200)
        student('completion_requested')
        self.assertEqual(self.company().status_code, 200)
        student('awaiting_acknowledgment')
        self.assertEqual(self.action('acknowledge').status_code, 200)
        student('ready_to_archive')
        self.assertEqual(self.action('archive').status_code, 200)
        self.assertIsNotNone(student('completed')['completed_at'])
        self.assertNotIn('Private workplace evaluation', json.dumps(directory()))

    def test_missing_schema_returns_503_without_creating_tables(self):
        Event.__table__.drop(self.f.engine);Case.__table__.drop(self.f.engine)
        self.assertEqual(self.client.get('/completion').status_code,503)
        self.assertFalse(inspect(self.f.engine).has_table(Case.__tablename__))

    def test_new_migration_and_existing_history_guard(self):
        path=Path(__file__).resolve().parents[1]/'alembic/versions/g37c91e48d62_internship_completion_workflow.py'
        spec=importlib.util.spec_from_file_location('completion_migration',path);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        engine=create_engine('sqlite://')
        with engine.begin() as connection:
            connection.exec_driver_sql('CREATE TABLE users (id VARCHAR(36) PRIMARY KEY)')
            connection.exec_driver_sql('CREATE TABLE internship_deployments (id VARCHAR(36) PRIMARY KEY)')
            with patch.object(module,'op',Operations(MigrationContext.configure(connection))):
                module.upgrade();self.assertTrue(inspect(connection).has_table('internship_completion_events'))
                module.downgrade();module.upgrade()
                connection.exec_driver_sql("INSERT INTO internship_completion_cases (id,deployment_id,status,version,request_note,submitted_at) VALUES ('case','deployment','requested',1,'','2026-10-29')")
                with self.assertRaises(RuntimeError):module.downgrade()
        engine.dispose()


if __name__=='__main__':unittest.main()
