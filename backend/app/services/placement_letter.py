"""Coordinator-managed paper Letter of Intent & Endorsement."""
from datetime import datetime, timezone
from hashlib import sha256

from fastapi import HTTPException
from pydantic import BaseModel, Field

from app.core.file_storage import stored_file
from app.services.endorsement_service import endorsement_state, require_endorsement
from app.services.workflow_notifications import enqueue
from app.services.notification_scope import NotificationScope

SIGNERS = ("coordinator", "department_head", "dean")


def now():
    return datetime.now(timezone.utc).isoformat()


class SignedPdfConfirmation(BaseModel):
    version: str = Field(pattern=r"^[a-f0-9]{64}$")


def signed_pdf_version(letter):
    path = letter.get("signed_file")
    return sha256(path.encode()).hexdigest() if path else None


def signed_pdf_fields(letter):
    version = signed_pdf_version(letter)
    review = letter.get("signed_pdf_review") or {}
    return {
        "signed_pdf_version": version,
        "signed_pdf_confirmed_at": review.get("confirmed_at") if version and review.get("version") == version else None,
    }


def require_pdf_version(letter, expected):
    version = signed_pdf_version(letter)
    if version is None:
        raise HTTPException(404, "Signed PDF has not been uploaded.")
    if expected is not None and expected != version:
        raise HTTPException(409, "The signed PDF changed. Reopen the preview to review the current file.")
    return version


def replace_signed_pdf(letter, relative, actor):
    prior = letter.get("signed_file")
    history = [*letter.get("previous_signed_files", []), prior] if prior else letter.get("previous_signed_files", [])
    uploads = list(letter.get("signed_pdf_history", []))
    if prior:
        uploads.append({
            "version": signed_pdf_version(letter),
            "uploaded_at": letter.get("uploaded_at"),
            "uploaded_by": letter.get("uploaded_by"),
            "review": letter.get("signed_pdf_review"),
        })
    return {**letter, "signed_file": relative, "previous_signed_files": history, "signed_pdf_history": uploads,
            "uploaded_at": now(), "uploaded_by": actor.id, "signed_pdf_review": None}


def confirm_signed_pdf(letter, expected, actor):
    version = require_pdf_version(letter, expected)
    stored_file(letter["signed_file"], "uploads/placement_letters")
    if signed_pdf_fields(letter)["signed_pdf_confirmed_at"]:
        return letter["signed_pdf_review"]
    return {"version": version, "confirmed_at": now(), "confirmed_by": actor.id}


def student_letter_status(application):
    letter = application.placement_letter or {}
    if letter.get("sent_at"):
        return "sent"
    if application.status.value in ("pending", "reviewing") and letter.get("generated_at") and all(
        letter.get("signatures", {}).get(role, {}).get("at") for role in letter.get("signature_roles", SIGNERS)
    ):
        return "uploaded" if letter.get("signed_file") else "signed"
    return None


def notify_student_letter(db, application, *, sent=False, uploaded=False):
    title = "Letter of Intent has been sent" if sent else "Letter of Intent signed"
    message = (
        "Your coordinator sent the letter to the company. Check Applications for the company’s decision."
        if sent else "Wait for your coordinator’s instructions on where and when to pick up your letter."
    )
    if uploaded:
        title = "Signed Letter of Intent uploaded"
        message = "Your coordinator uploaded the signed copy. Check Applications for the forwarding status."
    enqueue(db, {application.student_id}, "application", title, message,
            {"source": "student_placement_letter", "application_id": application.id,
             "action": "sent" if sent else "uploaded" if uploaded else "signed"})


def notify_company_letter(db, application, *, scope=None):
    scope = scope or NotificationScope(db)
    enqueue(db, scope.supervisors[application.company_id], "application", "Letter of Intent received",
            "Your company received a signed Letter of Intent. Open Applicant desk to review it.",
            {"source": "company_placement_letter", "application_id": application.id}, scope=scope)


def letter_state(db, application):
    if application.placement_letter is None:
        return endorsement_state(db, application.student_id, application.academic_year, application.semester)
    letter = application.placement_letter
    signed = bool(letter.get("signed_file") and all(
        signer in letter.get("signatures", {}) for signer in letter.get("signature_roles", SIGNERS)
    ))
    fields = signed_pdf_fields(letter)
    ready = signed and bool(letter.get("sent_at") or fields["signed_pdf_confirmed_at"])
    return {
        **fields, "combined": True, "ready": ready, "document_id": None,
        "status": "sent" if letter.get("sent_at") else "signed_copy_recorded" if ready else
                  "awaiting_signed_pdf_confirmation" if signed else "awaiting_signed_letter",
        "generated_at": letter.get("generated_at"), "signatures": letter.get("signatures", {}),
        "sent_at": letter.get("sent_at"), "faculty_letter_id": letter.get("faculty_letter_id"),
        "message": "Your coordinator prepares the letter and records its paper signatures.",
    }


def record_forwarding(db, application, actor):
    if application.placement_letter is None:
        require_endorsement(db, application.student_id, application.academic_year, application.semester)
        return
    letter = application.placement_letter
    if not letter.get("signed_file") or not all(
        signer in letter.get("signatures", {}) for signer in letter.get("signature_roles", SIGNERS)
    ):
        raise HTTPException(409, "Record the required paper signatures and upload the signed letter before forwarding.")
    if not signed_pdf_fields(letter)["signed_pdf_confirmed_at"]:
        raise HTTPException(409, "Preview and confirm the current signed PDF before forwarding.")
    stored_file(application.placement_letter["signed_file"], "uploads/placement_letters")
    application.placement_letter = {**application.placement_letter, "sent_at": now(), "sent_by": actor.id}
    notify_student_letter(db, application, sent=True)
