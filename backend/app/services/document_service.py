
# backend/app/services/document_service.py

"""
AIMS Hybrid Automated Document Validation.

Workflow:
1. Save uploaded document
2. Extract OCR text
3. Apply document-specific rule validation
4. Check registered student name
5. Automatically verify eligible documents that pass
6. Send other documents for coordinator review
7. Save results and notify student

Does not modify COR / Orientation onboarding.
"""

import os
import re
import uuid
import logging
from datetime import datetime, timezone

from sqlalchemy.orm import Session, object_session
from fastapi import UploadFile, HTTPException

from app.models.document import Document, DocumentType, normalize_document_filename
from app.models.document_review import DocumentReview
from app.models.user import User
from app.services.ocr_service import OCRService
from app.services.document_identification import inspect_upload
from app.services.notification_service import NotificationService
from app.services.submission_recovery import Submission
from app.services.document_version_service import awaiting_review
from app.services.student_document_access import require_student_upload_type
from app.services.student_document_feedback import INSUFFICIENT_TEXT, WRONG_OWNER_DECISION, WRONG_TYPE_DECISION, student_upload_payload
from app.core.config import settings
from app.core.assignment_access import get_current_academic_term

from app.utils.orientation_certificate import orientation_participation
from app.utils.document_keywords import (
    validate_resume,
    validate_application_letter,
    validate_endorsement_letter,
    validate_acceptance_letter,
    validate_certificate_of_completion,
    validate_generic_document,
    validate_waiver,
    validate_medical_certificate,
    validate_internship_plan,
    validate_insurance,
    REJECT_THRESHOLD,
    VERIFY_THRESHOLD,
)

logger = logging.getLogger(__name__)


# ============================================================
# NAME MATCHING HELPERS
# ============================================================

def _edit_distance_one(a: str, b: str) -> bool:
    """Return True if two strings differ by at most one edit."""
    if a == b:
        return True

    if abs(len(a) - len(b)) > 1:
        return False

    if len(a) == len(b):
        return sum(x != y for x, y in zip(a, b)) <= 1

    longer, shorter = (
        (a, b) if len(a) > len(b) else (b, a)
    )

    i = j = errors = 0

    while i < len(longer) and j < len(shorter):
        if longer[i] == shorter[j]:
            i += 1
            j += 1
            continue

        errors += 1
        if errors > 1:
            return False

        i += 1

    return errors + len(longer) - i <= 1


def _name_tokens(value: str) -> list[str]:
    return [
        token
        for token in re.findall(
            r"[A-Z]+",
            (value or "").upper(),
        )
        if len(token) >= 2
    ]


def _name_in_context(
    text: str,
    first: list[str],
    last: list[str],
    middle: list[str],
) -> bool:
    """Find nearby ordered full-name tokens."""
    words = re.findall(r"[A-Z]+", (text or "").upper())

    if not first or not last:
        return False

    patterns = [
        first + last,
        first + middle + last,
        last + first,
        last + first + middle,
    ]

    for pattern in patterns:
        for i in range(len(words) - len(pattern) + 1):
            pos = i

            for token in pattern:
                end = min(len(words), pos + 3)

                try:
                    pos = words.index(token, pos, end) + 1
                except ValueError:
                    break
            else:
                return True

    return False


def _fuzzy_contains(text_upper: str, word: str) -> bool:
    """Allow one OCR error for manual-review guidance only."""
    if len(word) < 4:
        return False

    tokens = re.findall(
        r"[A-Z]+",
        text_upper[:30000],
    )

    return any(
        _edit_distance_one(word, token)
        for token in tokens
        if abs(len(token) - len(word)) <= 1
    )


# ============================================================
# DOCUMENT SERVICE
# ============================================================

