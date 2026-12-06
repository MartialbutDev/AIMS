"""Company visibility and readiness alerts for pre-deployment."""

from sqlalchemy import inspect

from app.models.document import Document, DocumentType
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment
from app.models.internship_reminder import InternshipReminderReceipt
from app.models.user import User, UserRole
from app.services.deployment_service import DeploymentService
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue


def shared_documents(db, checklist):
    approved = {item["document_id"]: item["label"] for item in checklist["items"]
                if item["document_id"] and item["status"] == "verified"}
    if not approved:
        return []
    return [(document, approved[document.id]) for document in db.query(Document).join(
        User, User.id == Document.reviewed_by,
    ).filter(Document.id.in_(approved), Document.reviewed_at.is_not(None),
             User.role == UserRole.COORDINATOR).order_by(Document.type, Document.id)]


def notify_company_if_ready(db, student_id, academic_year, semester, *, document_type=None):
    if document_type is not None and document_type not in (*DeploymentService.REQUIRED_DOCUMENTS, DocumentType.INTERNSHIP_PLAN_CONTRACT):
        return
    # Serialize the final checklist checks across document and Acceptance Letter reviews.
    deployment = db.query(InternshipDeployment).filter_by(
        student_id=student_id, academic_year=academic_year, semester=semester,
        status=DeploymentStatus.PRE_DEPLOYMENT,
    ).with_for_update().first()
    if not deployment or not inspect(db.connection()).has_table(InternshipReminderReceipt.__tablename__):
        return
    kind = "company_predeployment"
    period = deployment.created_at.date()
    if db.get(InternshipReminderReceipt, (deployment.id, kind, period)):
        return
    db.flush()
    if not DeploymentService.get_checklist(db, deployment)["ready_for_deployment"]:
        return
    scope = NotificationScope(db)
    recipients = scope.supervisors[deployment.company_id]
    if not recipients:
        return
    student = scope.users.get(student_id)
    name = " ".join(filter(None, (student.first_name, student.last_name))) if student else "An applicant"
    db.add(InternshipReminderReceipt(deployment_id=deployment.id, kind=kind, period=period))
    enqueue(db, recipients, "application", "Pre-deployment requirements complete",
            f"{name} completed the pre-deployment requirements. Open Internship progress to review the available approved documents.",
            {"source": "company_predeployment", "application_id": deployment.application_id,
             "deployment_id": deployment.id}, scope=scope)
