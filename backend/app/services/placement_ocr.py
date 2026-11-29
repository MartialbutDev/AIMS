"""Advisory text comparison for the exact signed PDF under review."""
import re
import unicodedata
from threading import BoundedSemaphore

from fastapi import HTTPException

from app.core.file_storage import stored_file
from app.services.ocr_service import OCRService

# Avoid tying up the request pool when several previews open at once.
_preview_ocr_slot = BoundedSemaphore(1)


def normalized_words(text):
    normalized = unicodedata.normalize("NFKD", text.casefold())
    clean = "".join(char for char in normalized if not unicodedata.combining(char))
    return " ".join(re.findall(r"[^\W_]+", clean))


def compare_text(text, company, student_numbers):
    words = normalized_words(text)
    if len(words) < 40:
        return {"status": "inconclusive"}

    company_words = normalized_words(company or "")
    numbers = {str(value).strip() for value in student_numbers}
    if not company_words or not numbers or any(not re.fullmatch(r"[0-9]{8,50}", value) for value in numbers):
        return {"status": "inconclusive"}

    issues = []
    if f" {company_words} " not in f" {words} ":
        issues.append("company_not_matched")
    for number in numbers:
        pattern = r"(?<![0-9])" + r"[ \t-]*".join(number) + r"(?![0-9])"
        if not re.search(pattern, text):
            issues.append("student_numbers_not_matched")
            break
    return {"status": "possible_mismatch", "issues": issues} if issues else {"status": "matched"}


def check_signed_pdf(relative, company, student_numbers):
    if not _preview_ocr_slot.acquire(blocking=False):
        return {"status": "inconclusive"}
    try:
        path = stored_file(relative, "uploads/placement_letters")
        text = OCRService.extract_text_from_pdf(str(path))
        return compare_text(text, company, student_numbers)
    except HTTPException:
        # A long, unreadable or temporarily unavailable scan can still be reviewed manually.
        return {"status": "inconclusive"}
    finally:
        _preview_ocr_slot.release()
