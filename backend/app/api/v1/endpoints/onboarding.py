"""Student assignment status and review of historical onboarding submissions."""


from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException

from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session, aliased

from app.core.config import settings
from app.core.assignment_access import (
    coordinator_student_ids,
    ensure_coordinator_student_access,
    get_current_academic_term,
)
from app.core.database import get_db
from app.core.security import get_current_user

from app.models.coordinator_assignment import (
    CoordinatorStudentAssignment,
)

from app.models.student_onboarding import (
    StudentOnboarding,
    StudentOnboardingSubmission,
)

from app.models.user import User, UserRole

from app.services.academic_requirements import guard_cor_approval
from app.services.student_document_feedback import feedback, onboarding_reason
from app.services.coordinator_auto_assignment import (
    try_assign_coordinator,
)


from app.core.file_storage import stored_file
from app.services.onboarding_eligibility import (
    CURRENT_COR_REQUIRED,
    cor_matches_term,
    onboarding_blocker,
    onboarding_submission_blocker,
)



router = APIRouter(
    prefix="/onboarding",
    tags=["Student Onboarding"],
)

ASSET_ROOT = Path(settings.ASSET_DIR).resolve()


class ReviewRequest(BaseModel):
    decision: str
    notes: str | None = Field(
        default=None,
        max_length=2000,
    )


def _utc_now_naive() -> datetime:
    return datetime.now(
        timezone.utc
    ).replace(tzinfo=None)


def _require_student(user: User) -> None:
    if user.role != UserRole.STUDENT:
        raise HTTPException(
            403,
            "Only students can submit onboarding documents",
        )


def _require_reviewer(
    db: Session,
    user: User,
    student_id: str | None = None,
    *,
    mode: str = "read",
) -> None:
    """Authorize administrator or current-term assigned coordinator.

    Student-specific coordinator access requires a current-term assignment.
    Writes additionally require an active current-term administrator-approved designation.
    """
    if user.role == UserRole.ADMIN:
        return

    if user.role != UserRole.COORDINATOR:
        raise HTTPException(
            status_code=403,
            detail="Coordinator or administrator access required",
        )

    if student_id is None:
        # Collection routes must independently restrict coordinator results.
        return

    ensure_coordinator_student_access(
        db=db,
        actor=user,
        student_id=student_id,
        mode=mode,
    )


def _submission(
    db: Session,
    submission_id: str | None,
) -> StudentOnboardingSubmission | None:

    if not submission_id:
        return None

    return db.query(
        StudentOnboardingSubmission
    ).filter(
        StudentOnboardingSubmission.id == submission_id
    ).first()


def _submission_data(
    submission: StudentOnboardingSubmission | None,
    include_diagnostics: bool = False,
) -> dict | None:

    if submission is None:
        return None

    review_notes = submission.review_notes if submission.reviewed_by not in (None, "", "system") else None
    kind = submission.document_kind
    return {
        "id": submission.id,
        "document_kind": submission.document_kind,
        "original_filename": submission.original_filename,
        "review_status": submission.review_status,
        **({"validation_result": submission.validation_result} if include_diagnostics else {}),
        "student_feedback": feedback(
            submission.review_status, kind=kind,
            reason=onboarding_reason(kind, validation=submission.validation_result),
            review_notes=review_notes,
        ),
        "review_notes": submission.review_notes if include_diagnostics else review_notes,
        "submitted_at": submission.created_at,
        "reviewed_at": submission.reviewed_at,
    }


def _is_complete(
    db: Session,
    record: StudentOnboarding | None,
) -> bool:

    if not record:
        return False
    return onboarding_blocker(db, record.student_id, get_current_academic_term()) is None


def _maybe_assign(
    db: Session,
    student: User,
    record: StudentOnboarding | None,
) -> dict:
    """Assign only when both documents are verified."""

    if not _is_complete(db, record):
        return {
            "status": "awaiting_document_verification",
        }

    cor = _submission(
        db,
        record.cor_submission_id,
    )

    details = (
        (cor.validation_result or {}).get("details") or {}
    )

    return try_assign_coordinator(
        db,
        student,
        details,
    )


