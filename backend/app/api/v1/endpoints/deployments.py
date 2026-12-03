
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.endpoints.document_templates import (
    official_contract_for_deployment, official_contract_revisions, schema_ready,
)
from app.models.document_template import DocumentTemplateSeries, PlacementContractTemplate
from app.core.database import get_db
from app.core.security import get_current_user
from app.core.assignment_access import (
    ensure_coordinator_student_access,
    get_current_academic_term,
)
from app.models.user import User, UserRole
from app.models.application import Application, ApplicationStatus
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.services.deployment_service import DeploymentService, attendance_available, start_schedule_for
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue


router = APIRouter()


class ConfirmDeploymentRequest(BaseModel):
    deployment_date: date


def serialize_deployment(db: Session, deployment):
    checklist = DeploymentService.get_checklist(db, deployment)
    schedule = start_schedule_for(db.get(Application, deployment.application_id), deployment)

    return {
        "id": deployment.id,
        "application_id": deployment.application_id,
        "student_id": deployment.student_id,
        "company_id": deployment.company_id,
        "academic_year": deployment.academic_year,
        "semester": deployment.semester,
        "status": deployment.status.value,
        "confirmed_by": deployment.confirmed_by,
        "confirmed_at": deployment.confirmed_at,
        "deployment_date": deployment.deployment_date,
        "attendance_available": attendance_available(deployment),
        "reporting_instructions": schedule["reporting_instructions"] if schedule and schedule.get("status") == "confirmed" else None,
        "checklist": checklist,
        "contract_template": official_contract_for_deployment(db, deployment),
    }


def authorize_deployment_access(
    db: Session,
    deployment: InternshipDeployment,
    actor: User,
):
    if actor.role == UserRole.STUDENT:
        if deployment.student_id != actor.id:
            raise HTTPException(
                status_code=403,
                detail="Access denied",
            )

    elif actor.role == UserRole.COORDINATOR:
        ensure_coordinator_student_access(
            db,
            actor,
            deployment.student_id,
            academic_year=deployment.academic_year,
            semester=deployment.semester,
            mode="read",
        )

    elif actor.role != UserRole.ADMIN:
        raise HTTPException(
            status_code=403,
            detail="Access denied",
        )


