"""Recovery tests for interrupted file writes and responses lost after commit."""
from datetime import datetime
from io import BytesIO
from pathlib import Path
from uuid import uuid4
from unittest import TestCase
from unittest.mock import patch

import pymupdf
from PIL import Image

from app.api.v1.endpoints import coordinator, coordinator_reminders, journals
from app.core import file_storage
from app.models.document import Document, DocumentType
from app.models.dtr import DTR
from app.models.journal import Journal, JournalStatus
from app.models.notification import Notification
from app.models.submission_receipt import SubmissionReceipt
from app.routers import documents
from app.services import attendance_review, ocr_service
import test_company_attendance as attendance_fixtures


def journal_pdf(*, scanned=False, password_protected=False):
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        if scanned:
            image = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 8, 8), False)
            image.clear_with(180)
            page.insert_image(page.rect, pixmap=image)
        else:
            page.insert_text((40, 60), "Synthetic weekly journal")
        if password_protected:
            return pdf.tobytes(
                encryption=pymupdf.PDF_ENCRYPT_AES_256,
                owner_pw="fixture-owner", user_pw="fixture-reader",
            )
        return pdf.tobytes()


class SubmissionRecoveryTests(TestCase):
    def setUp(self):
        self.fixture = attendance_fixtures.CompanyAttendanceTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.db, self.client = self.fixture.db, self.fixture.client
        self.root = Path(self.fixture.temp.name)
        self.client.app.include_router(journals.router, prefix="/journals")
        self.client.app.include_router(documents.documents_router)
        self.enterContext(patch.object(journals, "get_current_academic_term", return_value=("2026-2027", "1")))
        self.enterContext(patch.object(ocr_service, "UPLOAD_DIR", self.root / "uploads"))
        self.journal_notification = self.enterContext(patch.object(journals, "_fire_journal_notification"))

    def submit_journal(self, key, *, attachment=None, submit=True):
        if attachment is None:
            attachment = ("journal.pdf", journal_pdf())
        return self.client.post(
            "/journals/",
            data={"week": "1", "title": "Synthetic journal", "submit": str(submit).lower()},
            files={"file": attachment},
            headers={"Idempotency-Key": key},
        )

    def test_coordinator_reviews_a_partial_week_and_student_can_complete_it(self):
        self.client.app.include_router(coordinator.router, prefix="/coordinator")
        self.client.app.include_router(coordinator_reminders.router, prefix="/coordinator")
        self.enterContext(patch.object(coordinator_reminders, "get_current_academic_term", return_value=("2026-2027", "1")))
        ids = []
        for _ in range(3):
            submission = self.submit_journal(str(uuid4()))
            self.assertEqual(submission.status_code, 201, submission.text)
            ids.append(submission.json()["id"])

        contract_pdf = journal_pdf()
        (self.root / "contract.pdf").write_bytes(contract_pdf)
        self.db.add(Document(id="contract", uploaded_by="s1", type=DocumentType.INTERNSHIP_CONTRACT,
                             academic_year="2026-2027", semester="1", file_path="contract.pdf",
                             original_filename="contract.pdf", verification_status="verified"))
        self.db.commit()
        contract_path = "/coordinator/students/s1/documents/contract/file"
        journal_path = f"/coordinator/students/s1/journals/{ids[0]}/file"
        review_path = "/coordinator/journal-review/s1/weeks/1"
        self.fixture.as_user("c2")
        self.assertEqual(self.client.get("/coordinator/journal-review?review=unchecked").json()["items"], [])
        self.assertEqual(self.client.put(review_path, json={"journal_ids": ids}).status_code, 404)
        self.assertEqual(self.client.get(contract_path).status_code, 404)
        self.assertEqual(self.client.get(journal_path).status_code, 404)
        self.fixture.as_user("c1")
        self.assertEqual(self.client.get(contract_path).content, contract_pdf)
        journal_preview = self.client.get(journal_path)
        self.assertEqual(journal_preview.status_code, 200)
        self.assertTrue(journal_preview.content.startswith(b"%PDF-"))
        queue = self.client.get("/coordinator/journal-review?review=unchecked&search=s1%20Fixture")
        self.assertEqual(queue.status_code, 200, queue.text)
        self.assertEqual([(item["id"], item["unchecked"]) for item in queue.json()["items"]], [("s1", 3)])
        self.assertEqual(self.client.put(review_path, json={"journal_ids": ids[:2]}).status_code, 409)
        self.db.expire_all()
        self.assertTrue(all(self.db.get(Journal, entry).status == JournalStatus.SUBMITTED for entry in ids))

        result = self.client.put(review_path, json={"journal_ids": ids})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json(), {"approved": 3})
        self.db.expire_all()
        self.assertTrue(all(self.db.get(Journal, entry).status == JournalStatus.APPROVED for entry in ids))
        self.assertEqual(self.client.get("/coordinator/journal-review?review=unchecked").json()["items"], [])
        self.assertEqual(self.client.get("/coordinator/journal-review?review=checked").json()["items"][0]["checked"], 3)
        reminder = self.client.post("/coordinator/students/s1/reminders", json={
            "category": "journals", "reason": "missing", "title": "Week 1 journal reminder",
            "message": "Please submit 2 more journal entries for Week 1.",
        })
        self.assertEqual(reminder.status_code, 200, reminder.text)
        self.assertEqual(self.db.get(Notification, reminder.json()["id"]).user_id, "s1")

        self.fixture.as_user("s1")
        for _ in range(2):
            self.assertEqual(self.submit_journal(str(uuid4())).status_code, 201)
        self.assertEqual(self.submit_journal(str(uuid4())).status_code, 409)
        self.assertEqual(self.db.query(Journal).count(), 5)
        self.assertEqual(len(list((self.root / "journal_uploads").glob("*.pdf"))), 5)

    def test_journal_accepts_jpeg_and_png_scans_and_serves_pdf(self):
        for extension, format_name in (("jpeg", "JPEG"), ("png", "PNG")):
            with self.subTest(extension=extension):
                with BytesIO() as buffer, Image.new("RGB", (500, 800), "white") as image:
                    image.save(buffer, format_name)
                    result = self.submit_journal(str(uuid4()), attachment=(f"journal.{extension}", buffer.getvalue()))
                self.assertEqual(result.status_code, 201, result.text)
                download = self.client.get("/journals/" + result.json()["id"] + "/file")
                self.assertEqual(download.status_code, 200, download.text)
                with pymupdf.open(stream=download.content, filetype="pdf") as pdf:
                    self.assertEqual(len(pdf), 1)
                    self.assertTrue(pdf[0].get_images())

    def test_journal_rejects_mislabeled_corrupt_and_locked_files(self):
        for label, attachment, detail in (
            ("invalid image", ("photo.png", b"image bytes"), "Choose a readable JPG or PNG"),
            ("image renamed to PDF", ("journal.pdf", b"\x89PNG\r\n\x1a\n"), "Only valid PDF"),
            ("empty file", ("journal.pdf", b""), "Only valid PDF"),
            ("corrupt PDF", ("journal.pdf", b"%PDF-1.4\nBroken PDF"), "could not be opened"),
            ("locked PDF", ("journal.pdf", journal_pdf(password_protected=True)), "without password"),
        ):
            with self.subTest(label=label):
                result = self.submit_journal(str(uuid4()), attachment=attachment)
                self.assertEqual(result.status_code, 400, result.text)
                self.assertIn(detail, result.json()["detail"])
        self.assertEqual(self.db.query(Journal).count(), 0)
        self.assertEqual(self.db.query(SubmissionReceipt).count(), 0)
        self.assertEqual(list((self.root / "journal_uploads").glob("*")), [])
        self.journal_notification.assert_not_called()

    def test_invalid_draft_replacement_keeps_original_and_valid_scan_replaces_it(self):
        first_pdf = journal_pdf()
        draft = self.submit_journal(
            str(uuid4()), attachment=("journal.pdf", first_pdf), submit=False,
        )
        self.assertEqual(draft.status_code, 201, draft.text)
        path = "/journals/" + draft.json()["id"] + "/file"
        original_path = self.root / draft.json()["file_path"]

        rejected = self.client.put(path, files={"file": ("journal.pdf", b"%PDF-1.4\nBroken")})
        self.assertEqual(rejected.status_code, 400, rejected.text)
        self.assertEqual(self.client.get(path).content, first_pdf)
        self.assertEqual(list(original_path.parent.iterdir()), [original_path])

        scan = journal_pdf(scanned=True)
        with pymupdf.open(stream=scan, filetype="pdf") as pdf:
            self.assertEqual(pdf[0].get_text().strip(), "")
        replaced = self.client.put(path, files={"file": ("scan.pdf", scan)})
        self.assertEqual(replaced.status_code, 200, replaced.text)
        self.assertEqual(self.client.get(path).content, scan)
        self.assertFalse(original_path.exists())
        self.assertEqual(len(list(original_path.parent.iterdir())), 1)

    def test_interrupted_storage_write_leaves_no_file_or_receipt_then_retries(self):
        key = str(uuid4())

        def write_then_fail(path, mode="r", *args, **kwargs):
            stream = orig_open(path, mode, *args, **kwargs)
            if mode != "xb":
                return stream
            stream.close()
            raise OSError("Synthetic write failure")

        orig_open = Path.open
        with patch.object(Path, "open", new=write_then_fail):
            error = self.submit_journal(key)
        self.assertEqual(error.status_code, 503, error.text)
        self.assertEqual(error.json()["detail"], file_storage.STORAGE_UNAVAILABLE)
        self.assertEqual(list(self.root.rglob("*.part")), [])
        self.assertEqual(list(self.root.rglob("*.pdf")), [])
        self.assertEqual(self.db.query(Journal).count(), 0)
        self.assertEqual(self.db.query(SubmissionReceipt).count(), 0)
        self.assertEqual(self.submit_journal(key).status_code, 201)

    def test_journal_lost_confirmation_replays_original_result(self):
        key = str(uuid4())
        first = self.submit_journal(key)
        self.assertEqual(first.status_code, 201, first.text)
        replay = self.submit_journal(key)
        self.assertEqual(replay.status_code, 201, replay.text)
        self.assertEqual(first.json(), replay.json())
        self.assertEqual(self.db.query(Journal).count(), 1)
        self.assertEqual(len(list(self.root.rglob("*.pdf"))), 1)
        self.journal_notification.assert_called_once()

    def test_storage_root_outage_and_missing_file_are_distinct(self):
        saved = self.submit_journal(str(uuid4()))
        self.assertEqual(saved.status_code, 201, saved.text)
        path = "/journals/" + saved.json()["id"] + "/file"
        self.assertEqual(self.client.get(path).status_code, 200)
        unavailable = self.root / "storage-blocker"
        unavailable.write_bytes(b"fixture")
        with patch.object(file_storage.settings, "ASSET_DIR", str(unavailable)):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 503, response.text)
            self.assertEqual(response.json()["detail"], file_storage.STORAGE_UNAVAILABLE)
        (self.root / saved.json()["file_path"]).unlink()
        self.assertEqual(self.client.get(path).status_code, 404)

    def test_document_retry_does_not_repeat_ocr_or_create_second_version(self):
        before = self.db.query(Document).count()
        key = str(uuid4())
        inspection = {
            "text": "Synthetic resume",
            "ocr_error": None,
            "identification": {"status": "matched", "detected_type": "resume", "candidates": ["resume"], "message": "Fixture"},
            "full_content_checked": True,
        }
        with patch("app.services.document_service.inspect_upload", return_value=inspection) as ocr:
            def send():
                return self.client.post(
                    "/documents/upload", files={"file": ("resume.pdf", b"fixture")},
                    data={"document_type": "resume"}, headers={"Idempotency-Key": key},
                )
            first, replay = send(), send()
        self.assertEqual(first.status_code, 200, first.text)
        self.assertEqual(replay.status_code, 200, replay.text)
        self.assertEqual(first.json(), replay.json())
        self.assertEqual(self.db.query(Document).count(), before + 1)
        self.assertEqual(len(list(self.root.rglob("*.pdf"))), 1)
        ocr.assert_called_once()

    def test_dtr_replay_returns_committed_clock_times_and_avoids_duplicate_photos(self):
        payload = self.fixture.fields(self.fixture.ticket())
        payload.pop("time_out")
        headers = {"Idempotency-Key": str(uuid4())}
        first = self.client.post("/dtr/", headers=headers, data=payload, files={"image_in": self.fixture.photo()})
        self.assertEqual(first.status_code, 201, first.text)
        payload["capture_token"] = "expired"
        second = self.client.post("/dtr/", headers=headers, data=payload, files={"image_in": self.fixture.photo()})
        self.assertEqual(first.json(), second.json())

        identifier = first.json()["id"]
        path = f"/dtr/{identifier}/time-out"
        payload = self.fixture.fields(self.fixture.ticket("out", identifier))
        headers = {"Idempotency-Key": str(uuid4())}
        with patch.object(attendance_review, "local_now", return_value=datetime(2026, 11, 9, 17)):
            first_out = self.client.post(path, headers=headers, data=payload, files={"image_out": self.fixture.photo("blue")})
        self.assertEqual(first_out.status_code, 200, first_out.text)
        replay = self.client.post(path, headers=headers, data=payload, files={"image_out": self.fixture.photo("blue")})
        self.assertEqual(first_out.json(), replay.json())
        self.assertEqual(self.db.query(DTR).count(), 1)
        self.assertEqual(len(list(self.root.rglob("*.jpg"))), 2)
