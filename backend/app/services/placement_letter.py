"""Coordinator-managed paper Letter of Intent & Endorsement."""
from datetime import datetime, timezone

from fastapi import HTTPException

from app.core.file_storage import stored_file
from app.services.endorsement_service import endorsement_state, require_endorsement

SIGNERS = ("coordinator", "department_head", "dean")


def now():
    return datetime.now(timezone.utc).isoformat()


def letter_state(db, application):
    if application.placement_letter is None:
        return endorsement_state(db, application.student_id, application.academic_year, application.semester)
    letter = application.placement_letter
    ready = bool(letter.get("signed_file") and all(
        signer in letter.get("signatures", {}) for signer in letter.get("signature_roles", SIGNERS)
    ))
    return {
        "combined": True, "ready": ready, "document_id": None,
        "status": "sent" if letter.get("sent_at") else "signed_copy_recorded" if ready else "awaiting_signed_letter",
        "generated_at": letter.get("generated_at"), "signatures": letter.get("signatures", {}),
        "sent_at": letter.get("sent_at"), "faculty_letter_id": letter.get("faculty_letter_id"),
        "message": "Your coordinator prepares the letter and records its paper signatures.",
    }


def record_forwarding(db, application, actor):
    if application.placement_letter is None:
        require_endorsement(db, application.student_id, application.academic_year, application.semester)
        return
    if not letter_state(db, application)["ready"]:
        raise HTTPException(409, "Record the required paper signatures and upload the signed letter before forwarding.")
    stored_file(application.placement_letter["signed_file"], "uploads/placement_letters")
    application.placement_letter = {**application.placement_letter, "sent_at": now(), "sent_by": actor.id}