class DocumentService:

    AUTO_VERIFY_TYPES = {
        "resume",
        "application_letter",
        "internship_plan",
    }

    VALIDATION_FUNCTIONS = {
        "resume": validate_resume,
        "application_letter": validate_application_letter,
        "orientation": validate_generic_document,
        "waiver": validate_waiver,
        "medical_certificate": validate_medical_certificate,
        "internship_plan": validate_internship_plan,
        "internship_contract": validate_generic_document,
        "internship_plan_contract": validate_generic_document,
        "insurance": validate_insurance,
        "endorsement_letter": validate_endorsement_letter,
        "acceptance_letter": validate_acceptance_letter,
        "certificate_of_completion": validate_certificate_of_completion,
        "requirements": validate_generic_document,
        "document": validate_generic_document,
        "transcript": validate_generic_document,
        "user_id": validate_generic_document,
    }

    _TYPE_ALIASES = {
        "resume": "RESUME",
        "application_letter": "APPLICATION_LETTER",
        "orientation": "ORIENTATION",
        "waiver": "WAIVER",
        "medical_certificate": "MEDICAL_CERTIFICATE",
        "internship_plan": "INTERNSHIP_PLAN",
        "internship_contract": "INTERNSHIP_CONTRACT",
        "insurance": "INSURANCE",
        "endorsement_letter": "ENDORSEMENT_LETTER",
        "acceptance_letter": "ACCEPTANCE_LETTER",
        "certificate_of_completion": "CERTIFICATE_OF_COMPLETION",
        "requirements": "REQUIREMENTS",
        "document": "DOCUMENT",
        "transcript": "TRANSCRIPT",
        "user_id": "USER_ID",
    }

    _TYPE_LABELS = {
        DocumentType.RESUME: "Resume/CV",
        DocumentType.APPLICATION_LETTER: "Application Letter",
        DocumentType.ORIENTATION: "Orientation Certificate",
        DocumentType.WAIVER: "Waiver / Consent",
        DocumentType.MEDICAL_CERTIFICATE: "Medical Certificate",
        DocumentType.INTERNSHIP_PLAN: "Internship Plan",
        DocumentType.INSURANCE: "Insurance",
        DocumentType.ENDORSEMENT_LETTER: "Endorsement Letter",
        DocumentType.ACCEPTANCE_LETTER: "Acceptance Letter",
        DocumentType.CERTIFICATE_OF_COMPLETION: "Certificate of Completion",
        DocumentType.INTERNSHIP_CONTRACT: "Internship Contract",
        DocumentType.INTERNSHIP_PLAN_CONTRACT: "Internship Plan & Internship Contract",
        DocumentType.REQUIREMENTS: "Other",
        DocumentType.DOCUMENT: "Document",
        DocumentType.TRANSCRIPT: "Transcript",
        DocumentType.USER_ID: "ID Document",
    }

    # ========================================================
    # DOCUMENT TYPE
    # ========================================================

    @classmethod
    def _resolve_type(
        cls,
        document_type: str,
    ) -> DocumentType:

        key = (document_type or "").strip().lower()
        member_name = cls._TYPE_ALIASES.get(key) or key.upper()

        try:
            return DocumentType[member_name]
        except KeyError:
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported document_type: {document_type}",
            )

    # ========================================================
    # DOCUMENT-SPECIFIC VALIDATION
    # ========================================================

    @classmethod
    def verify_document(
        cls,
        document_type: str,
        extracted_text: str,
    ) -> dict:

        key = (document_type or "").strip().lower()
        validator = cls.VALIDATION_FUNCTIONS.get(key)

        if validator is None:
            return {
                "is_valid": False,
                "confidence": 0,
                "message": (
                    "Unsupported document validation type: "
                    f"{document_type}"
                ),
                "found_sections": [],
                "score": 0,
                "total_sections": 0,
                "thresholds": {
                    "reject": REJECT_THRESHOLD,
                    "verify": VERIFY_THRESHOLD,
                },
                "requires_manual_review": True,
            }

        return validator(extracted_text)

    # ========================================================
    # STUDENT NAME MATCHING
    # ========================================================

    @classmethod
    def _name_match_bonus(
        cls,
        extracted_text: str,
        first_name: str,
        last_name: str,
        middle_name: str | None = None,
    ) -> tuple[int, dict]:

        info = {
            "first_match": False,
            "last_match": False,
            "first_exact": False,
            "last_exact": False,
            "bonus": 0,
            "name_in_context": False,
            "middle_present": False,
        }

        if not extracted_text or not first_name or not last_name:
            return 0, info

        upper = extracted_text.upper()
        text_tokens = set(re.findall(r"[A-Z]+", upper))

        first_tokens = _name_tokens(first_name)
        last_tokens = _name_tokens(last_name)
        middle_tokens = _name_tokens(middle_name or "")

        if not first_tokens or not last_tokens:
            return 0, info

        info["registered_name_tokens"] = first_tokens + last_tokens
        certificate_first = re.findall(r"[A-Z]+", first_name.upper())
        certificate_middle = re.findall(r"[A-Z]+", (middle_name or "").upper())
        # Some rosters append a middle initial to the given-name field.
        if not certificate_middle and len(certificate_first) > 1 and len(certificate_first[-1]) == 1:
            certificate_middle = [certificate_first.pop()]
        info["registered_name_parts"] = (certificate_first, certificate_middle, last_tokens)

        info["middle_present"] = (
            bool(middle_tokens)
            and all(token in text_tokens for token in middle_tokens)
        )

        info["name_in_context"] = _name_in_context(
            extracted_text,
            first_tokens,
            last_tokens,
            middle_tokens,
        )

        first_exact = all(
            token in text_tokens for token in first_tokens
        )

        last_exact = all(
            token in text_tokens for token in last_tokens
        )

        first_match = first_exact or all(
            _fuzzy_contains(upper, token)
            for token in first_tokens
        )

        last_match = last_exact or all(
            _fuzzy_contains(upper, token)
            for token in last_tokens
        )

        legacy_bonus = (
            25 if first_match and last_match else 0
        )

        info.update(
            first_match=first_match,
            last_match=last_match,
            first_exact=first_exact,
            last_exact=last_exact,
            bonus=legacy_bonus,
        )

        return legacy_bonus, info

    # ========================================================
    # IDENTITY DECISION
    # ========================================================

    @staticmethod
    def _owner_candidate_decision(candidate: str | None, name_info: dict, source: str) -> dict:
        result = {"identity_status": "uncertain", "candidate_name": candidate, "identity_source": source}
        parts = name_info.get("registered_name_parts")
        if not parts or not re.fullmatch(r"[A-Za-z][A-Za-z .,'-]{3,75}", candidate or ""):
            return result

        first, middle, last = parts
        words = re.findall(r"[A-Z]+", candidate.upper())
        if not 2 <= len([word for word in words if len(word) > 1]) <= 5:
            return result
        role_words = {
            "ADMISSIONS", "APPLICANT", "CAREER", "CENTER", "COLLEGE", "COMPANY",
            "DEPARTMENT", "DESIGNER", "DEVELOPER", "DIRECTOR", "ENGINEER", "HUMAN",
            "INTERN", "MANAGER", "OFFICE", "PROFILE", "RECRUITMENT", "RESOURCES",
            "SIGNATURE", "STUDENT", "SUPERVISOR", "TEAM", "THANK", "TRAINING", "UNIVERSITY",
        }
        if role_words.intersection(words):
            return {**result, "candidate_name": None}

        allowed = [
            name for optional_middle in ([], middle, [token[0] for token in middle])
            for name in (first + optional_middle + last, last + first + optional_middle)
        ]
        if words in allowed:
            result["identity_status"] = "matched"
        elif not any(
            registered == word or (len(registered) >= 4 and _edit_distance_one(registered, word))
            for registered in first + last for word in words
        ):
            result["identity_status"] = "mismatched"
        return result

    @classmethod
    def _identity_decision(
        cls,
        extracted_text: str,
        name_info: dict,
        *,
        check_resume_heading: bool = False,
        check_application_signer: bool = False,
        resume_layout_heading: str | None = None,
        require_owner_context: bool = False,
    ) -> dict:

        registered_tokens = name_info.get("registered_name_tokens", [])
        candidate = None
        if check_resume_heading and registered_tokens:
            # Corroborate the heading with a contact email near the top so a job
            # title or section heading alone cannot trigger a rejection.
            lines = [line.strip() for line in extracted_text.splitlines() if line.strip()][:20]
            references_index = next((index for index, line in enumerate(lines) if re.fullmatch(
                r"(?:character |professional )?references?[:.]?", line, flags=re.IGNORECASE,
            )), len(lines))
            lines = lines[:references_index]
            heading = lines[0] if lines else ""
            if heading.casefold() in {"resume", "résumé", "cv", "curriculum vitae"}:
                lines = lines[1:]
                heading = lines[0] if lines else ""
            words = {word for word in _name_tokens(heading) if len(word) >= 3}
            if resume_layout_heading:
                candidate = resume_layout_heading
            elif 2 <= len(words) <= 5 and re.fullmatch(r"[A-Za-z][A-Za-z .,'-]{3,75}", heading):
                handles = re.findall(r"([A-Za-z0-9._%+-]+)@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", "\n".join(lines[1:]))
                corroborated = any(sum(word in handle.upper() for word in words) >= 2 for handle in handles)
                known_owner = handles and cls._owner_candidate_decision(
                    heading, name_info, "résumé heading",
                )["identity_status"] == "matched"
                if corroborated or known_owner:
                    candidate = heading
        elif check_application_signer and registered_tokens:
            # A printed name immediately after the closing belongs to the sender.
            # A title, office, or department line is insufficient.
            lines = [line.strip() for line in extracted_text.splitlines() if line.strip()][-18:]
            closing = r"(?:sincerely(?: yours)?|yours sincerely|(?:very )?truly yours|yours truly|respectfully(?: yours)?|yours respectfully|(?:kind|best|warm) regards)[,.]?"
            signers = [
                name for closing_line, name in zip(lines, lines[1:])
                if re.fullmatch(closing, closing_line, flags=re.IGNORECASE)
            ]
            if len(signers) == 1:
                signer = signers[0]
                if signer[0].isupper() and any(letter.isupper() for letter in signer[1:]):
                    candidate = signer

        if candidate:
            source = "résumé heading" if check_resume_heading else "letter closing"
            return cls._owner_candidate_decision(candidate, name_info, source)

        if (
            not require_owner_context
            and name_info.get("first_exact")
            and name_info.get("last_exact")
            and name_info.get("name_in_context")
        ):
            return {
                "identity_status": "matched",
                "candidate_name": None,
            }

        lines = (extracted_text or "").splitlines()[:25]

        for line in lines:
            if require_owner_context and re.fullmatch(r"(?:character |professional )?references?[:.]?", line.strip(), re.IGNORECASE):
                break
            match = re.match(
                r"^\s*(?:FULL\s+NAME|APPLICANT\s+NAME|"
                r"STUDENT\s+NAME|NAME)\s*[:：]\s*"
                r"([A-Za-z][A-Za-z .,'-]{3,75})\s*$",
                line,
                flags=re.IGNORECASE,
            )

            if not match:
                continue

            candidate = match.group(1).strip()
            if require_owner_context:
                return cls._owner_candidate_decision(candidate, name_info, "labeled name")
            words = _name_tokens(candidate)

            if not 2 <= len(words) <= 5:
                continue

            if any(len(word) < 3 for word in words):
                continue

            if (
                name_info.get("first_match")
                or name_info.get("last_match")
                or any(
                    token in words
                    for token in name_info.get(
                        "registered_name_tokens", []
                    )
                )
            ):
                continue

            return {
                "identity_status": "mismatched",
                "candidate_name": candidate,
            }

        return {
            "identity_status": "uncertain",
            "candidate_name": None,
        }

    @classmethod
    def _orientation_recipient_decision(cls, extracted_text: str, name_info: dict) -> dict:
        recipient_names = {
            re.split(
                r"\s+(?:FOR|IN RECOGNITION|HAS|ATTENDED|PARTICIPATED|COMPLETED)\b", line, maxsplit=1,
            )[0].strip()
            for line in re.findall(
                r"\b(?:PRESENTED TO|AWARDED TO|GIVEN TO|CERTIF(?:Y|IES|IED) THAT|(?:STUDENT|RECIPIENT|PARTICIPANT) NAME\s*[:：])"
                r"\s*([A-Z][A-Z .,'-]*(?:[A-Z])[^\n]*)",
                extracted_text.upper(),
            )
        }
        candidate = next(iter(recipient_names)) if len(recipient_names) == 1 else None
        return cls._owner_candidate_decision(candidate, name_info, "certificate recipient")

    # ========================================================
    # AUTOMATIC VERIFICATION ELIGIBILITY
    # ========================================================

    @classmethod
    def _can_auto_verify(
        cls,
        document_type: str,
        validation_result: dict,
        extracted_text: str,
        name_info: dict,
    ) -> bool:

        identification = validation_result.get('identification')
        if identification and identification.get("status") != "matched":
            unlabeled_resume = (
                document_type == "resume"
                and identification.get("status") == "uncertain"
                and not identification.get("candidates")
                and name_info.get("resume_layout_owner")
                and name_info.get("identity_status") == "matched"
            )
            if not unlabeled_resume:
                return False

        if document_type not in cls.AUTO_VERIFY_TYPES:
            return False

        if len((extracted_text or "").strip()) < 120:
            return False

        if not validation_result.get("is_valid", False):
            return False

        if int(validation_result.get("confidence", 0)) < VERIFY_THRESHOLD:
            return False

        if name_info.get("owner_context_required"):
            return name_info.get("identity_status") == "matched"

        if not name_info.get("first_exact", False):
            return False

        if not name_info.get("last_exact", False):
            return False

        if not name_info.get("name_in_context", False):
            return False

        return True

    # ========================================================
    # DETERMINE DOCUMENT STATUS
    # ========================================================

    @classmethod
    def _determine_status(
        cls,
        document_type: str,
        validation_result: dict,
        extracted_text: str,
        name_info: dict,
    ) -> tuple[str, str]:

        identification = validation_result.get('identification') or {}
        if identification.get('status') == 'mismatch':
            return ('rejected', identification['message'])

        if document_type == "orientation":
            if identification.get("status") != "matched" or not orientation_participation(extracted_text):
                return "rejected", WRONG_TYPE_DECISION
            identity = name_info if name_info.get("identity_source") == "certificate recipient" else cls._orientation_recipient_decision(extracted_text, name_info)
            if identity["identity_status"] == "mismatched":
                return "rejected", WRONG_OWNER_DECISION
            if identity["identity_status"] != "matched":
                return "pending", "Confirm the certificate recipient during coordinator review."
            return "verified", "Orientation certificate content and registered recipient name matched."

        if (
            document_type in cls.AUTO_VERIFY_TYPES
            and document_type != "internship_plan"
            and name_info.get("identity_status") == "mismatched"
        ):
            return (
                "rejected",
                WRONG_OWNER_DECISION,
            )

        anchors = {
            'resume': {'education', 'skills', 'personal'},
            'application_letter': {'purpose', 'internship'},
            'endorsement_letter': {'endorsement'},
            'acceptance_letter': {'acceptance', 'internship'},
            'medical_certificate': {'medical', 'provider'},
            'waiver': {'consent'},
            'internship_plan': {'plan', 'objectives', 'activities'},
            'insurance': {'insurance', 'policy'},
            'certificate_of_completion': {'certificate', 'training'},
        }
        found = set(validation_result.get('found_sections') or [])
        if (document_type in anchors and len((extracted_text or '').strip()) >= 120
            and 'found_sections' in validation_result
            and int(validation_result.get('confidence', 0)) < REJECT_THRESHOLD
            and not (anchors[document_type] & found)):
            return 'rejected', WRONG_TYPE_DECISION

        if document_type == "internship_plan" and name_info.get("identity_status") == "mismatched":
            return "pending", "Confirm the student name on the internship plan during coordinator review."

        if document_type == 'endorsement_letter':
            return ('pending', 'OCR extracts text only; it does not authenticate signatures. Coordinator content review of the endorsement letter is required before forwarding an application to the company.')

        if document_type not in cls.AUTO_VERIFY_TYPES:
            return (
                "pending",
                "Official or non-automated document type; "
                "coordinator review required.",
            )

        if cls._can_auto_verify(
            document_type,
            validation_result,
            extracted_text,
            name_info,
        ):
            return (
                "verified",
                "Automatically content-validated using OCR, "
                "document-specific rules, and exact registered "
                "student name matching.",
            )

        text_length = len((extracted_text or "").strip())

        if text_length < 120:
            reason = INSUFFICIENT_TEXT

        elif not validation_result.get("is_valid", False):
            reason = (
                "Required document content was not fully detected."
            )

        elif not (
            name_info.get("first_exact")
            and name_info.get("last_exact")
            and name_info.get("name_in_context")
        ):
            reason = (
                "Student identity could not be exactly matched."
            )

        else:
            reason = (
                "Automatic validation conditions were not satisfied."
            )

        return (
            "pending",
            reason + " Coordinator review required.",
        )

    # ========================================================
    # NOTIFICATIONS
    # ========================================================

    @classmethod
    def _fire_document_notification(
        cls,
        db: Session,
        user_id: str,
        document_id: str,
        status: str,
        doc_type_enum: DocumentType,
    ) -> None:

        try:
            type_label = cls._TYPE_LABELS.get(
                doc_type_enum,
                "Document",
            )

            NotificationService.create_document_notification(
                db=db,
                user_id=user_id,
                document_id=document_id,
                status=status,
                doc_type=type_label,
            )

        except Exception:
            logger.exception(
                "Failed to create document notification"
            )
            db.rollback()

    # ========================================================
    # SERIALIZATION
    # ========================================================

    @classmethod
    def _serialize_document(
        cls,
        document: Document,
        version: dict | None = None,
    ) -> dict:

        type_value = (
            document.type.value
            if hasattr(document.type, "value")
            else str(document.type)
        )

        if version is None:
            from app.services.document_version_service import annotate
            session = object_session(document)
            version = annotate(session, [document]).get(document.id, {}) if session else {}
        return {
            **version,
            "reviewed_by": document.reviewed_by,
            "reviewed_at": document.reviewed_at,
            "review_notes": document.review_notes,
            "id": document.id,
            "type": type_value,
            "description": document.description,
            "original_filename": document.display_filename,
            "file_path": document.file_path,
            "academic_year": document.academic_year,
            "semester": document.semester,
            "verification_status": document.verification_status,
            "extracted_text": document.extracted_text,
            "validation_confidence": document.validation_confidence,
            "validation_message": document.validation_message,
            "created_at": (
                document.created_at.isoformat()
                if document.created_at
                else None
            ),
            "updated_at": (
                document.updated_at.isoformat()
                if document.updated_at
                else None
            ),
        }

    # ========================================================
    # UPLOAD DOCUMENT
    # ========================================================

    @classmethod
    def upload_document(
        cls,
        db: Session,
        file: UploadFile,
        document_type: str,
        description: str,
        uploaded_by: str,
        submission: Submission | None = None,
    ) -> dict:

        saved_path = None
        commit_started = False

        try:
            # --------------------------------------------
            # STEP 1: VALIDATE TYPE AND SAVE FILE
            # --------------------------------------------

            doc_type_enum = cls._resolve_type(document_type)
            if doc_type_enum == DocumentType.INSURANCE:
                raise HTTPException(422, "AIMS no longer accepts Insurance documents.")
            type_key = doc_type_enum.value

            original_filename = normalize_document_filename(file.filename)

            if doc_type_enum == DocumentType.INTERNSHIP_PLAN_CONTRACT and not (
                original_filename and original_filename.lower().endswith('.pdf')
            ):
                raise HTTPException(422, "Upload the signed Internship Plan & Internship Contract as one PDF.")

            # Use the same student lock as idempotent submissions, including clients that omit a key.
            db.query(User.id).filter(User.id == uploaded_by).with_for_update().one()
            academic_year, semester = get_current_academic_term(db)
            require_student_upload_type(db, uploaded_by, academic_year, semester, doc_type_enum)
            if awaiting_review(db, uploaded_by, academic_year, semester).filter(Document.type == doc_type_enum).first():
                raise HTTPException(409, 'Your document is awaiting review. You can upload a new copy if it’s returned.')

            relative_path, file_type = (
                OCRService.save_file(file)
            )

            saved_path = os.path.join(
                settings.ASSET_DIR,
                relative_path,
            )

            # --------------------------------------------
            # STEP 2: OCR EXTRACTION
            # --------------------------------------------

            inspection = inspect_upload(saved_path, file_type, type_key)
            extracted_text = inspection['text']
            ocr_error = inspection['ocr_error']
            if type_key in {"orientation", "internship_plan_contract"} and ocr_error:
                raise HTTPException(503, "Text recognition was unavailable. Please retry this upload.")

            # --------------------------------------------
            # STEP 3: RULE-BASED VALIDATION
            # --------------------------------------------

            validation_result = (
                {'is_valid': False, 'confidence': 0, 'message': '', 'found_sections': []}
                if inspection['identification']['status'] == 'mismatch'
                else cls.verify_document(type_key, extracted_text)
            )

            validation_result['identification'] = inspection['identification']
            validation_result['full_content_checked'] = inspection['full_content_checked']

            confidence = int(
                validation_result.get("confidence", 0)
            )

            # --------------------------------------------
            # STEP 4: STUDENT NAME MATCHING
            # --------------------------------------------

            uploader = (
                db.query(User)
                .filter(User.id == uploaded_by)
                .first()
            )

            name_bonus = 0

            name_info = {
                "first_match": False,
                "last_match": False,
                "first_exact": False,
                "last_exact": False,
                "bonus": 0,
                "name_in_context": False,
                "middle_present": False,
            }

            if (
                uploader
                and uploader.first_name
                and uploader.last_name
            ):
                name_bonus, name_info = cls._name_match_bonus(
                    extracted_text=extracted_text,
                    first_name=uploader.first_name,
                    last_name=uploader.last_name,
                    middle_name=getattr(
                        uploader,
                        "middle_name",
                        None,
                    ),
                )

            can_check_unlabeled_owner = (
                validation_result["is_valid"]
                and confidence >= VERIFY_THRESHOLD
                and not (set(inspection["identification"].get("candidates", [])) - {type_key})
                and inspection["full_content_checked"]
                and not ocr_error
            )
            resume_heading = None
            identification = inspection["identification"]
            found_sections = set(validation_result.get("found_sections", ()))
            resume_structure_detected = (
                "contact" in found_sections
                and len(found_sections & {"education", "experience", "personal", "projects", "skills"}) >= 2
            )
            if (
                type_key == "resume"
                and file_type == "pdf"
                and inspection["full_content_checked"]
                and not ocr_error
                and identification["status"] in {"matched", "uncertain"}
                and not (set(identification.get("candidates", ())) - {"resume"})
                and (identification["status"] == "matched" or resume_structure_detected)
            ):
                try:
                    resume_heading = OCRService.resume_contact_heading(saved_path)
                except HTTPException:
                    # The document already passed the normal text extraction path.
                    resume_heading = None

            owner_context_required = type_key in {"resume", "application_letter"}
            name_info["owner_context_required"] = owner_context_required
            name_info.update(
                cls._orientation_recipient_decision(extracted_text, name_info) if type_key == "orientation"
                else cls._identity_decision(
                    extracted_text,
                    name_info,
                    check_resume_heading=type_key == "resume" and (can_check_unlabeled_owner or bool(resume_heading)),
                    check_application_signer=type_key == "application_letter" and can_check_unlabeled_owner,
                    resume_layout_heading=resume_heading,
                    require_owner_context=owner_context_required,
                )
            )
            name_info["resume_layout_owner"] = bool(
                resume_heading and name_info.get("candidate_name") == resume_heading
            )

            # --------------------------------------------
            # STEP 5: AUTOMATED OR MANUAL VALIDATION
            # --------------------------------------------

            status, decision_message = cls._determine_status(
                document_type=type_key,
                validation_result=validation_result,
                extracted_text=extracted_text,
                name_info=name_info,
            )

            if status == "pending":
                identification = inspection["identification"]
                generic = type_key in {"requirements", "document", "user_id"}
                found = set(validation_result.get("found_sections") or [])
                signals = {
                    "resume": {"education", "projects", "experience", "skills", "contact"},
                    "application_letter": {"greeting", "purpose", "closing"},
                    "waiver": {"consent", "acknowledgment"},
                    "medical_certificate": {"medical", "provider"},
                    "internship_plan": {"objectives", "activities", "schedule"},
                    "insurance": {"insurance", "policy", "coverage"},
                    "endorsement_letter": {"endorsement", "student"},
                    "acceptance_letter": {"acceptance", "internship"},
                    "certificate_of_completion": {"certificate", "training"},
                }
                plausible = (
                    identification["status"] == "matched"
                    or type_key in identification["candidates"]
                    or len(found & signals.get(type_key, set())) >= 2
                    or (generic and (len(extracted_text.strip()) >= 120
                                     or bool(identification["detected_type"])))
                )
                if identification["detected_type"] == "unrelated_receipt":
                    status = "rejected"
                    decision_message = "This appears to be a receipt or invoice. Upload the requested internship document."
                elif not plausible:
                    if ocr_error:
                        raise HTTPException(503, "Text recognition was unavailable. Please retry this upload.")
                    raise HTTPException(
                        422,
                        "Re-upload required: We couldn’t confirm the selected document type. "
                        "Upload a clearer, complete copy or choose the correct document type.",
                    )

            # --------------------------------------------
            # STEP 6: VALIDATION MESSAGE
            # --------------------------------------------

            message_parts = [
                validation_result.get("message", ""),
            ]

            if ocr_error:
                message_parts.append(ocr_error)

            if name_info.get("identity_status") == "uncertain" and name_info.get("identity_source") and name_info.get("candidate_name"):
                candidate = name_info["candidate_name"]
                if re.fullmatch(r"[A-Za-z][A-Za-z .,'-]{3,75}", candidate):
                    message_parts.append(f"Possible student name in {name_info['identity_source']}: {candidate}. Confirm during review.")

            if name_info.get("identity_status") == "mismatched":
                message_parts.append(
                    "Document owner name differs from "
                    "the signed-in student."
                )

            elif name_info.get("identity_status") == "matched":
                message_parts.append("Registered student name matched.")

            elif (
                name_info.get("first_match")
                and name_info.get("last_match")
            ):
                message_parts.append(
                    "Student name approximately matched; "
                    "manual review required."
                )

            elif (
                name_info.get("first_match")
                or name_info.get("last_match")
            ):
                message_parts.append(
                    "Partial student name detected."
                )

            else:
                message_parts.append(
                    "Student name not confirmed by OCR."
                )

            if inspection['identification']['message'] != decision_message:
                message_parts.append(inspection['identification']['message'])
            message_parts.append(decision_message)

            final_message = " ".join(
                part for part in message_parts if part
            )

            # --------------------------------------------
            # STEP 7: SAVE DOCUMENT
            # --------------------------------------------

            document = Document(
                id=str(uuid.uuid4()),

                # Academic term isolation
                academic_year=academic_year,
                semester=semester,

                # Document information
                type=doc_type_enum,
                description=description,
                original_filename=original_filename,
                file_path=relative_path,
                uploaded_by=uploaded_by,

                # Automated validation
                verification_status=status,
                extracted_text=extracted_text[:5000],
                validation_confidence=confidence,
                validation_message=final_message,

                # Coordinator manual review
                reviewed_by=None,
                review_notes=None,
                reviewed_at=None,
            )

            db.add(document)
            if status == 'verified':
                # Record a machine decision, never a fabricated human review.
                db.add(DocumentReview(document_id=document.id, reviewer_id='system',
                    previous_status='pending', decision='auto_verified',
                    notes='Automatic content validation; no signature authentication.',
                    created_at=datetime.now(timezone.utc).replace(tzinfo=None)))
            db.flush()
            if status == "verified" and doc_type_enum == DocumentType.INTERNSHIP_PLAN:
                from app.services.company_predeployment import notify_company_if_ready
                notify_company_if_ready(db, uploaded_by, academic_year, semester)
            result = {
                "verified": status == "verified",
                "status": status,
                "document": cls._serialize_document(document),
                "extracted_text": extracted_text[:500],
                "file_type": file_type,
                "validation": {
                    **validation_result,
                    "confidence": confidence,
                    "base_confidence": confidence,
                    "name_bonus": 0,
                    "legacy_name_bonus": name_bonus,
                    "name_info": name_info,
                    "message": final_message,
                    "requires_manual_review": status == "pending",
                    "automatically_verified": status == "verified",
                    "validation_method": "header_first_ocr_rules",
                    "ocr_error": ocr_error,
                },
            }

            if submission is not None:
                submission.save(document.id, student_upload_payload(result))
            db.flush()
            commit_started = True
            db.commit()
            cls._fire_document_notification(
                db=db, document_id=document.id, user_id=uploaded_by,
                status=status, doc_type_enum=doc_type_enum,
            )
            return result

        except HTTPException:
            db.rollback()

            if saved_path and not commit_started:
                try:
                    os.remove(saved_path)
                except OSError:
                    pass

            raise

        except Exception:
            db.rollback()

            if saved_path and not commit_started:
                try:
                    os.remove(saved_path)
                except OSError:
                    pass

            logger.exception("Document upload failed")

            raise HTTPException(
                status_code=500,
                detail="Unable to process document upload.",
            )
