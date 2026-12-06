from app.services.attendance_review import fully_approved, payload as attendance_payload
from app.services.academic_requirements import rules as academic_rules, required_hours as academic_hours, hour_target
from app.services.document_version_service import effective_documents, annotate

"""Coordinator endpoints with assignment-based access control."""

import math
import mimetypes
import os
from datetime import date, datetime
from typing import Optional, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session
from sqlalchemy import func

from app.core.config import settings
from app.core.database import get_db
from app.core.security import require_role
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.dean_coordinator_designation import DeanCoordinatorDesignation
from app.models.coordinator_evaluation import CoordinatorEvaluation
from app.models.document import Document, DocumentType
from app.models.dtr import DTR, DTRStatus
from app.models.journal import JOURNAL_ENTRIES_PER_WEEK, Journal, JournalStatus
from app.models.user import User, UserRole
from app.services.notification_service import NotificationService

from app.services.acceptance_letter import acceptance_state
from app.services.placement_letter import letter_state

router = APIRouter()

REQUIRED_DOCUMENT_TYPES = (
    DocumentType.RESUME,
    DocumentType.APPLICATION_LETTER,
    DocumentType.ORIENTATION,
    DocumentType.WAIVER,
    DocumentType.MEDICAL_CERTIFICATE,
    DocumentType.INTERNSHIP_PLAN,
    DocumentType.INTERNSHIP_CONTRACT,
    DocumentType.INTERNSHIP_PLAN_CONTRACT,
    DocumentType.ENDORSEMENT_LETTER,
    DocumentType.ACCEPTANCE_LETTER,
    DocumentType.CERTIFICATE_OF_COMPLETION,
)


class EvaluationInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    academic_year: str = Field(pattern=r"^\d{4}-\d{4}$")
    semester: Literal["1", "2"]
    notes: Optional[str] = Field(
        default=None,
        max_length=5000,
    )


from app.core.assignment_access import coordinator_assignment_keys, coordinator_student_ids, matching_assignments


def _current_term() -> tuple[str, str]:
    from app.core.assignment_access import get_current_academic_term
    return get_current_academic_term()



def _has_active_designation(db: Session, actor: User) -> bool:
    year, semester = _current_term()
    return db.query(DeanCoordinatorDesignation.id).filter(
        DeanCoordinatorDesignation.coordinator_id == actor.id,
        DeanCoordinatorDesignation.academic_year == year,
        DeanCoordinatorDesignation.semester == semester,
        DeanCoordinatorDesignation.is_active.is_(True),
    ).first() is not None


def require_assigned_student(
    db: Session,
    actor: User,
    student_id: str,
    *,
    mode: Literal["read", "write"] = "read",
) -> User:
    """Authorize current-term access. Historical data uses its own safe listing."""
    student = db.query(User).filter(
        User.id == student_id,
        User.role == UserRole.STUDENT,
    ).first()
    if student is None:
        raise HTTPException(404, "Student not found")
    if actor.role == UserRole.ADMIN:
        return student
    if actor.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator role required")

    year, semester = _current_term()
    assignment = db.query(CoordinatorStudentAssignment).filter(
        CoordinatorStudentAssignment.coordinator_id == actor.id,
        CoordinatorStudentAssignment.student_id == student_id,
        CoordinatorStudentAssignment.academic_year == year,
        CoordinatorStudentAssignment.semester == semester,
    ).first()
    if assignment is None:
        historical = db.query(CoordinatorStudentAssignment.id).filter(
            CoordinatorStudentAssignment.coordinator_id == actor.id,
            CoordinatorStudentAssignment.student_id == student_id,
        ).first()
        if historical and mode == "write":
            raise HTTPException(403, "Historical assignments are read-only")
        raise HTTPException(404, "No current-term assignment for this student")
    if not matching_assignments(db, actor, (year, semester), [assignment]):
        raise HTTPException(404, "No matching program assignment for this student")
    if mode == "write" and not _has_active_designation(db, actor):
        raise HTTPException(403, "Active administrator-approved designation required for this term")
    return student


def _require_current_record_term(record) -> None:
    if (record.academic_year, record.semester) != _current_term():
        raise HTTPException(409, "This record belongs to a historical or unverified term and cannot be changed here")


