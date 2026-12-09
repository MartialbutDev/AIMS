from app.services.document_version_service import current_approved
from app.services import direct_placement_service as direct_service

import math
import uuid

from datetime import datetime, timezone
from typing import List, Literal

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    status,
)
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.assignment_access import (
    ensure_coordinator_student_access,
    get_current_academic_term,
    student_coordinator_ids,
)
from app.core.security import get_current_user, require_role

from app.models.user import User, UserRole
from app.services import company_intake as intake_service
from app.models.company import Company
from app.models.application import Application, ApplicationStatus
from app.models.document import Document
from app.models.hte_supervisor_company import HTESupervisorCompany

from app.schemas.application import (
    ApplicationCreate,
    ApplicationUpdate,
    ApplicationResponse,
    StartScheduleInput,
    StartScheduleSummary,
)
from app.schemas.pagination import PaginatedResponse
from app.services.acceptance_letter import acceptance_state
from app.services.placement_letter import notify_company_letter, record_forwarding, student_letter_status
from app.services.notification_service import NotificationService
from app.services.deployment_service import DeploymentService, attendance_available, manila_today, start_schedule_for
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue


router = APIRouter()


def _to_response(
    application: Application,
    company_name: str | None,
    *,
    deployment: InternshipDeployment | None = None,
    include_return_reason: bool = False,
    student_view: bool = False,
    coordinator_name: str | None = None,
) -> ApplicationResponse:
    letter = acceptance_state(application)
    placement = application.placement_letter or {}
    schedule = start_schedule_for(application, deployment)
    if schedule and not include_return_reason:
        schedule = {key: val for key, val in schedule.items() if key != "return_reason"}
    return ApplicationResponse.model_validate(
        application
    ).model_copy(
        update={"start_schedule": StartScheduleSummary.model_validate(schedule) if schedule else None,
                "deployment_id": deployment.id if deployment else None,
                "deployment_status": deployment.status.value if deployment else None,
                "deployment_date": deployment.deployment_date if deployment else None,
                "acceptance_letter_status": letter["status"] if letter else None,
                "coordinator_id": application.endorsed_by,
                "coordinator_name": coordinator_name,
                "faculty_letter_id": placement.get("faculty_letter_id") if coordinator_name else None,
                "student_letter_status": student_letter_status(application) if student_view else None,
                "signed_placement_letter_available": bool(placement.get("sent_at") and not (student_view and placement.get("group_roster"))),
                "student_email": application.student.email if application.student else None, "company_name": company_name, "student_name": f"{application.student.first_name} {application.student.last_name}" if application.student else None}
    )


def _company_name_map(
    db: Session,
    items: List[Application],
) -> dict[str, str]:
    ids = {
        item.company_id
        for item in items
        if item.company_id
    }

    if not ids:
        return {}

    rows = (
        db.query(Company.id, Company.name)
        .filter(Company.id.in_(ids))
        .all()
    )

    return {
        company_id: name
        for company_id, name in rows
    }


def _paginate(query, page: int, limit: int):
    total = query.count()

    items = (
        query.offset((page - 1) * limit)
        .limit(limit)
        .all()
    )

    return items, total


def _current_term():
    return get_current_academic_term()


def _require_current_application(
    application: Application,
) -> None:
    academic_year, semester = _current_term()

    if (
        application.academic_year != academic_year
        or application.semester != semester
    ):
        raise HTTPException(
            status_code=403,
            detail=(
                "Historical or unclassified applications "
                "cannot be modified."
            ),
        )


def _require_hte_company_access(
    db: Session,
    actor: User,
    company_id: str,
) -> None:
    if actor.role != UserRole.HTE_SUPERVISOR:
        raise HTTPException(
            status_code=403,
            detail="HTE Supervisor access required",
        )

    assignment = (
        db.query(HTESupervisorCompany)
        .filter(
            HTESupervisorCompany.supervisor_id == actor.id,
            HTESupervisorCompany.company_id == company_id,
            HTESupervisorCompany.is_active.is_(True),
        )
        .first()
    )

    if assignment is None:
        raise HTTPException(
            status_code=403,
            detail=(
                "You are not authorized to manage "
                "applications for this company."
            ),
        )