def _status(
    db: Session,
    student: User,
    record: StudentOnboarding | None = None,
    *, include_diagnostics: bool = False,
) -> dict:

    if record is None:
        record = db.query(
            StudentOnboarding
        ).filter(
            StudentOnboarding.student_id == student.id
        ).first()

    orientation = (
        _submission(
            db,
            record.orientation_submission_id,
        )
        if record
        else None
    )

    cor = (
        _submission(
            db,
            record.cor_submission_id,
        )
        if record
        else None
    )

    current_year, current_semester = get_current_academic_term()
    term = (current_year, current_semester)
    complete = onboarding_submission_blocker(student.id, orientation, cor, term) is None
    cor_needs_replacement = (
        cor is not None
        and cor.review_status != "rejected"
        and not cor_matches_term(cor.validation_result, term)
    )

    if complete:
        next_step = "completed"

    elif orientation is None:
        next_step = "upload_orientation"

    elif orientation.review_status == "rejected":
        next_step = "resubmit_rejected"

    elif cor is None or cor_needs_replacement:
        next_step = "upload_cor"

    elif cor.review_status == "rejected":
        next_step = "resubmit_rejected"

    else:
        next_step = "awaiting_review"

    assignment = db.query(
        CoordinatorStudentAssignment
    ).filter(
        CoordinatorStudentAssignment.student_id == student.id,
        CoordinatorStudentAssignment.academic_year == current_year,
        CoordinatorStudentAssignment.semester == current_semester,
    ).first()

    coordinator = (
        db.query(User).filter(
            User.id == assignment.coordinator_id
        ).first()
        if assignment
        else None
    )

    if coordinator:
        coordinator_data = {
            "status": "assigned",
            "coordinator_id": coordinator.id,
            "coordinator_name": (
                f"{coordinator.first_name} "
                f"{coordinator.last_name}"
            ),
        }
    else:
        coordinator_data = {
            "status": (
                "pending_assignment"
                if complete
                else "not_eligible"
            ),
        }

    # Development-only onboarding UI bypass for one explicitly configured
    # test student. This does not verify documents, create fake submissions,
    # or grant coordinator assignments or access to protected resources.
    dev_bypass = bool(
        getattr(settings, "DEBUG", False)
        and getattr(settings, "DEV_BYPASS_TEST_ONBOARDING", False)
        and str(getattr(settings, "DEV_TEST_STUDENT_ID", "")).strip()
        and student.role == UserRole.STUDENT
        and student.is_active
        and student.is_verified
        and str(student.student_id or "").strip()
        == str(settings.DEV_TEST_STUDENT_ID).strip()
    )

    if dev_bypass:
        next_step = "completed"
        if coordinator is None:
            coordinator_data = {"status": "pending_assignment"}

    return {
        "student_id": student.id,
        "eligible": complete or dev_bypass,
        "onboarding_approved": complete,
        "next_step": next_step,
        "orientation": _submission_data(orientation, include_diagnostics),
        # The student upload screen treats an empty COR slot as ready for upload.
        # Keep the old submission available in staff diagnostics and review history.
        "cor": _submission_data(cor, include_diagnostics)
        if include_diagnostics or not cor_needs_replacement else None,
        "coordinator_assignment": coordinator_data,
        "development_onboarding_bypass": dev_bypass,
    }