def _hours_summary(records: list[DTR], db=None, student_id=None, year=None, semester=None) -> dict:
    approved = [
        record
        for record in records
        if fully_approved(record)
    ]

    total_hours = round(
        sum(
            max(0.0, float(record.total_hours or 0))
            for record in approved
        ),
        2,
    )

    target = hour_target(db, year, semester, student_id)
    required_hours = target['required_hours']

    remaining_hours = None if required_hours is None else round(
        max(0, required_hours - total_hours),
        2,
    )

    progress = (
        min(100, round(total_hours / required_hours * 100))
        if required_hours
        else None
    )

    if target.get('demo_minutes') is not None:
        from app.services.attendance_breaks import demo_hour_progress
        from app.services.reporting_scope import approved_attendance_records
        eligible = approved_attendance_records(db, {student_id}, year, semester)
        remaining_hours, progress = demo_hour_progress(target['demo_minutes'], eligible)

    daily_hours: dict[date, float] = {}

    for entry in approved:
        if entry.date is not None and (entry.total_hours or 0) > 0:
            day = entry.date.date()

            daily_hours[day] = (
                daily_hours.get(day, 0.0)
                + float(entry.total_hours)
            )

    average_daily_hours = (
        sum(daily_hours.values()) / len(daily_hours)
        if daily_hours
        else None
    )

    days_left = None if required_hours is None else (
        math.ceil(remaining_hours / average_daily_hours)
        if remaining_hours and average_daily_hours
        else 0 if not remaining_hours else None
    )

    return {
        **target,
        "approved_hours": total_hours,
        "remaining_hours": remaining_hours,
        "progress_percent": progress,
        "remaining_percent": 100 - progress if progress is not None else None,
        "average_approved_hours_per_day": (
            round(average_daily_hours, 2)
            if average_daily_hours is not None
            else None
        ),
        "estimated_days_left": days_left,
        "approved_dtr_count": len(approved),
        "pending_dtr_count": sum(
            record.status in (
                DTRStatus.PENDING,
                DTRStatus.SUBMITTED,
            )
            for record in records
        ),
        "rejected_dtr_count": sum(
            record.status == DTRStatus.REJECTED
            for record in records
        ),
    }


