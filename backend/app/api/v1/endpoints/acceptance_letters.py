"""Application-scoped company acceptance evidence and coordinator review."""
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
from typing import Literal
from uuid import uuid4

import pymupdf
from PIL import Image, ImageOps
from fastapi import APIRouter, Depends, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.endpoints.applications import (
    _get_application, _require_current_application, _require_hte_company_access, accept_company_application,
)
from app.core.assignment_access import ensure_coordinator_student_access
from app.core.database import get_db
from app.core.document_upload_limits import MAX_UPLOAD_BYTES, UPLOAD_SIZE_MESSAGE
from app.core.file_storage import staged_file, storage_root, stored_file
from app.core.security import get_current_user
from app.models.application import Application, ApplicationStatus
from app.core.assignment_access import student_coordinator_ids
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
    if application.status != ApplicationStatus.ACCEPTED:
        raise HTTPException(409, "The Acceptance Letter is available after the company accepts the application.")
    if write:
        _require_current_application(application)
    return application


def read_upload(file):
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, UPLOAD_SIZE_MESSAGE)
    return content


def acceptance_pdf(content, *, allow_photo):
    try:
        if content.startswith(b"%PDF-"):
            with pymupdf.open(stream=content, filetype="pdf") as pdf:
                if pdf.needs_pass or not 1 <= pdf.page_count <= 6:
                    raise ValueError
        elif allow_photo:
            with Image.open(BytesIO(content), formats=("JPEG", "PNG")) as original:
                if original.width * original.height > 24_000_000 or getattr(original, "n_frames", 1) != 1:
                    raise ValueError
                with ImageOps.exif_transpose(original) as oriented:
                    oriented.thumbnail((2400, 2400))
                    with oriented.convert("RGB") as photo:
                        photo.info.clear()
                        output = BytesIO()
                        photo.save(output, "PDF", resolution=180)
                        content = output.getvalue()
        else:
            raise ValueError
    except (ValueError, RuntimeError, OSError, Image.DecompressionBombError) as exc:
        formats = "a readable PDF (up to six pages), JPG or PNG" if allow_photo else "a readable, unlocked PDF of up to six pages"
        raise HTTPException(422, f"Upload {formats}.") from exc
    return content


def save_letter(db, applications, actor, content, *, batch_fingerprint=None):
    identifier = str(uuid4())
    relative = f"{DIRECTORY}/{identifier}.pdf"
    path = storage_root() / relative
    issued = datetime.now(timezone.utc).isoformat()
    with staged_file(path) as output:
        output.write(content)
    try:
        for application in applications:
            previous = application.acceptance_letter or {}
            history = previous.get("history", [])
            if previous.get("submission_id"):
                history = [*history, {key: value for key, value in previous.items() if key != "history"}]
            application.acceptance_letter = {
                "status": "pending", "submission_id": identifier, "file": relative,
                "submitted_at": issued, "history": history, "submitted_by": actor.id,
                "submitted_by_role": actor.role.value,
                **({"group_copy": len(applications) > 1, "batch_fingerprint": batch_fingerprint} if batch_fingerprint else {}),
            }
            coordinators = student_coordinator_ids(db, application.student_id, application.academic_year, application.semester)
            event = {"source": "acceptance_letter", "application_id": application.id, "company_id": application.company_id}
            enqueue(db, coordinators, "application", "Acceptance Letter ready for review",
                    "The company accepted the student and uploaded the Acceptance Letter. The original is ready for pickup. Review the copy and agree on who will pick it up.",
                    event)
            if actor.role == UserRole.HTE_SUPERVISOR:
                enqueue(db, {application.student_id}, "application", "Company Acceptance Letter uploaded",
                        "Your company accepted your application. The original Acceptance Letter is ready for pickup. Check pickup arrangements with your coordinator or the company.",
                        event)
        db.commit()
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    return identifier


