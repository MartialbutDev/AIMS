from attendance_fixtures import approved_attendance_fields
"""DTR export term isolation, authorization and workbook totals."""
import io
import unittest
from datetime import datetime, time
from unittest.mock import patch
from openpyxl import load_workbook
import pymupdf
import test_internship_completion_workflow as fixtures
from app.api.v1.endpoints import excel
from app.models.dtr import DTR, DTRStatus
from app.models.user import UserRole


class DtrExportTests(unittest.TestCase):
    def setUp(self):
        self.f = fixtures.CompletionTests()
        self.f.setUp()
        self.f.client.app.include_router(excel.router, prefix='/excel')
        self.patch = patch.object(excel, 'get_current_academic_term', return_value=('2026-2027', '1'))
        self.patch.start()
        self.db = self.f.db
        for id, year, semester, status in [('pending', '2026-2027', '1', DTRStatus.PENDING),
                                          ('rejected', '2026-2027', '1', DTRStatus.REJECTED),
                                          ('old', '2025-2026', '2', DTRStatus.APPROVED)]:
            self.db.add(DTR(id=id, student_id='s1', academic_year=year, semester=semester,
                            date=datetime.now(), time_in=time(8), time_out=time(16),
                            total_hours=8, status=status, **approved_attendance_fields(), tasks_completed='=HYPERLINK("unsafe")'))
        self.db.commit()

    def tearDown(self):
        self.patch.stop()
        self.f.tearDown()

    def get(self, query=''):
        return self.f.client.get('/excel/export/dtr' + query)

    def workbook(self, response):
        self.assertEqual(response.status_code, 200, response.text if response.status_code != 200 else '')
        self.assertEqual(response.headers['cache-control'], 'no-store')
        return load_workbook(io.BytesIO(response.content)).active

    def test_default_term_and_approved_total_match_progress(self):
        sheet = self.workbook(self.get())
        values = {row[0].value: row[1].value for row in sheet.iter_rows() if row[0].value}
        self.assertEqual(values['Approved hours credited to internship:'], '16.00')
        self.assertEqual(values['Recorded hours across included entries:'], '32.00')
        self.assertEqual(values['Total Entries:'], '4')
        self.assertEqual(values['Academic year:'], '2026-2027')
        self.assertTrue(sheet.auto_filter.ref)
        for row in sheet:
            for cell in row:
                self.assertNotEqual(cell.data_type, 'f')

    def test_approved_filter_and_historical_term(self):
        sheet = self.workbook(self.get('?approved_only=true'))
        values = {row[0].value: row[1].value for row in sheet.iter_rows() if row[0].value}
        self.assertEqual(values['Total Entries:'], '2')
        sheet = self.workbook(self.get('?academic_year=2025-2026&semester=2'))
        values = {row[0].value: row[1].value for row in sheet.iter_rows() if row[0].value}
        self.assertEqual(values['Total Entries:'], '1')

    def test_student_cannot_export_another_student(self):
        self.assertEqual(self.get('?student_id=s2').status_code, 403)
        self.assertEqual(self.f.client.get('/excel/export/dtr/terms?student_id=s2').status_code, 403)

    def test_coordinator_assignment_required_for_selected_term(self):
        self.f.as_user('c1', UserRole.COORDINATOR)
        self.workbook(self.get('?student_id=s1&academic_year=2026-2027&semester=1'))
        self.assertEqual(self.get('?student_id=s2').status_code, 404)
        self.assertEqual(self.get('?student_id=s1&academic_year=2025-2026&semester=2').status_code, 404)
        terms = self.f.client.get('/excel/export/dtr/terms?student_id=s1').json()['items']
        self.assertEqual(terms, [{'academic_year': '2026-2027', 'semester': '1'}])
        self.f.as_user('hte', UserRole.HTE_SUPERVISOR)
        self.assertEqual(self.get('?student_id=s1').status_code, 403)

    def test_terms_validation_and_empty_export(self):
        terms = self.f.client.get('/excel/export/dtr/terms').json()['items']
        self.assertIn({'academic_year': '2025-2026', 'semester': '2'}, terms)
        for query in ['?academic_year=2026-2027', '?academic_year=2026-2029&semester=1', '?academic_year=bad&semester=2']:
            self.assertEqual(self.get(query).status_code, 422)
        self.assertEqual(self.get('?academic_year=2024-2025&semester=1').status_code, 404)

    def test_pdf_for_student_and_coordinator_has_monthly_form_and_blank_signatures(self):
        from app.models.internship_reminder import AttendanceReminderSchedule
        from app.services.attendance_breaks import LOCAL

        deployment = self.f.deployment
        row = self.db.get(DTR, 'time0')
        day = row.date.date()
        row.deployment_id = deployment.id
        row.time_out = time(17)
        row.break_periods = [{
            'id': 'lunch',
            'started_at': datetime.combine(day, time(12), tzinfo=LOCAL).isoformat(),
            'ended_at': datetime.combine(day, time(13), tzinfo=LOCAL).isoformat(),
        }]
        row.break_seconds = 3600
        self.db.add(AttendanceReminderSchedule(deployment_id=deployment.id, workdays=[0, 1, 2, 3, 4],
                                               clock_in_at=time(8), clock_out_at=time(17)))
        self.db.commit()
        query = '?format=pdf&approved_only=true'
        response = self.get(query)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['content-type'], 'application/pdf')
        self.assertIn('.pdf', response.headers['content-disposition'])
        self.assertEqual(response.headers['cache-control'], 'no-store')
        with pymupdf.open(stream=response.content, filetype='pdf') as pdf:
            contents = '\n'.join(page.get_text() for page in pdf)
            for value in ('Daily Time Record', 'Name', 'Office', 'Position', 'Month/Year', 'Company',
                          'Work Schedule: Mon, Tue, Wed, Thu, Fri, 8:00 AM to 5:00 PM',
                          '12:00 PM', '1:00 PM', '5:00 PM', '8.00', 's1 Fixture'):
                self.assertIn(value, contents)
            self.assertNotIn('Employee Details', contents)
            self.assertNotIn('Reporting Period', contents)
            self.assertNotIn('Rejected', contents)
            self.assertNotIn('HYPERLINK', contents)
            self.assertNotIn('Approved hours credited for the term', contents)
            self.assertNotIn('Net hours exclude recorded breaks', contents)
            self.assertNotIn('60 min break', contents)
            self.assertNotIn('Approved /', contents)
            self.assertNotIn('Exported on', contents)
            for page in pdf:
                self.assertEqual((page.rect.width, page.rect.height), pymupdf.paper_size('a4'))
                student_name = max(page.search_for('s1 Fixture'), key=lambda rect: rect.y0)
                intern_label, = page.search_for('Intern Signature')
                supervisor_label, = page.search_for('Director / Company Supervisor')
                self.assertLess(student_name.y1, intern_label.y0)
                self.assertAlmostEqual(intern_label.y0, supervisor_label.y0, places=2)
                export_date, = page.search_for(f'{datetime.now(LOCAL):%d %B %Y}')
                self.assertLess(intern_label.y1, export_date.y0)
                self.assertLess(export_date.x0, 40)
                self.assertGreater(export_date.y0, page.rect.height - 35)
                for label in (intern_label, supervisor_label):
                    center = (label.x0 + label.x1) / 2
                    blank = pymupdf.Rect(center - 100, label.y0 - 22, center + 100, label.y0 - 2)
                    self.assertEqual(page.get_textbox(blank).strip(), '')
            self.assertEqual(contents.count('s1 Fixture'), len(pdf))
            self.assertNotIn('hte Fixture', contents)
        self.assertEqual(self.get(query + '&student_id=s2').status_code, 403)
        self.f.as_user('c1', UserRole.COORDINATOR)
        assigned = self.get(query + '&student_id=s1')
        self.assertEqual(assigned.status_code, 200)
        with pymupdf.open(stream=assigned.content, filetype='pdf') as pdf:
            self.assertEqual('\n'.join(page.get_text() for page in pdf), contents)
        self.assertEqual(self.get(query + '&student_id=s2').status_code, 404)


    def test_pdf_marks_calendar_exceptions_even_in_approved_only_export(self):
        from datetime import timedelta
        from app.models.internship_reminder import (
            AttendanceAbsenceRequest, AttendanceReminderSchedule, AttendanceScheduleException, CompanyAttendanceHoliday,
        )

        deployment = self.f.deployment
        first = (self.f.start.replace(day=1) - timedelta(days=1)).replace(day=1)
        start = first + timedelta(days=(-first.weekday()) % 7)
        deployment.deployment_date = start
        self.db.add(AttendanceReminderSchedule(deployment_id=deployment.id, workdays=[0, 1, 2, 3, 4],
                                               clock_in_at=time(8), clock_out_at=time(17)))
        self.db.flush()
        self.db.add(CompanyAttendanceHoliday(company_id=deployment.company_id, workday=start))
        self.db.add(AttendanceAbsenceRequest(id='export-leave', deployment_id=deployment.id,
                                             workday=start + timedelta(days=1), kind='planned',
                                             reason='Private test reason', status='approved'))
        self.db.add(AttendanceScheduleException(deployment_id=deployment.id, workday=start + timedelta(days=2),
                                               kind='shift_change', clock_in_at=time(9), clock_out_at=time(18)))
        late = self.db.get(DTR, 'time0')
        late.date = datetime.combine(start + timedelta(days=2), time())
        late.time_in = time(9, 5)
        on_time = self.db.get(DTR, 'time1')
        on_time.date = datetime.combine(start + timedelta(days=3), time())
        on_time.time_in = time(8)
        self.db.commit()
        response = self.get('?format=pdf&approved_only=true')
        self.assertEqual(response.status_code, 200)
        with pymupdf.open(stream=response.content, filetype='pdf') as pdf:
            rendered = chr(10).join(page.get_text() for page in pdf)
            spans = [span for page in pdf for block in page.get_text('dict')['blocks']
                     for line in block.get('lines', []) for span in line['spans']]
        for remark in ('Holiday', 'On leave', 'Shift changed'):
            self.assertIn(remark, rendered)
        self.assertNotIn('Rest day', rendered)
        self.assertNotIn('Private test reason', rendered)
        for offset, mark in enumerate(('M', 'T', 'W', 'Th', 'F', 'Sa', 'Su')):
            self.assertIn(f"{(start + timedelta(days=offset)).day} ({mark})", rendered)
        colors = {span['text']: span['color'] for span in spans if span['text'] in ('9:05 AM', '8:00 AM')}
        self.assertGreater(colors['9:05 AM'] >> 16, (colors['9:05 AM'] >> 8) & 255)
        self.assertLess(colors['8:00 AM'] >> 16, (colors['8:00 AM'] >> 8) & 255)