def _validate_document_ownership(
    db: Session,
    document_id: str | None,
    student_id: str,
    field_label: str,
    expected_type: str,
    academic_year: str,
    semester: str,
) -> Document | None:
    if not document_id:
        return None

    doc = (
        db.query(Document)
        .filter(Document.id == document_id)
        .first()
    )

    if not doc:
        raise HTTPException(
            status_code=400,
            detail=f"{field_label}: document not found",
        )

    if doc.uploaded_by != student_id:
        raise HTTPException(
            status_code=403,
            detail=f"{field_label}: document does not belong to you",
        )

    doc_type = getattr(doc.type, "value", doc.type)

    if doc_type != expected_type:
        raise HTTPException(
            status_code=400,
            detail=f"{field_label}: incorrect document type",
        )

    if (
        doc.academic_year != academic_year
        or doc.semester != semester
    ):
        raise HTTPException(
            status_code=400,
            detail=f"{field_label}: document belongs to another term",
        )

    current = current_approved(db, student_id, academic_year, semester, doc.type)
    if current is None or current.id != doc.id:
        raise HTTPException(status_code=400, detail=f"Select the current approved {field_label.lower()} version for a new application.")

    if doc.verification_status != "verified":
        raise HTTPException(
            status_code=400,
            detail=f"{field_label}: document must be verified",
        )

    return doc


def _notify_application_status(
    db: Session,
    application: Application,
    new_status: ApplicationStatus,
    company_name: str,
) -> None:
    try:
        NotificationService.create_application_notification(
            db=db,
            user_id=application.student_id,
            application_id=application.id,
            status=new_status.value,
            company_name=company_name,
        )
    except Exception as exc:
        print(f"Application notification failed: {exc}")
        db.rollback()


def _get_application(
    db: Session,
    application_id: str,
    *,
    lock: bool = False,
) -> Application:
    query = db.query(Application).filter(
        Application.id == application_id
    )

    if lock:
        identity = db.query(Application.student_id).filter(Application.id == application_id).first()
        if identity:
            db.query(User).filter(User.id == identity[0]).with_for_update().first()
        query = query.populate_existing().with_for_update(
            of=Application,
        )

    application = query.first()

    if application is None:
        raise HTTPException(
            status_code=404,
            detail="Application not found",
        )

    return application


def _get_company_name(
    db: Session,
    company_id: str,
) -> str:
    company = (
        db.query(Company)
        .filter(Company.id == company_id)
        .first()
    )

    return company.name if company else "the company"


# ============================================================
# STUDENT: CREATE APPLICATION
# ============================================================