@router.post("/{application_id}/acceptance-letter")
def upload(application_id: str, file: UploadFile, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role not in (UserRole.STUDENT, UserRole.HTE_SUPERVISOR):
        raise HTTPException(403, "Student or Company Supervisor access required.")
    application = application_for(application_id, db, actor, write=True)
    if (application.acceptance_letter or {}).get("status") in ("verified", "pending"):
        raise HTTPException(409, "An Acceptance Letter is already verified or awaiting review. Refresh the application.")
    content = acceptance_pdf(read_upload(file), allow_photo=actor.role == UserRole.HTE_SUPERVISOR)
    save_letter(db, [application], actor, content)
    return acceptance_state(application)


@router.post("/batch-acceptance-letter")
def accept_batch(file: UploadFile, application_ids: list[str] = Form(...),
                 db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role != UserRole.HTE_SUPERVISOR:
        raise HTTPException(403, "Company Supervisor access required.")
    ids = sorted(set(application_ids))
    if not 1 <= len(ids) <= 100 or len(ids) != len(application_ids) or any(not identifier or len(identifier) > 36 for identifier in ids):
        raise HTTPException(422, "Select up to 100 different applications.")
    raw = read_upload(file)
    digest = sha256(raw)
    for identifier in ids:
        digest.update(b"\0")
        digest.update(identifier.encode())
    fingerprint = digest.hexdigest()
    try:
        students = sorted({student_id for (student_id,) in db.query(Application.student_id).filter(Application.id.in_(ids))})
        db.query(User.id).filter(User.id.in_(students)).order_by(User.id).with_for_update().all()
        applications = db.query(Application).filter(Application.id.in_(ids)).order_by(Application.id).populate_existing().with_for_update(of=Application).all()
        if len(applications) != len(ids):
            raise HTTPException(404, "One or more selected applications were not found.")
        for application in applications:
            _require_hte_company_access(db, actor, application.company_id)
            _require_current_application(application)
        if len({(app.company_id, app.endorsed_by) for app in applications}) != 1 or len(students) != len(ids):
            raise HTTPException(422, "Select different students from the same company and coordinator.")
        if all((app.acceptance_letter or {}).get("batch_fingerprint") == fingerprint for app in applications):
            return {"count": len(ids), "submission_id": applications[0].acceptance_letter["submission_id"]}
        if any(app.status not in (ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW, ApplicationStatus.ACCEPTED)
               or (app.acceptance_letter or {}).get("status") in ("pending", "verified") for app in applications):
            raise HTTPException(409, "Some selected applicants already have a letter or are no longer eligible. Refresh the list.")
        content = acceptance_pdf(raw, allow_photo=True)
        for application in applications:
            if application.status != ApplicationStatus.ACCEPTED:
                application._company_acceptance_notified = True
                accept_company_application(db, application, actor)
        identifier = save_letter(db, applications, actor, content, batch_fingerprint=fingerprint)
        return {"count": len(ids), "submission_id": identifier}
    except Exception:
        db.rollback()
        raise


@router.get("/{application_id}/acceptance-letter/file")
def download(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    application = application_for(application_id, db, actor)
    letter = application.acceptance_letter or {}
    if actor.role == UserRole.STUDENT and letter.get("group_copy"):
        raise HTTPException(403, "Ask your coordinator for your individual Acceptance Letter copy.")
    relative = letter.get("file")
    if not relative:
        raise HTTPException(404, "Acceptance Letter not found.")
    return FileResponse(stored_file(relative, DIRECTORY), media_type="application/pdf",
                        filename="company-acceptance-letter.pdf", headers={"Cache-Control": "private, no-store"})


@router.post("/{application_id}/acceptance-letter/review")
def review(application_id: str, payload: Review, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    application = application_for(application_id, db, actor, role=UserRole.COORDINATOR, write=True)
    letter = application.acceptance_letter or {}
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
        from app.services.company_predeployment import notify_company_if_ready
        notify_company_if_ready(db, application.student_id, application.academic_year, application.semester)
    enqueue(db, {application.student_id}, "application",
            "Acceptance Letter verified" if payload.decision == "verified" else "Acceptance Letter needs attention",
            "Open Pre-deployment to see your requirements." if payload.decision == "verified" else "Open Applications to see the review feedback.",
            {"source": "acceptance_letter", "application_id": application.id, "company_id": application.company_id})
    if letter.get("submitted_by_role") == UserRole.HTE_SUPERVISOR.value:
        uploader = db.query(HTESupervisorCompany).filter_by(
            supervisor_id=letter.get("submitted_by"), company_id=application.company_id, is_active=True
        ).first()
        if uploader:
            enqueue(db, {uploader.supervisor_id}, "application",
                    "Acceptance Letter verified" if payload.decision == "verified" else "Acceptance Letter needs replacement",
                    "Open the applicant record to see the coordinator’s review.",
                    {"source": "acceptance_letter", "application_id": application.id, "company_id": application.company_id})
    db.commit()
    return acceptance_state(application)
