"""Current-term access rules for the general student document uploader."""

from fastapi import HTTPException
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.application import Application, ApplicationStatus
from app.models.document import DocumentType
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.services.deployment_service import DeploymentService

APPLICATION_TYPES = (DocumentType.RESUME, DocumentType.APPLICATION_LETTER)
PRE_DEPLOYMENT_TYPES = (
    *(kind for kind in DeploymentService.REQUIRED_DOCUMENTS
      if kind not in DeploymentService.LEGACY_PLAN_CONTRACT_TYPES),
    DocumentType.INTERNSHIP_PLAN_CONTRACT,
    DocumentType.REQUIREMENTS,
    DocumentType.DOCUMENT,
    DocumentType.TRANSCRIPT,
    DocumentType.USER_ID,
)
PRE_DEPLOYMENT_LOCKED = "Pre-deployment uploads open after the company accepts you in AIMS."


def available_student_upload_types(db: Session, student_id: str, year: str, semester: str) -> tuple[DocumentType, ...]:
    applications = db.query(Application.id).filter_by(
        student_id=student_id, academic_year=year, semester=semester,
    )
    accepted = applications.outerjoin(
        InternshipDeployment, InternshipDeployment.application_id == Application.id,
    ).filter(
        Application.status == ApplicationStatus.ACCEPTED,
        or_(
            InternshipDeployment.id.is_(None),
            InternshipDeployment.status.in_((DeploymentStatus.PRE_DEPLOYMENT, DeploymentStatus.DEPLOYED)),
        ),
    ).first()
    legacy_endorsement = applications.filter(
        Application.placement_letter.is_(None),
        Application.status.in_((ApplicationStatus.PENDING, ApplicationStatus.REVIEWING,
                                 ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW)),
    ).first()
    return (
        *APPLICATION_TYPES,
        *(PRE_DEPLOYMENT_TYPES if accepted else ()),
        *((DocumentType.ENDORSEMENT_LETTER,) if legacy_endorsement else ()),
    )


def require_student_upload_type(db: Session, student_id: str, year: str, semester: str, kind: DocumentType) -> None:
    if kind in APPLICATION_TYPES:
        return
    if kind in (DocumentType.ACCEPTANCE_LETTER, DocumentType.CERTIFICATE_OF_COMPLETION):
        raise HTTPException(409, "Upload this document from its application or completion record.")
    if kind in DeploymentService.LEGACY_PLAN_CONTRACT_TYPES:
        raise HTTPException(422, "Submit the Internship Plan and Internship Contract together as one signed PDF.")
    if kind in available_student_upload_types(db, student_id, year, semester):
        return
    if kind in PRE_DEPLOYMENT_TYPES:
        raise HTTPException(409, PRE_DEPLOYMENT_LOCKED)
    raise HTTPException(409, "This document type is unavailable for your current placement.")
