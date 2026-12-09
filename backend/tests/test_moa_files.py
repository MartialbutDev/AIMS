import asyncio
import unittest
from datetime import datetime

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

import test_direct_placements as fixtures
from app.api.v1 import router
from app.api.v1.endpoints.companies import delete_company
from app.models.company import Company
from app.models.moa_file import MoaFile
from app.models.user import UserRole
from app.schemas.company import CompanyResponse


class MoaVisibilityTests(unittest.TestCase):
    def test_company_directory_does_not_expose_moa_files(self):
        app = FastAPI()
        app.include_router(router, prefix="/api/v1")
        url = "/api/v1/companies/partner/moa-files"
        with TestClient(app) as client:
            self.assertEqual(client.get(url).status_code, 404)
            self.assertEqual(client.post(url).status_code, 404)
            self.assertEqual(client.get(f"{url}/existing-file").status_code, 404)

    def test_status_requires_both_signature_and_notarization(self):
        for signed, notarized, expected in [
            (True, True, True),
            (True, False, False),
            (True, None, False),
            (False, True, False),
        ]:
            with self.subTest(signed=signed, notarized=notarized):
                company = Company(
                    id="partner",
                    name="Partner",
                    is_active=True,
                    is_moa_signed=signed,
                    moa_notarized=notarized,
                    created_at=datetime(2026, 1, 1),
                )
                response = CompanyResponse.model_validate(company)
                self.assertIs(response.moa_signed_and_notarized, expected)

    def test_retained_files_prevent_company_deletion(self):
        fixture = fixtures.DirectPlacementTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        fixture.as_user("career", UserRole.CAREER_CENTER)
        fixture.actor.is_active = True
        fixture.db.add(MoaFile(
            id="existing-file",
            company_id="partner",
            filename="signed.pdf",
            storage_name="existing-file.pdf",
            sha256="0" * 64,
            size=100,
            uploaded_by=fixture.actor.id,
            uploaded_at=datetime(2026, 1, 1),
            note="Previously retained agreement",
        ))
        fixture.db.commit()
        with self.assertRaises(HTTPException) as raised:
            asyncio.run(delete_company("partner", fixture.db, fixture.actor))
        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("MOA", raised.exception.detail)