@router.get("/my")
def get_my_deployment(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.STUDENT:
        raise HTTPException(
            status_code=403,
            detail="Student access required",
        )

    year, semester = get_current_academic_term()

    deployment = (
        db.query(InternshipDeployment)
        .filter(
            InternshipDeployment.student_id == current_user.id,
            InternshipDeployment.academic_year == year,
            InternshipDeployment.semester == semester,
        )
        .order_by(InternshipDeployment.created_at.desc())
        .first()
    )

    if deployment is None:
        return {
            "deployment": None,
            "message": "No internship deployment found",
        }

    return {
        "deployment": serialize_deployment(db, deployment),
    }


@router.get("/student/{student_id}/approval")
def get_student_deployment_approval(
    student_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if current_user.role != UserRole.COORDINATOR:
        raise HTTPException(403, 'Coordinator access required')
    year, semester = get_current_academic_term()
    ensure_coordinator_student_access(db, current_user, student_id,
        academic_year=year, semester=semester, mode='read')
    student = db.get(User, student_id)
    if not student or student.role != UserRole.STUDENT:
        raise HTTPException(404, 'Student not found')
    records = db.query(InternshipDeployment).filter(
        InternshipDeployment.student_id == student_id,
        InternshipDeployment.academic_year == year,
        InternshipDeployment.semester == semester,
    ).order_by(InternshipDeployment.created_at.desc(), InternshipDeployment.id).all()
    from app.models.application import Application, ApplicationStatus
    accepted = db.query(Application.id).filter(Application.student_id == student_id,
        Application.academic_year == year, Application.semester == semester,
        Application.status == ApplicationStatus.ACCEPTED).count()
    return {'academic_year': year, 'semester': semester, 'accepted_application_count': accepted,
            'items': [{**serialize_deployment(db, record),
                       'approval': DeploymentService.get_approval(db, record, current_user)} for record in records]}


@router.get("/{deployment_id}")
def get_deployment(
    deployment_id: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    deployment = (
        db.query(InternshipDeployment)
        .filter(InternshipDeployment.id == deployment_id)
        .first()
    )

    if deployment is None:
        raise HTTPException(
            status_code=404,
            detail="Deployment not found",
        )

    authorize_deployment_access(
        db,
        deployment,
        current_user,
    )

    return serialize_deployment(db, deployment)


class ReturnStartDateRequest(BaseModel):
    expected_start_date: date
    reason: str = Field(min_length=1, max_length=500)


@router.post("/{deployment_id}/return-start-date")
def return_start_date(deployment_id: str, payload: ReturnStartDateRequest,
                      db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if current_user.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    identity = db.query(InternshipDeployment.student_id).filter_by(id=deployment_id).first()
    if identity is None:
        raise HTTPException(404, "Deployment not found.")
    db.query(User.id).filter_by(id=identity[0]).with_for_update().one()
    deployment = db.query(InternshipDeployment).filter_by(id=deployment_id).with_for_update().one()
    ensure_coordinator_student_access(db, current_user, deployment.student_id,
        academic_year=deployment.academic_year, semester=deployment.semester, mode="write")
    application = db.get(Application, deployment.application_id, populate_existing=True)
    schedule = application.start_schedule if application else None
    if (deployment.status != DeploymentStatus.PRE_DEPLOYMENT or not application
            or application.status != ApplicationStatus.ACCEPTED or not schedule
            or schedule.get("status", "proposed") != "proposed"
            or schedule.get("start_date") != payload.expected_start_date.isoformat()):
        raise HTTPException(409, "The start proposal changed. Refresh before returning it.")
    reason = payload.reason.strip()
    if not reason:
        raise HTTPException(422, "Enter a reason for the new date.")
    application.start_schedule = {**schedule, "status": "returned", "return_reason": reason,
                                  "updated_at": datetime.now(timezone.utc).isoformat()}
    scope = NotificationScope(db)
    enqueue(db, scope.supervisors[deployment.company_id], "application", "Internship start date needs correction",
            "Open the applicant record to see the coordinator’s feedback and propose a revised start date.",
            {"source": "deployment_review", "application_id": application.id,
             "deployment_id": deployment.id, "student_id": deployment.student_id}, scope=scope)
    db.commit()
    return {"message": "Start date returned to the company."}


class SelectContractTemplateRequest(BaseModel):
    series_id: str = Field(min_length=1, max_length=36)


@router.put("/{deployment_id}/contract-template", dependencies=[Depends(schema_ready)])
def select_contract_template(deployment_id: str, payload: SelectContractTemplateRequest,
                             db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    if current_user.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    identity = db.query(InternshipDeployment.student_id).filter_by(id=deployment_id).first()
    if identity is None:
        raise HTTPException(404, "Deployment not found.")
    db.query(User.id).filter_by(id=identity[0]).with_for_update().one()
    deployment = db.query(InternshipDeployment).filter_by(id=deployment_id).with_for_update().one()
    ensure_coordinator_student_access(db, current_user, deployment.student_id,
        academic_year=deployment.academic_year, semester=deployment.semester, mode="write")
    application = db.get(Application, deployment.application_id, populate_existing=True)
    if (deployment.status != DeploymentStatus.PRE_DEPLOYMENT or not application
            or application.status != ApplicationStatus.ACCEPTED):
        raise HTTPException(409, "Select a contract template during pre-deployment after company acceptance.")
    series = db.query(DocumentTemplateSeries).filter_by(id=payload.series_id).with_for_update().first()
    if series is None or not official_contract_revisions(db).filter(DocumentTemplateSeries.id == series.id).first():
        raise HTTPException(404, "Choose a current Career Center contract template.")
    selection = db.get(PlacementContractTemplate, deployment.id)
    if selection:
        selection.series_id = series.id
    else:
        db.add(PlacementContractTemplate(deployment_id=deployment.id, series_id=series.id))
    db.flush()
    template = official_contract_for_deployment(db, deployment)
    db.commit()
    return {"contract_template": template}


@router.post("/{deployment_id}/confirm")
def confirm_deployment(
    deployment_id: str,
    payload: ConfirmDeploymentRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        deployment = DeploymentService.confirm_deployment(
            db=db,
            deployment_id=deployment_id,
            actor=current_user,
            deployment_date=payload.deployment_date,
        )

        return {
            "message": "Internship deployment confirmed",
            "deployment": serialize_deployment(db, deployment),
        }

    except Exception:
        db.rollback()
        raise