def _file_response(
    relative_path: Optional[str],
    filename: Optional[str],
) -> FileResponse:
    if not relative_path or os.path.isabs(relative_path):
        raise HTTPException(
            status_code=404,
            detail="File is not available",
        )

    asset_root = os.path.realpath(settings.ASSET_DIR)
    file_path = os.path.realpath(
        os.path.join(asset_root, relative_path)
    )

    try:
        is_contained = (
            os.path.commonpath((asset_root, file_path))
            == asset_root
        )
    except ValueError:
        is_contained = False

    if not is_contained or not os.path.isfile(file_path):
        raise HTTPException(
            status_code=404,
            detail="File is not available",
        )

    return FileResponse(
        file_path,
        media_type=(
            mimetypes.guess_type(file_path)[0]
            or "application/octet-stream"
        ),
        filename=os.path.basename(filename or file_path),
        content_disposition_type="inline",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/students")
async def list_students(
    page: int = Query(1, ge=1),
    limit: int = Query(100, ge=1, le=500),
    search: Optional[str] = Query(None, max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    year, semester = _current_term()
    query = db.query(User).filter(
        User.role == UserRole.STUDENT
    )

    if current_user.role != UserRole.ADMIN:
        year, semester = _current_term()
        query = query.filter(User.id.in_(coordinator_student_ids(db, current_user, year, semester)))

    if search and search.strip():
        term = f"%{search.strip()}%"

        query = query.filter(
            User.first_name.ilike(term)
            | User.last_name.ilike(term)
            | User.email.ilike(term)
            | User.student_id.ilike(term)
        )

    total = query.count()

    students = (
        query.order_by(User.last_name, User.first_name)
        .offset((page - 1) * limit)
        .limit(limit)
        .all()
    )

    student_ids = [student.id for student in students]

    if not student_ids:
        return {
            "items": [],
            "total": total,
            "page": page,
            "limit": limit,
            "total_pages": math.ceil(total / limit),
        }

    documents = (
        db.query(Document)
        .filter(Document.uploaded_by.in_(student_ids), Document.academic_year == year, Document.semester == semester)
        .order_by(Document.created_at.desc())
        .all()
    )

    dtrs = db.query(DTR).filter(
        DTR.student_id.in_(student_ids), DTR.academic_year == year, DTR.semester == semester
    ).all()

    applications = db.query(Application).filter(
        Application.student_id.in_(student_ids), Application.academic_year == year, Application.semester == semester
    ).all()

    docs_by_student: dict[str, list[Document]] = {}
    dtrs_by_student: dict[str, list[DTR]] = {}
    apps_by_student: dict[str, list[Application]] = {}

    for document in documents:
        docs_by_student.setdefault(
            document.uploaded_by, []
        ).append(document)

    for dtr in dtrs:
        dtrs_by_student.setdefault(
            dtr.student_id, []
        ).append(dtr)

    for application in applications:
        apps_by_student.setdefault(
            application.student_id, []
        ).append(application)

    items = []

    for student in students:
        latest: dict[str, Document] = {}

        for document in effective_documents(db, docs_by_student.get(student.id, [])):
            latest.setdefault(
                document.type.value,
                document,
            )

        statuses = [
            {
                "type": kind.value,
                "status": (
                    latest[kind.value].verification_status
                    if kind.value in latest
                    else "missing"
                ),
            }
            for kind in REQUIRED_DOCUMENT_TYPES
        ]

        verified = sum(
            item["status"] == "verified"
            for item in statuses
        )

        student_apps = apps_by_student.get(student.id, [])

        items.append({
            "id": student.id,
            "student_id": student.student_id,
            "first_name": student.first_name,
            "last_name": student.last_name,
            "email": student.email,
            "phone": student.phone,
            "is_active": student.is_active,
            "documents_verified": verified,
            "documents_required": len(REQUIRED_DOCUMENT_TYPES),
            "documents_progress_percent": round(
                verified / len(REQUIRED_DOCUMENT_TYPES) * 100
            ),
            "application_count": len(student_apps),
            "application_statuses": {
                status: sum(
                    application.status.value == status
                    for application in student_apps
                )
                for status in (
                    "pending",
                    "reviewing",
                    "interview",
                    "accepted",
                    "rejected",
                    "withdrawn",
                )
            },
            "journey": _hours_summary(
                dtrs_by_student.get(student.id, []), db, student.id, year, semester
            ),
        })

    return {
        "items": items,
        "total": total,
        "page": page,
        "limit": limit,
        "total_pages": math.ceil(total / limit),
    }


@router.get("/historical-students")
async def list_historical_students(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    """Historical assignment metadata only; never leaks cross-term records."""
    year, semester = _current_term()
    rows = (
        db.query(CoordinatorStudentAssignment, User)
        .join(User, User.id == CoordinatorStudentAssignment.student_id)
        .filter(
            CoordinatorStudentAssignment.coordinator_id == current_user.id,
            User.role == UserRole.STUDENT,
        )
        .order_by(
            CoordinatorStudentAssignment.academic_year.desc(),
            CoordinatorStudentAssignment.semester.desc(),
            User.last_name,
        )
        .all()
    )
    visible = coordinator_assignment_keys(db, current_user)
    rows = [(assignment, student) for assignment, student in rows
            if (student.id, assignment.academic_year, assignment.semester) in visible]
    return {"items": [
        {
            "assignment_id": assignment.id,
            "student_id": student.id,
            "student_number": student.student_id,
            "first_name": student.first_name,
            "last_name": student.last_name,
            "email": student.email,
            "academic_year": assignment.academic_year,
            "semester": assignment.semester,
            "read_only": True,
        }
        for assignment, student in rows
        if (assignment.academic_year, assignment.semester) != (year, semester)
    ]}


@router.get("/journal-review")
def list_journal_review_students(
    review: Literal["all", "unchecked", "checked"] = "all",
    page: int = Query(1, ge=1),
    search: str = Query("", max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    year, semester = _current_term()
    assigned_ids = coordinator_student_ids(db, current_user, year, semester)
    counts = (
        db.query(
            Journal.student_id,
            func.count().filter(Journal.status.in_((JournalStatus.SUBMITTED, JournalStatus.REVIEWING))).label("unchecked"),
            func.count().filter(Journal.status.in_((JournalStatus.APPROVED, JournalStatus.REJECTED))).label("checked"),
        )
        .filter(Journal.student_id.in_(assigned_ids), Journal.academic_year == year, Journal.semester == semester)
        .group_by(Journal.student_id)
        .subquery()
    )
    query = (
        db.query(User, counts.c.unchecked, counts.c.checked)
        .outerjoin(counts, counts.c.student_id == User.id)
        .filter(User.id.in_(assigned_ids), User.role == UserRole.STUDENT)
    )
    if review != "all":
        query = query.filter(counts.c[review] > 0)
    if search.strip():
        term = f"%{search.strip()}%"
        query = query.filter(
            (User.first_name + " " + User.last_name).ilike(term) | User.student_id.ilike(term),
        )

    limit = 30
    total = query.count()
    rows = query.order_by(User.last_name, User.first_name, User.id).offset((page - 1) * limit).limit(limit).all()
    return {
        "academic_year": year,
        "semester": semester,
        "total_pages": math.ceil(total / limit),
        "items": [
            {
                "id": student.id, "student_id": student.student_id,
                "first_name": student.first_name, "last_name": student.last_name,
                "unchecked": unchecked or 0, "checked": checked or 0,
            }
            for student, unchecked, checked in rows
        ],
    }


class JournalWeekApproval(BaseModel):
    journal_ids: list[str] = Field(min_length=1, max_length=JOURNAL_ENTRIES_PER_WEEK)


@router.put("/journal-review/{student_id}/weeks/{week}")
def approve_journal_week(
    student_id: str,
    week: int,
    review: JournalWeekApproval,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    require_assigned_student(db, current_user, student_id, mode="write")
    year, semester = _current_term()
    entries = (
        db.query(Journal).filter(
            Journal.student_id == student_id, Journal.academic_year == year, Journal.semester == semester,
            Journal.week == week, Journal.status.in_((JournalStatus.SUBMITTED, JournalStatus.REVIEWING)),
        ).order_by(Journal.id).with_for_update().all()
    )
    if {entry.id for entry in entries} != set(review.journal_ids):
        raise HTTPException(409, "The week's submissions changed. Refresh before approving.")
    reviewed_at = datetime.utcnow()
    for entry in entries:
        entry.status = JournalStatus.APPROVED
        entry.approved_date = reviewed_at
        entry.updated_at = reviewed_at
    db.commit()
    for entry in entries:
        _notify_safely(lambda: NotificationService.create_journal_notification(
            db=db, user_id=student_id, journal_id=entry.id, status="approved", week=week,
        ))
    return {"approved": len(entries)}


def _placement_endorsement_documents(db, application_rows):
    active = [
        (application, company_name) for application, company_name in application_rows
        if application.status not in (ApplicationStatus.REJECTED, ApplicationStatus.WITHDRAWN)
    ]
    combined = []
    for application, company_name in active:
        if application.placement_letter is None:
            continue
        letter = letter_state(db, application)
        version = letter["signed_pdf_version"]
        file_path = None
        if version:
            faculty_letter_id = letter["faculty_letter_id"]
            endpoint = (f"faculty-letters/{faculty_letter_id}/signed" if faculty_letter_id
                        else f"applications/{application.id}/placement-letter/signed")
            file_path = f"{endpoint}?version={version}"

        confirmed = bool(letter["ready"] and letter["sent_at"])
        if confirmed:
            label = "Sent to company"
        elif letter["ready"]:
            label = "Ready to send"
        elif version:
            label = "Signed copy needs confirmation"
        else:
            label = "Awaiting signed letter"
        combined.append({
            "type": DocumentType.ENDORSEMENT_LETTER.value,
            "application_id": application.id,
            "label": "Letter of Intent & Endorsement",
            "company_name": company_name,
            "document_id": None,
            "preview_path": file_path,
            "version_label": label,
            "status": "verified" if confirmed else "pending",
        })
    include_uploaded = not combined or any(application.placement_letter is None for application, _ in active)
    return combined, include_uploaded


def _placement_acceptance_documents(application_rows):
    labels = {
        "missing": "Awaiting upload",
        "pending": "Pending review",
        "verified": "Verified",
        "rejected": "Returned for replacement",
    }
    documents = []
    for application, company_name in application_rows:
        if application.status != ApplicationStatus.ACCEPTED:
            continue
        acceptance = acceptance_state(application)
        status = acceptance["status"]
        file_available = bool((application.acceptance_letter or {}).get("file"))
        documents.append({
            "type": DocumentType.ACCEPTANCE_LETTER.value,
            "application_id": application.id,
            "label": "Acceptance Letter",
            "company_name": company_name,
            "document_id": None,
            "preview_path": f"applications/{application.id}/acceptance-letter/file" if file_available else None,
            "version_label": labels.get(status, "Needs review"),
            "status": status,
        })
    return documents


@router.get("/students/{student_id}")
async def get_student_detail(
    student_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    student = require_assigned_student(
        db, current_user, student_id
    )

    year, semester = _current_term()

    documents = (
        db.query(Document)
        .filter(Document.uploaded_by == student.id, Document.academic_year == year, Document.semester == semester)
        .order_by(Document.created_at.desc())
        .all()
    )

    dtrs = (
        db.query(DTR)
        .filter(DTR.student_id == student.id, DTR.academic_year == year, DTR.semester == semester)
        .order_by(DTR.date.desc())
        .all()
    )

    application_rows = (
        db.query(Application, Company.name)
        .outerjoin(
            Company,
            Company.id == Application.company_id,
        )
        .filter(Application.student_id == student.id, Application.academic_year == year, Application.semester == semester)
        .order_by(Application.applied_date.desc())
        .all()
    )

    journals = (
        db.query(Journal)
        .filter(Journal.student_id == student.id, Journal.academic_year == year, Journal.semester == semester)
        .order_by(Journal.week.desc(), Journal.created_at, Journal.id)
        .all()
    )

    evaluation = db.query(CoordinatorEvaluation).filter(
        CoordinatorEvaluation.coordinator_id == current_user.id,
        CoordinatorEvaluation.student_id == student.id,
        CoordinatorEvaluation.academic_year == year, CoordinatorEvaluation.semester == semester,
    ).first()

    latest: dict[str, Document] = {}

    for document in effective_documents(db, documents):
        latest.setdefault(
            document.type.value,
            document,
        )

    versions = annotate(db, documents)
    placement_endorsements, include_uploaded_endorsement = _placement_endorsement_documents(db, application_rows)
    placement_acceptances = _placement_acceptance_documents(application_rows)
    document_types = set(REQUIRED_DOCUMENT_TYPES)
    from app.services.deployment_service import DeploymentService
    legacy_types = set(DeploymentService.LEGACY_PLAN_CONTRACT_TYPES)
    combined = latest.get(DocumentType.INTERNSHIP_PLAN_CONTRACT.value)
    if combined or not all(kind.value in latest and latest[kind.value].verification_status == "verified"
                           for kind in legacy_types):
        document_types.difference_update(legacy_types)
    else:
        document_types.discard(DocumentType.INTERNSHIP_PLAN_CONTRACT)
    if not include_uploaded_endorsement:
        document_types.discard(DocumentType.ENDORSEMENT_LETTER)
    if placement_acceptances or DocumentType.ACCEPTANCE_LETTER.value not in latest:
        document_types.discard(DocumentType.ACCEPTANCE_LETTER)
    from app.services import completion_service as completion
    completion_deployment_id = None
    if completion.tables_available(db):
        completion_deployment_id = db.query(completion.Deployment.id).join(
            completion.Case, completion.Case.deployment_id == completion.Deployment.id,
        ).filter(completion.Deployment.student_id == student.id, completion.Deployment.academic_year == year,
                 completion.Deployment.semester == semester,
                 completion.Case.status.in_(('company_confirmed', 'acknowledged', 'completed')),
        ).order_by(completion.Case.submitted_at.desc(), completion.Deployment.id).limit(1).scalar()
    return {
        "completion_deployment_id": completion_deployment_id,
        "academic_year": _current_term()[0],
        "semester": _current_term()[1],
        "read_only": False,
        "student": {
            "id": student.id,
            "student_id": student.student_id,
            "first_name": student.first_name,
            "last_name": student.last_name,
            "email": student.email,
            "phone": student.phone,
            "is_active": student.is_active,
        },
        "journey": _hours_summary(dtrs, db, student.id, year, semester),
        "document_statuses": [
            {
                "document_id": latest[kind.value].id if kind.value in latest else None,
                "version_label": versions[latest[kind.value].id]['version_label'] if kind.value in latest else 'Missing',
                "type": kind.value,
                "status": (
                    latest[kind.value].verification_status
                    if kind.value in latest
                    else "missing"
                ),
            }
            for kind in REQUIRED_DOCUMENT_TYPES
            if kind in document_types
        ] + placement_endorsements + placement_acceptances,
        "documents": [
            {
                **versions[document.id],
                "id": document.id,
                "type": document.type.value,
                "filename": document.original_filename,
                "status": document.verification_status,
                "created_at": document.created_at,
            }
            for document in documents
        ],
        "applications": [
            {
                "id": application.id,
                "position": application.position,
                "company": company_name,
                "status": application.status.value,
                "applied_date": application.applied_date,
            }
            for application, company_name in application_rows
        ],
        "dtr_records": [
            {
                "id": entry.id,
                "date": entry.date,
                "time_in": entry.time_in,
                "time_out": entry.time_out,
                "total_hours": entry.total_hours,
                "status": entry.status.value,
                "tasks_completed": entry.tasks_completed,
                "notes": entry.notes,
                **attendance_payload(entry),
                "image_in_available": bool(entry.image_in_path),
                "image_out_available": bool(entry.image_out_path),
            }
            for entry in dtrs
        ],
        "journal_entries_per_week": JOURNAL_ENTRIES_PER_WEEK,
        "journals": [
            {
                "id": journal.id,
                "week": journal.week,
                "title": journal.title,
                "status": journal.status.value,
                "summary": journal.summary,
            }
            for journal in journals
        ],
        "evaluation": (
            {
                "notes": evaluation.notes,
                "updated_at": evaluation.updated_at,
            }
            if evaluation
            else None
        ),
    }


@router.put("/students/{student_id}/evaluation")
async def save_student_evaluation(
    student_id: str,
    evaluation_data: EvaluationInput,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    student = require_assigned_student(
        db, current_user, student_id, mode="write"
    )
    year, semester = _current_term()
    if (evaluation_data.academic_year, evaluation_data.semester) != (year, semester):
        raise HTTPException(409, "The academic term changed or is historical. Refresh the student record before saving.")
    db.query(User).filter(User.id == student_id).with_for_update().one()

    evaluation = db.query(CoordinatorEvaluation).filter(
        CoordinatorEvaluation.coordinator_id == current_user.id,
        CoordinatorEvaluation.student_id == student.id,
        CoordinatorEvaluation.academic_year == year, CoordinatorEvaluation.semester == semester,
    ).first()

    if evaluation is None:
        if not evaluation_data.notes:
            raise HTTPException(422, "Enter review notes before saving.")
        evaluation = CoordinatorEvaluation(
            coordinator_id=current_user.id,
            student_id=student.id,
            academic_year=year, semester=semester,
            notes=evaluation_data.notes,
        )
        db.add(evaluation)
    else:
        evaluation.notes = evaluation_data.notes

    db.commit()
    db.refresh(evaluation)

    return {
        "notes": evaluation.notes,
        "updated_at": evaluation.updated_at,
    }


@router.get("/students/{student_id}/documents/{document_id}/file")
async def get_student_document_file(
    student_id: str,
    document_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    require_assigned_student(
        db, current_user, student_id
    )

    document = db.query(Document).filter(
        Document.id == document_id,
        Document.uploaded_by == student_id,
        Document.academic_year == _current_term()[0], Document.semester == _current_term()[1],
    ).first()

    if document is None:
        raise HTTPException(
            status_code=404,
            detail="Document not found",
        )

    return _file_response(
        document.file_path,
        document.original_filename,
    )


@router.get("/students/{student_id}/dtr/{dtr_id}/photo/{photo_type}")
async def get_student_dtr_photo(
    student_id: str,
    dtr_id: str,
    photo_type: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    require_assigned_student(
        db, current_user, student_id
    )

    if photo_type not in ("in", "out"):
        raise HTTPException(
            status_code=400,
            detail="Photo type must be 'in' or 'out'",
        )

    entry = db.query(DTR).filter(
        DTR.id == dtr_id,
        DTR.student_id == student_id,
        DTR.academic_year == _current_term()[0], DTR.semester == _current_term()[1],
    ).first()

    if entry is None:
        raise HTTPException(
            status_code=404,
            detail="DTR entry not found",
        )

    relative_path = (
        entry.image_in_path
        if photo_type == "in"
        else entry.image_out_path
    )

    return _file_response(
        relative_path,
        os.path.basename(relative_path or ""),
    )


# ============================================================
# ASSIGNMENT-SCOPED REVIEW WORKSPACE
# ============================================================

class ApplicationReviewInput(BaseModel):
    status: Literal["reviewing", "endorsed", "rejected"]


class RecordReviewInput(BaseModel):
    status: Literal["approved", "rejected"]


class DtrReviewInput(RecordReviewInput):
    overtime_decision: Literal["approved", "declined"] | None = None
    attendance_revision: int | None = None


def _visible_student_ids(db: Session, actor: User) -> list[str]:
    if actor.role == UserRole.ADMIN:
        rows = db.query(User.id).filter(User.role == UserRole.STUDENT).all()
    else:
        if not _has_active_designation(db, actor):
            return []
        year, semester = _current_term()
        return list(coordinator_student_ids(db, actor, year, semester))
    return [row[0] for row in rows]


def _notify_safely(callback) -> None:
    # A notification failure must not undo a saved review.
    try:
        callback()
    except Exception as exc:
        import logging

        logging.getLogger(__name__).warning(
            "Review notification failed: %s",
            exc,
        )


@router.get("/review-queue")
async def get_review_queue(
    limit: int = Query(100, ge=1, le=200),
    application_id: str | None = Query(None, max_length=36),
    dtr_id: str | None = Query(None, max_length=36),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    """Return review records for assigned students only."""

    ids = _visible_student_ids(db, current_user)

    if not ids:
        return {
            "applications": [],
            "dtrs": [],
            "journals": [],
        }

    students = db.query(User).filter(
        User.id.in_(ids)
    ).all()

    names = {
        student.id: (
            f"{student.first_name} {student.last_name}".strip()
        )
        for student in students
    }

    year, semester = _current_term()
    scoped_applications = db.query(Application, Company.name).outerjoin(
        Company, Company.id == Application.company_id,
    ).filter(
        Application.student_id.in_(ids), Application.academic_year == year, Application.semester == semester,
    ).order_by(Application.applied_date.desc(), Application.id)
    app_rows = (scoped_applications.filter(Application.id == application_id) if application_id else scoped_applications).limit(limit).all()
    letter_ids = {(app.placement_letter or {}).get("faculty_letter_id") for app, _ in app_rows} - {None}
    if letter_ids:
        # Keep each letter together when its applications straddle the queue limit.
        app_rows.extend(scoped_applications.filter(
            Application.placement_letter["faculty_letter_id"].as_string().in_(letter_ids),
            Application.id.notin_({app.id for app, _ in app_rows}),
        ).all())

    dtrs = (
        db.query(DTR)
        .filter(
            DTR.student_id.in_(ids),
            DTR.academic_year == _current_term()[0], DTR.semester == _current_term()[1],
            DTR.status != DTRStatus.PENDING,
        )
        .filter(DTR.id == dtr_id if dtr_id else True)
        .order_by(DTR.date.desc())
        .limit(limit)
        .all()
    )

    journals = (
        db.query(Journal)
        .filter(
            Journal.student_id.in_(ids),
            Journal.academic_year == _current_term()[0], Journal.semester == _current_term()[1],
            Journal.status != JournalStatus.DRAFT,
        )
        .order_by(Journal.week.desc())
        .limit(limit)
        .all()
    )

    return {
        "applications": [
            {
                "id": app.id,
                "student_id": app.student_id,
                "student_name": names.get(
                    app.student_id, "Student"
                ),
                "company_name": company_name,
                "company_id": app.company_id,
                "position": app.position,
                "status": app.status.value,
                "applied_date": app.applied_date,
                "endorsement": letter_state(db, app),
                "acceptance_letter": acceptance_state(app),
                "start_schedule": {key: app.start_schedule[key] for key in ("start_date", "reporting_instructions")} if app.start_schedule else None,
            }
            for app, company_name in app_rows
        ],
        "dtrs": [
            {
                "id": entry.id,
                "student_id": entry.student_id,
                "student_name": names.get(
                    entry.student_id, "Student"
                ),
                "date": entry.date,
                "time_in": entry.time_in,
                "time_out": entry.time_out,
                "total_hours": entry.total_hours,
                "status": entry.status.value,
                "tasks_completed": entry.tasks_completed,
                **attendance_payload(entry),
                "image_in_available": bool(
                    entry.image_in_path
                ),
                "image_out_available": bool(
                    entry.image_out_path
                ),
            }
            for entry in dtrs
        ],
        "journals": [
            {
                "id": entry.id,
                "student_id": entry.student_id,
                "student_name": names.get(
                    entry.student_id, "Student"
                ),
                "week": entry.week,
                "title": entry.title,
                "summary": entry.summary,
                "status": entry.status.value,
            }
            for entry in journals
        ],
    }


@router.put("/review-queue/applications/{application_id}")
async def review_application(
    application_id: str,
    review: ApplicationReviewInput,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    # Share the canonical transition/term/assignment/document gates.
    # Coordinator endorsement never substitutes for company acceptance.
    from app.api.v1.endpoints.applications import update_application_status
    from app.schemas.application import ApplicationUpdate
    result = await update_application_status(application_id,
        ApplicationUpdate(status=review.status), db=db, current_user=current_user)
    return {"id": result.id, "status": result.status}


@router.put("/review-queue/dtrs/{dtr_id}")
async def review_dtr(
    dtr_id: str,
    review: DtrReviewInput,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    entry = db.query(DTR).filter(
        DTR.id == dtr_id
    ).with_for_update().first()

    if entry is None:
        raise HTTPException(
            status_code=404,
            detail="DTR not found",
        )

    require_assigned_student(
        db,
        current_user,
        entry.student_id,
        mode="write",
    )
    _require_current_record_term(entry)

    if entry.status != DTRStatus.SUBMITTED:
        raise HTTPException(
            status_code=409,
            detail="Only submitted DTRs may be reviewed",
        )

    if entry.time_out is None:
        raise HTTPException(
            status_code=409,
            detail="A DTR requires time-out before review",
        )

    from app.services.attendance_review import final_review
    final_review(db, current_user, entry, review.status, review.overtime_decision, review.attendance_revision)
    entry.updated_at = func.now()

    db.commit()
    db.refresh(entry)

    _notify_safely(
        lambda: NotificationService.create_dtr_notification(
            db=db,
            user_id=entry.student_id,
            dtr_id=entry.id,
            status=entry.status.value,
            date=(
                entry.date.strftime("%b %d, %Y")
                if entry.date
                else "Unknown date"
            ),
        )
    )

    return {
        "id": entry.id,
        "status": entry.status.value,
    }


@router.put("/review-queue/journals/{journal_id}")
async def review_journal(
    journal_id: str,
    review: RecordReviewInput,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    entry = db.query(Journal).filter(
        Journal.id == journal_id
    ).with_for_update().first()

    if entry is None:
        raise HTTPException(
            status_code=404,
            detail="Journal not found",
        )

    require_assigned_student(
        db,
        current_user,
        entry.student_id,
        mode="write",
    )
    _require_current_record_term(entry)

    if entry.status not in (
        JournalStatus.SUBMITTED,
        JournalStatus.REVIEWING,
    ):
        raise HTTPException(
            status_code=409,
            detail="Only submitted journals may be reviewed",
        )

    entry.status = JournalStatus(review.status)
    entry.approved_date = datetime.utcnow()
    entry.updated_at = func.now()

    db.commit()
    db.refresh(entry)

    _notify_safely(
        lambda: NotificationService.create_journal_notification(
            db=db,
            user_id=entry.student_id,
            journal_id=entry.id,
            status=entry.status.value,
            week=entry.week,
        )
    )

    return {
        "id": entry.id,
        "status": entry.status.value,
    }


@router.get("/students/{student_id}/journals/{journal_id}/file")
async def get_assigned_student_journal_file(
    student_id: str,
    journal_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("coordinator")),
):
    require_assigned_student(
        db,
        current_user,
        student_id,
    )

    journal = db.query(Journal).filter(
        Journal.id == journal_id,
        Journal.student_id == student_id,
        Journal.academic_year == _current_term()[0], Journal.semester == _current_term()[1],
    ).first()

    if journal is None:
        raise HTTPException(
            status_code=404,
            detail="Journal not found",
        )

    return _file_response(
        journal.file_path,
        f"journal_week_{journal.week}.pdf",
    )
