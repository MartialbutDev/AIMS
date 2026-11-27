"""Application-scoped company acceptance evidence and coordinator review."""
from datetime import datetime, timezone
from typing import Literal
from uuid import uuid4

import pymupdf
from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.endpoints.applications import _get_application, _require_current_application, _require_hte_company_access
from app.core.assignment_access import ensure_coordinator_student_access
from app.core.database import get_db
from app.core.document_upload_limits import MAX_UPLOAD_BYTES, UPLOAD_SIZE_MESSAGE
from app.core.file_storage import staged_file, storage_root, stored_file
from app.core.security import get_current_user
from app.models.application import ApplicationStatus
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.hte_supervisor_company import HTESupervisorCompany
from app.models.user import User, UserRole
from app.services.acceptance_letter import acceptance_state
from app.services.deployment_service import DeploymentService
from app.services.workflow_notifications import enqueue

router = APIRouter()
DIRECTORY = "uploads/acceptance_letters"


class Review(BaseModel):
    submission_id: str = Field(min_length=1, max_length=36)
    decision: Literal["verified", "rejected"]
    notes: str = Field(default="", max_length=2000)


def application_for(application_id, db, actor, *, role=None, write=False):
    if role is not None and actor.role != role:
        raise HTTPException(403, "This action is unavailable for your role.")
    application = _get_application(db, application_id, lock=write)
    if actor.role == UserRole.COORDINATOR:
        ensure_coordinator_student_access(db, actor, application.student_id, academic_year=application.academic_year,
                                          semester=application.semester, mode="write" if write else "read")
    elif actor.role == UserRole.HTE_SUPERVISOR:
        _require_hte_company_access(db, actor, application.company_id)
    elif actor.role != UserRole.STUDENT or actor.id != application.student_id:
        raise HTTPException(404, "Application not found.")
    if application.status != ApplicationStatus.ACCEPTED or application.acceptance_letter is None:
        raise HTTPException(409, "This application has no Acceptance Letter requirement.")
    if write:
        _require_current_application(application)
    return application


@router.post("/{application_id}/acceptance-letter")
def upload(application_id: str, file: UploadFile, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role not in (UserRole.STUDENT, UserRole.HTE_SUPERVISOR):
        raise HTTPException(403, "Student or Company Supervisor access required.")
    application = application_for(application_id, db, actor, write=True)
    previous = application.acceptance_letter
    if previous.get("status") in ("verified", "pending"):
        raise HTTPException(409, "An Acceptance Letter is already verified or awaiting review. Refresh the application.")
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, UPLOAD_SIZE_MESSAGE)
    try:
        if not content.startswith(b"%PDF-"):
            raise ValueError
        with pymupdf.open(stream=content, filetype="pdf") as pdf:
            if pdf.needs_pass or not 1 <= pdf.page_count <= 6:
                raise ValueError
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(422, "Upload a readable, unlocked PDF letter of up to six pages.") from exc
    identifier = str(uuid4())
    relative = f"{DIRECTORY}/{identifier}.pdf"
    path = storage_root() / relative
    with staged_file(path) as output:
        output.write(content)
    try:
        history = previous.get("history", [])
        if previous.get("submission_id"):
            history = [*history, {key: value for key, value in previous.items() if key != "history"}]
        application.acceptance_letter = {
            "status": "pending", "submission_id": identifier, "file": relative,
            "submitted_at": datetime.now(timezone.utc).isoformat(), "history": history,
            "submitted_by": actor.id, "submitted_by_role": actor.role.value,
        }
        assignments = db.query(CoordinatorStudentAssignment.coordinator_id).filter_by(
            student_id=application.student_id, academic_year=application.academic_year, semester=application.semester
        )
        enqueue(db, (row[0] for row in assignments), "application", "Acceptance Letter ready for review",
                "A company Acceptance Letter was uploaded. Open Applications to review it.",
                {"source": "application", "application_id": application.id})
        if actor.role == UserRole.HTE_SUPERVISOR:
            enqueue(db, {application.student_id}, "application", "Company Acceptance Letter uploaded",
                    "Your company uploaded an Acceptance Letter. You can download it in Applications while your coordinator reviews it.",
                    {"source": "application", "application_id": application.id})
        db.commit()
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    return acceptance_state(application)


@router.get("/{application_id}/acceptance-letter/file")
def download(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    application = application_for(application_id, db, actor)
    relative = application.acceptance_letter.get("file")
    if not relative:
        raise HTTPException(404, "Acceptance Letter not found.")
    return FileResponse(stored_file(relative, DIRECTORY), media_type="application/pdf",
                        filename="company-acceptance-letter.pdf", headers={"Cache-Control": "private, no-store"})


@router.post("/{application_id}/acceptance-letter/review")
def review(application_id: str, payload: Review, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    application = application_for(application_id, db, actor, role=UserRole.COORDINATOR, write=True)
    letter = application.acceptance_letter
    if letter.get("status") != "pending" or letter.get("submission_id") != payload.submission_id:
        raise HTTPException(409, "The submission changed. Refresh before reviewing.")
    notes = payload.notes.strip()
    if payload.decision == "rejected" and not notes:
        raise HTTPException(422, "Give the student a reason for replacing this letter.")
    stored_file(letter["file"], DIRECTORY)
    application.acceptance_letter = {**letter, "status": payload.decision, "review_notes": notes or None,
                                     "reviewed_by": actor.id, "reviewed_at": datetime.now(timezone.utc).isoformat()}
    if payload.decision == "verified":
        DeploymentService.create_for_accepted_application(db, application)
    enqueue(db, {application.student_id}, "application",
            "Acceptance Letter verified" if payload.decision == "verified" else "Acceptance Letter needs attention",
            "Open Pre-deployment to see your requirements." if payload.decision == "verified" else "Open Applications to see the review feedback.",
            {"source": "application", "application_id": application.id})
    if letter.get("submitted_by_role") == UserRole.HTE_SUPERVISOR.value:
        uploader = db.query(HTESupervisorCompany).filter_by(
            supervisor_id=letter.get("submitted_by"), company_id=application.company_id, is_active=True
        ).first()
        if uploader:
            enqueue(db, {uploader.supervisor_id}, "application",
                    "Acceptance Letter verified" if payload.decision == "verified" else "Acceptance Letter needs replacement",
                    "Open the applicant record to see the coordinator’s review.",
                    {"source": "application", "application_id": application.id})
    db.commit()
    return acceptance_state(application)
