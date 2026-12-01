"""Orientation automatic verification follows Admin's active academic year."""
from pathlib import Path
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from app.core.config import settings
from app.services.onboarding_validation import validate_orientation
from app.services import academic_requirements
import test_academic_requirements as policy_fixtures

STUDENT = SimpleNamespace(first_name='Alex', last_name='Rivera')


def certificate(year='AY 2026-2027', semester=''):
    return ('USTP\nCERTIFICATE OF PARTICIPATION\nAlex M. Rivera participated in '
            f'Internship Orientation {year} {semester}.')


class OrientationYearTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(settings, 'CURRENT_ACADEMIC_YEAR', '2026-2027'))
        self.enterContext(patch.object(settings, 'CURRENT_SEMESTER', '2'))

    def test_current_year_allows_automatic_verification(self):
        for year in ('AY 2026-2027', 'AY 2026 - 2027', 'AY 2026\u20132027'):
            with self.subTest(year=year):
                result = validate_orientation(certificate(year), STUDENT)
                self.assertEqual(result['automatic_result'], 'matched', result)
                self.assertTrue(result['checks']['academic_year_matches'])
                self.assertEqual(result['details']['expected_academic_year'], '2026-2027')

    def test_missing_year_requires_review(self):
        result = validate_orientation(certificate(''), STUDENT)
        self.assertEqual(result['automatic_result'], 'needs_review', result)
        self.assertIsNone(result['checks']['academic_year_matches'])
        self.assertTrue(any('missing or unreadable' in r for r in result['reasons']))

    def test_previous_and_future_years_require_review(self):
        for year in ('2025-2026', '2027-2028'):
            with self.subTest(year=year):
                result = validate_orientation(certificate('AY ' + year), STUDENT)
                self.assertEqual(result['automatic_result'], 'needs_review', result)
                self.assertIsNone(result['checks']['academic_year_matches'])
                self.assertTrue(any('differs from active AY 2026-2027' in r for r in result['reasons']))

    def test_conflicting_years_cannot_auto_verify(self):
        result = validate_orientation(certificate() + '\nPrevious event AY 2025-2026', STUDENT)
        self.assertEqual(result['automatic_result'], 'needs_review', result)
        self.assertEqual(result['details']['detected_academic_years'], ['2025-2026', '2026-2027'])

    def test_orientation_does_not_require_matching_semester(self):
        result = validate_orientation(certificate(semester='1st Semester'), STUDENT)
        self.assertEqual(result['automatic_result'], 'matched', result)
        self.assertNotIn('semester_matches', result['checks'])

    def test_identity_institution_and_event_checks_remain_enforced(self):
        for old, new in [('Alex M. Rivera', 'Other Person'), ('USTP', 'Other University'),
                         ('Internship Orientation', 'Leadership Workshop')]:
            with self.subTest(field=old):
                result = validate_orientation(certificate('AY 2025-2026').replace(old, new), STUDENT)
                self.assertEqual(result['automatic_result'], 'mismatch', result)

    def test_active_admin_year_overrides_environment_default(self):
        fixture = policy_fixtures.AcademicRequirementsTests()
        fixture.setUp()
        self.addCleanup(fixture.tearDown)
        response = fixture.save()
        self.assertEqual(response.status_code, 200, response.text)
        token = academic_requirements._snapshot.set(academic_requirements.load(fixture.db))
        try:
            current = validate_orientation(certificate('AY 2027-2028'), STUDENT)
            old = validate_orientation(certificate('AY 2026-2027'), STUDENT)
            self.assertEqual(current['automatic_result'], 'matched', current)
            self.assertEqual(current['details']['expected_academic_year'], '2027-2028')
            self.assertEqual(old['automatic_result'], 'needs_review', old)
        finally:
            academic_requirements._snapshot.reset(token)


if __name__ == '__main__':
    unittest.main()