@router.post(
    "/",
    response_model=ApplicationResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_application(
    application_data: ApplicationCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=403,
            detail="Only students can apply",
        )

    academic_year, semester = _current_term()
    DeploymentService.require_application_eligibility(db, current_user.id, academic_year, semester)
    direct_service.require_no_direct_conflict(db, current_user.id, academic_year, semester)

    company = (
        db.query(Company)
        .filter(
            Company.id == application_data.company_id,
            Company.is_active.is_(True),
        )
        .first()
    )

    if company is None:
        raise HTTPException(
            status_code=404,
            detail="Active company not found",
        )

    existing = (
        db.query(Application)
        .filter(
            Application.student_id == current_user.id,
            Application.company_id == application_data.company_id,
            Application.academic_year == academic_year,
            Application.semester == semester,
            Application.status.in_([
                ApplicationStatus.PENDING,
                ApplicationStatus.REVIEWING,
                ApplicationStatus.ENDORSED,
                ApplicationStatus.INTERVIEW,
                ApplicationStatus.ACCEPTED,
            ]),
        )
        .first()
    )

    if existing:
        raise HTTPException(
            status_code=409,
            detail=(
                "You already have an active application "
                "with this company in the current semester."
            ),
        )

    intake_service.require_capacity(db, company.id, academic_year, semester, new_application=True)

    if not application_data.resume_id:
        raise HTTPException(422, "Select your current approved résumé.")

    _validate_document_ownership(
        db,
        application_data.resume_id,
        current_user.id,
        "Resume",
        "resume",
        academic_year,
        semester,
    )

    _validate_document_ownership(
        db,
        application_data.application_letter_id,
        current_user.id,
        "Application Letter",
        "application_letter",
        academic_year,
        semester,
    )

    positions = company.internship_positions or []
    if not positions:
        raise HTTPException(409, "This company has not published internship positions yet.")
    position = application_data.position.strip()
    if position not in positions:
        raise HTTPException(409, "That internship position is no longer available. Select a position listed by the company.")

    application = Application(
        id=str(uuid.uuid4()),
        student_id=current_user.id,
        company_id=company.id,
        academic_year=academic_year,
        semester=semester,
        position=position,
        cover_letter=application_data.cover_letter,
        resume_id=application_data.resume_id,
        application_letter_id=application_data.application_letter_id,
        placement_letter={},
        status=ApplicationStatus.PENDING,
    )

    try:
        db.add(application)
        db.commit()
        db.refresh(application)
    except Exception:
        db.rollback()
        raise

    _notify_application_status(
        db,
        application,
        ApplicationStatus.PENDING,
        company.name,
    )

    return _to_response(application, company.name)


# ============================================================
# STUDENT: OWN APPLICATIONS
# ============================================================

@router.get(
    "/",
    response_model=PaginatedResponse[ApplicationResponse],
)
async def get_my_applications(
    page: int = Query(1, ge=1),
    limit: int = Query(10, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=403,
            detail="Student access required",
        )

    query = (
        db.query(Application)
        .filter(Application.student_id == current_user.id)
        .order_by(Application.applied_date.desc())
    )

    items, total = _paginate(query, page, limit)
    companies = _company_name_map(db, items)
    from app.services import completion_service as completion
    certified = set()
    if items and completion.tables_available(db):
        certified = {row[0] for row in db.query(InternshipDeployment.application_id).join(
            completion.Case, completion.Case.deployment_id == InternshipDeployment.id,
        ).filter(InternshipDeployment.application_id.in_([item.id for item in items]),
                 completion.Case.status.in_(('company_confirmed', 'acknowledged', 'completed')),
                 completion.Case.company_confirmation.isnot(None)).all()}

    return PaginatedResponse[ApplicationResponse](
        items=[
            _to_response(
                application,
                companies.get(application.company_id),
                student_view=True,
            ).model_copy(update={"completion_certificate_available": application.id in certified})
            for application in items
        ],
        total=total,
        page=page,
        limit=limit,
        total_pages=math.ceil(total / limit),
    )


# ============================================================
# ADMIN: ALL APPLICATIONS
# ============================================================

@router.get(
    "/all",
    response_model=PaginatedResponse[ApplicationResponse],
)
async def get_all_applications(
    page: int = Query(1, ge=1),
    limit: int = Query(100, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    query = (
        db.query(Application)
        .order_by(Application.applied_date.desc())
    )

    items, total = _paginate(query, page, limit)
    companies = _company_name_map(db, items)

    return PaginatedResponse[ApplicationResponse](
        items=[
            _to_response(
                application,
                companies.get(application.company_id),
            )
            for application in items
        ],
        total=total,
        page=page,
        limit=limit,
        total_pages=math.ceil(total / limit),
    )


# ============================================================
# HTE: APPLICATIONS FOR ASSIGNED COMPANIES
# ============================================================

@router.get(
    "/hte",
    response_model=PaginatedResponse[ApplicationResponse],
)
async def get_hte_applications(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    focus_application: str | None = Query(None, max_length=36),
    coordinator_id: str | None = Query(None, max_length=36),
    company_id: str | None = Query(None, max_length=36),
    acceptance_eligible: bool = False,
    view: Literal["all", "applicants", "progress"] = "all",
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.HTE_SUPERVISOR:
        raise HTTPException(
            status_code=403,
            detail="HTE Supervisor access required",
        )

    academic_year, semester = _current_term()

    company_ids = (
        db.query(HTESupervisorCompany.company_id)
        .filter(
            HTESupervisorCompany.supervisor_id == current_user.id,
            HTESupervisorCompany.is_active.is_(True),
        )
    )

    query = (
        db.query(Application)
        .filter(
            Application.company_id.in_(company_ids),
            Application.academic_year == academic_year,
            Application.semester == semester,
            Application.status.in_([
                ApplicationStatus.ENDORSED,
                ApplicationStatus.INTERVIEW,
                ApplicationStatus.ACCEPTED,
                ApplicationStatus.REJECTED,
            ]),
        )
    )
    if company_id:
        query = query.filter(Application.company_id == company_id)
    if coordinator_id:
        query = query.filter(Application.endorsed_by == (None if coordinator_id == "unrecorded" else coordinator_id))
    if view != "all":
        query = query.filter(Application.status == ApplicationStatus.ACCEPTED if view == "progress"
                             else Application.status != ApplicationStatus.ACCEPTED)
    if acceptance_eligible:
        query = query.filter(
            Application.status.in_((ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW)) |
            ((Application.status == ApplicationStatus.ACCEPTED) &
             func.coalesce(Application.acceptance_letter["status"].as_string(), "missing").in_(("missing", "rejected")))
        )
    if focus_application:
        query = query.order_by(case((Application.id == focus_application, 0), else_=1))
    query = query.order_by(Application.applied_date.desc(), Application.id)
    items, total = _paginate(query, page, limit)
    companies = _company_name_map(db, items)
    deployments = {record.application_id: record for record in db.query(InternshipDeployment).filter(
        InternshipDeployment.application_id.in_([item.id for item in items]),
    )}

    coordinator_ids = {item.endorsed_by for item in items if item.endorsed_by}
    names = {user.id: " ".join(filter(None, (user.first_name, user.middle_name, user.last_name)))
             for user in db.query(User).filter(User.id.in_(coordinator_ids))}
    return PaginatedResponse[ApplicationResponse](
        items=[
            _to_response(
                application,
                companies.get(application.company_id),
                coordinator_name=names.get(application.endorsed_by),
                deployment=deployments.get(application.id),
                include_return_reason=True,
            )
            for application in items
        ],
        total=total,
        page=page,
        limit=limit,
        total_pages=math.ceil(total / limit),
    )


def company_predeployment_record(db, actor, application_id):
    if actor.role != UserRole.HTE_SUPERVISOR:
        raise HTTPException(403, "Company Supervisor access required.")
    application = _get_application(db, application_id)
    _require_hte_company_access(db, actor, application.company_id)
    _require_current_application(application)
    deployment = db.query(InternshipDeployment).filter_by(application_id=application.id).first()
    if application.status != ApplicationStatus.ACCEPTED or not deployment or deployment.status == DeploymentStatus.CANCELLED:
        raise HTTPException(404, "Internship progress is unavailable for this application.")
    return deployment


@router.get("/{application_id}/company-pre-deployment")
def company_predeployment(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    from app.services.company_predeployment import shared_documents

    deployment = company_predeployment_record(db, actor, application_id)
    checklist = DeploymentService.get_checklist(db, deployment)
    return {"deployment_id": deployment.id, "status": deployment.status.value, "deployment_date": deployment.deployment_date,
            "ready": checklist["ready_for_deployment"],
            "documents": [{"id": document.id, "label": label} for document, label in shared_documents(db, checklist)]}


@router.get("/{application_id}/company-pre-deployment/files/{document_id}")
def company_predeployment_file(application_id: str, document_id: str,
                               db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    from app.routers.documents import _document_file
    from app.services.company_predeployment import shared_documents

    deployment = company_predeployment_record(db, actor, application_id)
    checklist = DeploymentService.get_checklist(db, deployment)
    for document, _ in shared_documents(db, checklist):
        if document.id == document_id:
            return _document_file(document)
    raise HTTPException(404, "Approved document not available.")


@router.get('/eligibility')
def application_eligibility(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if current_user.role != UserRole.STUDENT:
        raise HTTPException(403, 'Student access required')
    year, semester = _current_term()
    reason = DeploymentService.application_blocker(db, current_user.id, year, semester)
    if not reason:
        try:
            direct_service.require_no_direct_conflict(db, current_user.id, year, semester)
        except HTTPException as error:
            if error.status_code != 409:
                raise
            reason = error.detail
    return {'allowed': reason is None, 'reason': reason, 'academic_year': year, 'semester': semester}


# ============================================================
# GET SINGLE APPLICATION
# ============================================================

@router.get(
    "/{application_id}",
    response_model=ApplicationResponse,
)
async def get_application(
    application_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    application = _get_application(db, application_id)

    if current_user.role == UserRole.COORDINATOR:
        ensure_coordinator_student_access(
            db,
            current_user,
            application.student_id,
            academic_year=application.academic_year,
            semester=application.semester,
            mode="read",
        )

    elif current_user.role == UserRole.HTE_SUPERVISOR:
        _require_hte_company_access(
            db,
            current_user,
            application.company_id,
        )

        if application.status not in (
            ApplicationStatus.ENDORSED,
            ApplicationStatus.INTERVIEW,
            ApplicationStatus.ACCEPTED,
            ApplicationStatus.REJECTED,
        ):
            raise HTTPException(
                status_code=403,
                detail="Application has not been endorsed",
            )

    elif (
        current_user.role != UserRole.ADMIN
        and current_user.id != application.student_id
    ):
        raise HTTPException(
            status_code=403,
            detail="Access denied",
        )

    deployment = db.query(InternshipDeployment).filter_by(application_id=application.id).first()
    response = _to_response(application, _get_company_name(db, application.company_id), deployment=deployment,
                            include_return_reason=current_user.role in (UserRole.COORDINATOR, UserRole.HTE_SUPERVISOR),
                            student_view=current_user.role == UserRole.STUDENT)
    if deployment and current_user.role == UserRole.STUDENT:
        from app.services import completion_service as completion
        if completion.tables_available(db):
            case = completion.case_for(db, deployment)
            response.completion_certificate_available = bool(
                case and case.status in ('company_confirmed', 'acknowledged', 'completed') and case.company_confirmation
            )
    return response


# ============================================================
# COORDINATOR: REVIEW AND ENDORSE
# HTE: INTERVIEW / ACCEPT / REJECT
# ============================================================

def prepare_coordinator_forwarding(db, application, actor):
    DeploymentService.require_application_eligibility(
        db, application.student_id, application.academic_year, application.semester, application.id)
    intake_service.require_placement_moa(db, application.company_id)
    direct_service.ensure_application_ready(db, application)
    record_forwarding(db, application, actor)
    application.endorsed_by = actor.id
    application.endorsed_at = datetime.now(timezone.utc).replace(tzinfo=None)


def accept_company_application(db, application, actor):
    """Accept one open application with its student and application rows locked."""
    if application.status not in (ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW):
        raise HTTPException(409, "Only forwarded or interviewed applicants can be accepted.")
    year, semester = application.academic_year, application.semester
    DeploymentService.require_application_eligibility(db, application.student_id, year, semester, application.id)
    direct_service.require_no_direct_conflict(db, application.student_id, year, semester, application.id)
    intake_service.require_capacity(db, application.company_id, year, semester, new_application=False)
    direct_service.ensure_application_ready(db, application)
    if db.query(Application.id).filter(
        Application.student_id == application.student_id, Application.academic_year == year,
        Application.semester == semester, Application.status == ApplicationStatus.ACCEPTED,
        Application.id != application.id,
    ).first():
        raise HTTPException(409, "Student already has an accepted application for this semester.")
    application.decided_by = actor.id
    application.decided_at = datetime.now(timezone.utc).replace(tzinfo=None)
    application.updated_date = application.decided_at
    application.status = ApplicationStatus.ACCEPTED
    if application.placement_letter is not None:
        application.acceptance_letter = {}
    direct_service.application_changed(db, application, actor.id)
    db.flush()
    DeploymentService.create_for_accepted_application(db, application)


@router.put(
    "/{application_id}",
    response_model=ApplicationResponse,
)
async def update_application_status(
    application_id: str,
    update_data: ApplicationUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role not in (
        UserRole.COORDINATOR,
        UserRole.HTE_SUPERVISOR,
    ):
        raise HTTPException(
            status_code=403,
            detail="Coordinator or HTE Supervisor access required",
        )

    updates = update_data.model_dump(exclude_unset=True)

    decline = current_user.role == UserRole.HTE_SUPERVISOR and updates.get("status") == ApplicationStatus.REJECTED
    reason = (updates.get("feedback") or "").strip() if decline else ""
    if (set(updates) - ({"status", "feedback"} if decline else {"status"})
            or updates.get("status") is None or (decline and not reason)):
        raise HTTPException(
            status_code=422,
            detail="Enter a reason for declining this application." if decline else "Only a valid application status may be updated",
        )

    try:
        application = _get_application(
            db,
            application_id,
            lock=True,
        )

        _require_current_application(application)

        requested_status = ApplicationStatus(
            updates["status"]
        )

        if current_user.role == UserRole.COORDINATOR:
            ensure_coordinator_student_access(
                db,
                current_user,
                application.student_id,
                mode="write",
                academic_year=application.academic_year,
                semester=application.semester,
            )

            allowed = {
                ApplicationStatus.PENDING: {
                    ApplicationStatus.REVIEWING,
                    ApplicationStatus.ENDORSED,
                    ApplicationStatus.REJECTED,
                },
                ApplicationStatus.REVIEWING: {
                    ApplicationStatus.ENDORSED,
                    ApplicationStatus.REJECTED,
                },
            }

            if requested_status not in allowed.get(
                application.status, set()
            ):
                raise HTTPException(
                    status_code=409,
                    detail="Invalid Coordinator status transition",
                )

            if requested_status == ApplicationStatus.REVIEWING:
                DeploymentService.require_application_eligibility(db, application.student_id,
                    application.academic_year, application.semester, application.id)

            if requested_status == ApplicationStatus.ENDORSED:
                prepare_coordinator_forwarding(db, application, current_user)
                if application.placement_letter is not None:
                    notify_company_letter(db, application)

        else:
            _require_hte_company_access(
                db,
                current_user,
                application.company_id,
            )

            allowed = {
                ApplicationStatus.ENDORSED: {
                    ApplicationStatus.INTERVIEW,
                    ApplicationStatus.ACCEPTED,
                    ApplicationStatus.REJECTED,
                },
                ApplicationStatus.INTERVIEW: {
                    ApplicationStatus.ACCEPTED,
                    ApplicationStatus.REJECTED,
                },
            }

            if requested_status not in allowed.get(
                application.status, set()
            ):
                raise HTTPException(
                    status_code=409,
                    detail="Invalid HTE application status transition",
                )

            if requested_status == ApplicationStatus.INTERVIEW:
                DeploymentService.require_application_eligibility(db, application.student_id,
                    application.academic_year, application.semester, application.id)
                direct_service.ensure_application_ready(db, application)
            if requested_status == ApplicationStatus.REJECTED:
                application.decided_by = current_user.id
                application.decided_at = datetime.now(timezone.utc).replace(tzinfo=None)

        if decline:
            application._company_decline_notified = True
            application.feedback = reason
            recipients = student_coordinator_ids(db, application.student_id, application.academic_year, application.semester)
            enqueue(db, set(recipients) | {application.student_id}, "application", "Application declined by company",
                    reason, {"source": "company_application_decision", "application_id": application.id, "status": "rejected"})

        if requested_status == ApplicationStatus.ACCEPTED:
            accept_company_application(db, application, current_user)
        else:
            application.status = requested_status
            direct_service.application_changed(db, application, current_user.id)
            application.updated_date = func.now()

        db.commit()
        db.refresh(application)

    except Exception:
        db.rollback()
        raise

    company_name = _get_company_name(
        db,
        application.company_id,
    )

    if not decline and (requested_status != ApplicationStatus.ENDORSED or application.placement_letter is None):
        _notify_application_status(db, application, application.status, company_name)

    return _to_response(application, company_name)


# ============================================================
# STUDENT: WITHDRAW APPLICATION
# ============================================================

@router.post("/{application_id}/withdraw")
async def withdraw_application(
    application_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        application = _get_application(
            db,
            application_id,
            lock=True,
        )

        if application.student_id != current_user.id:
            raise HTTPException(
                status_code=403,
                detail="You can only withdraw your own applications",
            )

        _require_current_application(application)

        if application.status in (
            ApplicationStatus.ACCEPTED,
            ApplicationStatus.REJECTED,
            ApplicationStatus.WITHDRAWN,
        ):
            raise HTTPException(
                status_code=409,
                detail="Cannot withdraw this application",
            )

        application.status = ApplicationStatus.WITHDRAWN
        direct_service.application_changed(db, application, current_user.id)
        application.updated_date = func.now()

        db.commit()
        db.refresh(application)

    except Exception:
        db.rollback()
        raise

    _notify_application_status(
        db,
        application,
        ApplicationStatus.WITHDRAWN,
        _get_company_name(db, application.company_id),
    )

    return {"message": "Application withdrawn successfully"}


@router.get("/{application_id}/attachments/{kind}")
async def get_application_attachment(application_id: str, kind: str, db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    from pathlib import Path
    from fastapi.responses import FileResponse
    from app.core.config import settings
    application = _get_application(db, application_id)
    own_attachment = current_user.role == UserRole.STUDENT and kind in ("placement_letter", "resume", "application_letter")
    if own_attachment:
        if application.student_id != current_user.id:
            raise HTTPException(404, "Attachment not found")
    else:
        _require_current_application(application)
        _require_hte_company_access(db, current_user, application.company_id)
    if not own_attachment and application.status not in (ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW, ApplicationStatus.ACCEPTED, ApplicationStatus.REJECTED):
        raise HTTPException(status_code=403, detail="Application has not been endorsed")
    if kind == "placement_letter":
        from app.core.file_storage import stored_file
        letter = application.placement_letter or {}
        if not letter.get("sent_at") or not letter.get("signed_file") or (own_attachment and letter.get("group_roster")):
            raise HTTPException(404, "Attachment not found")
        return FileResponse(stored_file(letter["signed_file"], "uploads/placement_letters"),
                            filename="signed-letter-of-intent-and-endorsement.pdf", media_type="application/pdf",
                            headers={"Cache-Control": "private, no-store"})
    if kind not in ("resume", "application_letter"):
        raise HTTPException(status_code=422, detail="Unknown attachment")
    document = getattr(application, kind)
    if document is None or document.uploaded_by != application.student_id or (document.academic_year, document.semester) != (application.academic_year, application.semester):
        raise HTTPException(status_code=404, detail="Attachment not found")
    root = Path(settings.ASSET_DIR).resolve()
    candidate = (root / document.file_path.replace("\\", "/")).resolve()
    if not candidate.is_relative_to(root) or not candidate.is_file():
        raise HTTPException(status_code=404, detail="Attachment not found")
    return FileResponse(candidate, filename=document.display_filename or candidate.name, headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"})


@router.put("/{application_id}/start-schedule", response_model=StartScheduleSummary)
def save_start_schedule(application_id: str, payload: StartScheduleInput,
                        db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if current_user.role != UserRole.HTE_SUPERVISOR:
        raise HTTPException(403, "Company supervisor access required.")
    application = _get_application(db, application_id, lock=True)
    _require_hte_company_access(db, current_user, application.company_id)
    _require_current_application(application)
    if application.status != ApplicationStatus.ACCEPTED:
        raise HTTPException(409, "Accept the student before proposing a start date.")
    deployment = db.query(InternshipDeployment).filter_by(application_id=application.id).first()
    if deployment and deployment.status != DeploymentStatus.PRE_DEPLOYMENT:
        raise HTTPException(409, "The start date can only be changed before deployment approval.")
    updated = {
        "start_date": payload.start_date.isoformat(),
        "reporting_instructions": payload.reporting_instructions.strip(),
    }
    previous = application.start_schedule
    if previous and previous.get("status", "proposed") == "proposed" and all(previous.get(key) == value for key, value in updated.items()):
        return previous
    if payload.start_date < manila_today():
        raise HTTPException(422, "Choose today or a future date in Philippine time.")

    scope = NotificationScope(db)
    date_label = payload.start_date.strftime("%B %d, %Y").replace(" 0", " ")
    title = "Internship start date proposed" if not previous else "Internship start proposal updated"
    student_name = f"{application.student.first_name} {application.student.last_name}"
    data = {
        "source": "deployment_review", "application_id": application.id,
        "company_id": application.company_id, "student_id": application.student_id,
        "deployment_id": deployment.id if deployment else None,
    }
    application.start_schedule = {
        **updated, "updated_at": datetime.now(timezone.utc).isoformat(), "updated_by": current_user.id,
        "status": "proposed",
    }
    enqueue(db, scope.coordinators[application.student_id], "application", title,
            f"The company proposed {date_label} for {student_name}. Review the start date in Deployment approval.",
            data, scope=scope)
    db.commit()
    return application.start_schedule


@router.get('/{application_id}/journey')
def get_application_journey(application_id: str, db: Session = Depends(get_db),
                            current_user: User = Depends(get_current_user)):
    application = _get_application(db, application_id)
    if current_user.role != UserRole.STUDENT or application.student_id != current_user.id:
        raise HTTPException(404, 'Application not found')
    from app.services.placement_letter import letter_state
    endorsement = letter_state(db, application)
    document = db.get(Document, endorsement['document_id']) if endorsement['document_id'] else None
    endorsement['review_notes'] = document.review_notes if document else None
    deployment = db.query(InternshipDeployment).filter_by(application_id=application.id).first()
    checklist = DeploymentService.get_checklist(db, deployment) if deployment else None
    acceptance = acceptance_state(application)
    if application.status in (ApplicationStatus.REJECTED, ApplicationStatus.WITHDRAWN):
        stage = application.status.value
    elif deployment and deployment.status == DeploymentStatus.CANCELLED:
        stage = 'cancelled'
    elif deployment and deployment.status == DeploymentStatus.COMPLETED:
        stage = 'completed'
    elif deployment and deployment.status == DeploymentStatus.DEPLOYED:
        stage = 'deployed' if attendance_available(deployment) else 'start_scheduled'
    elif application.status == ApplicationStatus.ACCEPTED:
        stage = 'deployment_approval' if checklist and checklist['ready_for_deployment'] else 'pre_deployment'
    elif application.status in (ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW):
        stage = 'company_review'
    elif endorsement.get('combined'):
        stage = 'coordinator_letter'
    elif endorsement['ready']:
        stage = 'coordinator_review'
    elif endorsement['status'] in ('missing', 'rejected', 'approval_revoked'):
        stage = 'upload_endorsement'
    else:
        stage = 'endorsement_review'
    schedule = start_schedule_for(application, deployment)
    if schedule:
        schedule = {key: val for key, val in schedule.items() if key != "return_reason"}
    return {'stage': stage, 'application_status': application.status.value,
            'academic_year': application.academic_year, 'semester': application.semester,
            'is_current_term': (application.academic_year, application.semester) == _current_term(),
            'endorsement': endorsement, 'acceptance_letter': acceptance, 'checklist': checklist,
            'start_schedule': StartScheduleSummary.model_validate(schedule) if schedule else None,
            'deployment_id': deployment.id if deployment else None,
            'deployment_status': deployment.status.value if deployment else None}
