import csv
from io import BytesIO, StringIO
from datetime import date
import unittest

import pymupdf as fitz
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.v1.endpoints.companies import router
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.company import Company
from app.models.user import User, UserRole
from app.services.company_import import HEADERS, read_company_file


COMPANY = ('Sample Partner', 'Technology', 'USTP System', 'Internship', 'CDO', 'July 9, 2025', '2025',
           'Open Contract', 'Alex Cruz, alex@example.com, 09171234567')


def csv_file(*rows):
    out = StringIO()
    csv.writer(out).writerows(rows)
    return out.getvalue().encode()


def sample_pdf(scanned=False):
    with fitz.open() as document:
        page = document.new_page(width=1350, height=500)
        widths = [175, 145, 130, 165, 90, 140, 136, 155, 150]
        x = 25
        for width, header, value in zip(widths, HEADERS, COMPANY):
            for top, text in [(45, header), (92, value if header != HEADERS[-1] else 'Alex Cruz')]:
                cell = fitz.Rect(x, top, x + width, top + 47)
                page.draw_rect(cell, color=(0, 0, 0), width=1)
                page.insert_text((x+7, top+25), text, fontsize=12)
            x += width
        if scanned:
            with fitz.open() as image_document:
                photo = image_document.new_page(width=page.rect.width, height=page.rect.height)
                photo.insert_image(photo.rect, pixmap=page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5)))
                return image_document.tobytes()
        return document.tobytes()


class CompanyImportTests(unittest.TestCase):
    def setUp(self):
        engine = create_engine('sqlite://', connect_args={'check_same_thread': False}, poolclass=StaticPool)
        self.addCleanup(engine.dispose)
        Company.__table__.create(engine)
        self.db = Session(engine)
        self.addCleanup(self.db.close)
        self.db.add(Company(name='Existing Partner'))
        self.db.commit()
        app = FastAPI()
        app.include_router(router, prefix='/companies')
        app.dependency_overrides[get_db] = lambda: self.db
        self.role = UserRole.CAREER_CENTER
        app.dependency_overrides[get_current_user] = lambda: User(role=self.role)
        self.client = self.enterContext(TestClient(app))

    def preview(self, data, filename='companies.csv'):
        return self.client.post('/companies/imports/preview', files={'file': (filename, data)})

    def test_csv_preview_then_save_never_activates_intake_or_guesses_expiration(self):
        input_file = csv_file(('#', *HEADERS), ('', 'A'), ('1', *COMPANY),
            ('2', ' existing  partner ', *COMPANY[1:]))
        response = self.preview(input_file)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        rows = response.json()['rows']
        self.assertEqual([row['status'] for row in rows], ['review','existing'])
        self.assertEqual(self.db.query(Company).count(), 1)
        selected = [{key: row[key] for key in ('row', 'cells', 'reviewed')} for row in rows]
        self.assertEqual(self.client.post('/companies/imports', json={'items': selected}).status_code, 422)
        for row in selected:
            row['reviewed'] = True
        response = self.client.post('/companies/imports', json={'items': selected})
        self.assertEqual(response.json(), {'created': 1, 'skipped': [4]})
        company = self.db.query(Company).filter_by(name=COMPANY[0]).one()
        self.assertEqual(company.moa_notarized_at, date(2025,7,9))
        self.assertEqual(company.moa_notarized_year, 2025)
        self.assertEqual(company.description, 'Imported MOA effectivity: Open Contract')
        self.assertEqual(company.contact_person, 'Alex Cruz')
        self.assertEqual(company.contact_email, 'alex@example.com')
        self.assertEqual(company.contact_phone, '09171234567')
        self.assertIsNone(company.moa_expires_at)
        self.assertFalse(company.is_moa_signed)
        reply = self.client.post('/companies/imports', json={'items': selected})
        self.assertEqual(reply.json(), {'created': 0, 'skipped': [3, 4]})

    def test_xlsx_and_selectable_pdf(self):
        book = Workbook()
        book.active.append(['Company directory'])
        book.active.append(HEADERS)
        book.active.append([*COMPANY[:5], date(2025,7,9), 2025, 3, 'Alex Cruz'])
        stream = BytesIO()
        book.save(stream)
        book.close()
        self.assertEqual(self.preview(stream.getvalue(), 'directory.xlsx').json()['rows'][0]['cells'][5], '2025-07-09')
        response = self.preview(sample_pdf(), 'directory.pdf')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertFalse(response.json()['used_ocr'])
        self.assertEqual(response.json()['rows'][0]['cells'][0], 'Sample Partner')

    def test_date_conflict_and_roles(self):
        rows = [HEADERS, (*COMPANY[:6], '2026', *COMPANY[7:])]
        preview = self.preview(csv_file(*rows)).json()['rows'][0]
        self.assertEqual(preview['status'], 'invalid')
        selected = {'items': [{'row': preview['row'], 'cells': preview['cells'], 'reviewed': True}]}
        self.assertEqual(self.client.post('/companies/imports', json=selected).status_code, 422)
        self.assertEqual(self.db.query(Company).count(), 1)
        self.role = UserRole.STUDENT
        self.assertEqual(self.preview(csv_file(*rows)).status_code, 403)
        self.assertEqual(self.client.post('/companies/imports', json=selected).status_code, 403)

    def test_unsupported_or_unstructured_input(self):
        self.assertEqual(self.preview(b'Company\r\nNorthline', 'companies.mhtml').status_code, 415)
        self.assertEqual(self.preview(b'Company\r\nNorthline').status_code, 422)
        self.assertEqual(self.preview(b'not a PDF', 'bad.pdf').status_code, 422)