@router.get("/me")
def get_my_onboarding(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _require_student(current_user)

    result = _status(db, current_user)
    if result["coordinator_assignment"]["status"] == "not_eligible":
        result["coordinator_assignment"] = {"status": "pending_assignment"}
    return {**result, "eligible": True, "onboarding_required": False,
            "next_step": "completed", "development_onboarding_bypass": False}


@router.post("/orientation", deprecated=True)
@router.post("/cor", deprecated=True)
def onboarding_uploads_closed(current_user: User = Depends(get_current_user)):
    _require_student(current_user)
    raise HTTPException(410, "Orientation and COR uploads are no longer required. Contact your coordinator for help.")


@router.get("/verification-queue")
def verification_queue(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    _require_reviewer(
        db,
        current_user,
    )

    orientation = aliased(
        StudentOnboardingSubmission
    )

    cor = aliased(
        StudentOnboardingSubmission
    )

    query = (
        db.query(
            StudentOnboarding,
            User,
        )
        .join(
            User,
            User.id == StudentOnboarding.student_id,
        )
        .outerjoin(
            orientation,
            orientation.id
            == StudentOnboarding.orientation_submission_id,
        )
        .outerjoin(
            cor,
            cor.id
            == StudentOnboarding.cor_submission_id,
        )
        .filter(
            or_(
                orientation.review_status == "pending_review",
                cor.review_status == "pending_review",
            )
        )
    )

    if current_user.role == UserRole.COORDINATOR:
        current_year, current_semester = get_current_academic_term()
        query = query.join(
            CoordinatorStudentAssignment,
            CoordinatorStudentAssignment.student_id == User.id,
        ).filter(
            User.id.in_(coordinator_student_ids(db, current_user, current_year, current_semester)),
            CoordinatorStudentAssignment.coordinator_id == current_user.id,
            CoordinatorStudentAssignment.academic_year == current_year,
            CoordinatorStudentAssignment.semester == current_semester,
        )

    rows = query.order_by(
        StudentOnboarding.updated_at.desc()
    ).limit(300).all()

    return [
        {
            "student": {
                "id": student.id,
                "student_id": student.student_id,
                "name": (
                    f"{student.first_name} "
                    f"{student.last_name}"
                ),
            },
            "onboarding": _status(
                db,
                student,
                record,
                include_diagnostics=True,
            ),
        }
        for record, student in rows
    ]


@router.get("/submissions/{submission_id}/file")
def view_submission(
    submission_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    submission = _submission(
        db,
        submission_id,
    )

    if submission is None:
        raise HTTPException(
            404,
            "Submission not found",
        )

    if current_user.id != submission.student_id:
        _require_reviewer(
            db,
            current_user,
            submission.student_id,
        )

    path = stored_file(submission.file_path, "onboarding")

    return FileResponse(
        str(path),
        media_type=submission.media_type,
        filename=(
            f"{submission.document_kind}-"
            f"{submission.id}{path.suffix}"
        ),
        content_disposition_type="inline",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
        },
    )


@router.put("/submissions/{submission_id}/review")
def review_submission(
    submission_id: str,
    payload: ReviewRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    submission = _submission(
        db,
        submission_id,
    )

    if submission is None:
        raise HTTPException(
            404,
            "Submission not found",
        )

    _require_reviewer(
        db,
        current_user,
        submission.student_id,
        mode="write",
    )

    if payload.decision not in {
        "verified",
        "rejected",
    }:
        raise HTTPException(
            400,
            "Decision must be verified or rejected",
        )

    if current_user.role == UserRole.COORDINATOR:
        # Onboarding submissions have no dedicated term columns. Where the
        # COR supplies a term, prevent review under a different assignment.
        record_for_term = db.query(StudentOnboarding).filter(
            StudentOnboarding.student_id == submission.student_id
        ).first()
        cor_for_term = (
            _submission(db, record_for_term.cor_submission_id)
            if record_for_term else None
        )
        if cor_for_term is not None:
            details = (cor_for_term.validation_result or {}).get("details") or {}
            cor_year = str(details.get("detected_academic_year") or "").strip()
            cor_semester = str(details.get("detected_semester") or "").strip()
            current_year, current_semester = get_current_academic_term()
            if (cor_year and cor_year != current_year) or (
                cor_semester and cor_semester != current_semester
            ):
                raise HTTPException(
                    status_code=403,
                    detail="COR belongs to another academic term",
                )

    if submission.review_status != "pending_review":
        raise HTTPException(
            409,
            "This submission is not awaiting manual review",
        )

    record = db.query(
        StudentOnboarding
    ).filter(
        StudentOnboarding.student_id
        == submission.student_id
    ).first()

    if (
        record is None
        or submission.id not in {
            record.orientation_submission_id,
            record.cor_submission_id,
        }
    ):
        raise HTTPException(
            409,
            "This submission is no longer the current document",
        )

    if (
        payload.decision == "verified"
        and (
            submission.validation_result or {}
        ).get("automatic_result") == "mismatch"
    ):
        raise HTTPException(
            409,
            "Document failed automatic validation. "
            "Reject it and request a corrected upload.",
        )

    notes = (
        payload.notes or ""
    ).strip()

    if (
        payload.decision == "rejected"
        and not notes
    ):
        raise HTTPException(
            400,
            "Explain why the document was rejected",
        )

    if (
        payload.decision == "verified"
        and (
            submission.validation_result or {}
        ).get("automatic_result") != "matched"
        and not notes
    ):
        raise HTTPException(
            400,
            "Explain why a document with OCR warnings "
            "was approved",
        )

    if submission.document_kind == "cor" and payload.decision == "verified":
        guard_cor_approval(db, submission.validation_result or {})
        if not cor_matches_term(submission.validation_result, get_current_academic_term()):
            raise HTTPException(409, CURRENT_COR_REQUIRED)

    submission.review_status = (
        payload.decision
    )

    submission.review_notes = (
        notes or None
    )

    submission.reviewed_by = (
        current_user.id
    )

    submission.reviewed_at = (
        _utc_now_naive()
    )

    db.flush()

    student = db.query(
        User
    ).filter(
        User.id == submission.student_id
    ).first()

    if student is None:
        raise HTTPException(
            404,
            "Student not found",
        )

    _maybe_assign(
        db,
        student,
        record,
    )

    db.commit()

    return _status(
        db,
        student,
        record,
        include_diagnostics=True,
    )
