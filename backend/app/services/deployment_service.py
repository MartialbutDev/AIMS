from app.services.acceptance_letter import acceptance_state
from app.services.document_version_service import effective_documents
from app.services.company_intake import require_placement_moa
from app.services.partnership_service import moa_state

import uuid
from datetime import date, datetime, timedelta, timezone

from fastapi import HTTPException
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.core.assignment_access import (
    ensure_coordinator_student_access,
    get_current_academic_term,
)
from app.models.application import Application, ApplicationStatus
from app.models.document import Document, DocumentType
from app.models.internship_deployment import (
    InternshipDeployment,
    DeploymentStatus,
)
from app.models.user import User, UserRole


def manila_today() -> date:
    return datetime.now(timezone(timedelta(hours=8))).date()


def attendance_available(deployment) -> bool:
    return bool(deployment.status == DeploymentStatus.DEPLOYED and deployment.confirmed_by
                and deployment.confirmed_at and deployment.deployment_date
                and deployment.deployment_date <= manila_today())


def start_schedule_for(application, deployment=None):
    schedule = application.start_schedule if application else None
    if deployment and deployment.confirmed_at and deployment.deployment_date:
        confirmed = deployment.deployment_date.isoformat()
        instructions = (schedule or {}).get("reporting_instructions", "") if (schedule or {}).get("start_date") == confirmed else ""
        return {"start_date": confirmed, "status": "confirmed", "reporting_instructions": instructions,
                "updated_at": deployment.confirmed_at}
    return schedule


class DeploymentService:
    # Initial checklist. Confirm final mandatory documents
    # against CITC's approved internship requirements.
    REQUIRED_DOCUMENTS = {
        DocumentType.ORIENTATION: "Orientation Certificate",
        DocumentType.WAIVER: "Waiver",
        DocumentType.MEDICAL_CERTIFICATE: "Medical Certificate",
        DocumentType.INTERNSHIP_PLAN: "Internship Plan",
        DocumentType.INTERNSHIP_CONTRACT: "Internship Contract",
    }

    LEGACY_PLAN_CONTRACT_TYPES = (DocumentType.INTERNSHIP_PLAN, DocumentType.INTERNSHIP_CONTRACT)
    PLAN_CONTRACT_LABEL = "Internship Plan & Internship Contract"

    @staticmethod
    def application_blocker(db: Session, student_id: str, year: str, semester: str,
                            exclude_application_id: str | None = None) -> str | None:
        query = db.query(InternshipDeployment).filter(
            InternshipDeployment.student_id == student_id,
            or_(InternshipDeployment.status == DeploymentStatus.DEPLOYED,
                and_(InternshipDeployment.academic_year == year,
                     InternshipDeployment.semester == semester,
                     InternshipDeployment.status.in_([DeploymentStatus.PRE_DEPLOYMENT, DeploymentStatus.COMPLETED]))),
        )
        if exclude_application_id:
            query = query.filter(InternshipDeployment.application_id != exclude_application_id)
        placement = query.first()
        if placement:
            if placement.status == DeploymentStatus.DEPLOYED:
                return 'You are already deployed to an internship. You cannot apply to another company while it is active.'
            if placement.status == DeploymentStatus.COMPLETED:
                return 'You have already completed an internship for this semester.'
            return 'You already have an accepted placement for this semester. Complete your pre-deployment requirements.'
        accepted = db.query(Application.id).filter_by(student_id=student_id, academic_year=year,
                                                     semester=semester, status=ApplicationStatus.ACCEPTED)
        if exclude_application_id:
            accepted = accepted.filter(Application.id != exclude_application_id)
        if accepted.first():
            return 'You already have an accepted application for this semester.'
        return None

    @classmethod
    def require_application_eligibility(cls, db: Session, student_id: str, year: str, semester: str,
                                        exclude_application_id: str | None = None) -> None:
        db.query(User).filter(User.id == student_id).with_for_update().one()
        reason = cls.application_blocker(db, student_id, year, semester, exclude_application_id)
        if reason:
            raise HTTPException(409, reason)

    @staticmethod
    def _enum_value(value):
        return getattr(value, "value", value)

    @classmethod
    def get_checklist(cls, db: Session, deployment):
        required_documents = cls.REQUIRED_DOCUMENTS
        checklist_documents = required_documents
        if deployment.status != DeploymentStatus.PRE_DEPLOYMENT:
            # Preserve existing deployments and keep their contracts available for review.
            required_documents = {kind: label for kind, label in required_documents.items()
                                  if kind not in {DocumentType.ORIENTATION, DocumentType.INTERNSHIP_CONTRACT}}
            checklist_documents = {
                **required_documents,
                DocumentType.INTERNSHIP_CONTRACT: cls.REQUIRED_DOCUMENTS[DocumentType.INTERNSHIP_CONTRACT],
            }
        documents = (
            db.query(Document)
            .filter(
                Document.uploaded_by == deployment.student_id,
                Document.academic_year == deployment.academic_year,
                Document.semester == deployment.semester,
                Document.type.in_((*checklist_documents, DocumentType.INTERNSHIP_PLAN_CONTRACT)),
            )
            .order_by(
                Document.created_at.desc(),
                Document.id.desc(),
            )
            .all()
        )

        latest = {document.type: document for document in effective_documents(db, documents)}

        combined = latest.get(DocumentType.INTERNSHIP_PLAN_CONTRACT)
        legacy_verified = all(
            kind in latest and latest[kind].verification_status == "verified"
            for kind in cls.LEGACY_PLAN_CONTRACT_TYPES
        )
        if (combined and combined.verification_status == "verified") or (
            deployment.status == DeploymentStatus.PRE_DEPLOYMENT and not legacy_verified
        ):
            checklist_documents = {
                kind: label for kind, label in checklist_documents.items()
                if kind not in cls.LEGACY_PLAN_CONTRACT_TYPES
            }
            checklist_documents[DocumentType.INTERNSHIP_PLAN_CONTRACT] = cls.PLAN_CONTRACT_LABEL
            required_documents = {
                kind: label for kind, label in required_documents.items()
                if kind not in cls.LEGACY_PLAN_CONTRACT_TYPES
            }
            required_documents[DocumentType.INTERNSHIP_PLAN_CONTRACT] = cls.PLAN_CONTRACT_LABEL
        checklist = []

        for document_type, label in checklist_documents.items():
            document = latest.get(document_type)

            checklist.append({
                "document_type": document_type.value,
                "label": label,
                "required": document_type in required_documents,
                "document_id": document.id if document else None,
                "status": (
                    cls._enum_value(document.verification_status)
                    if document
                    else "missing"
                ),
            })

        ready = all(
            item["status"] == "verified"
            for item in checklist if item["required"]
        )

        application = db.get(Application, deployment.application_id)
        acceptance = acceptance_state(
            application, include_unrecorded=deployment.status == DeploymentStatus.PRE_DEPLOYMENT,
        ) if application else None
        return {
            "items": checklist,
            "documents_ready": ready,
            "ready_for_deployment": ready and acceptance is not None and acceptance["status"] == "verified",
            "acceptance_letter_status": acceptance["status"] if acceptance else None,
        }

    @classmethod
    def get_approval(cls, db: Session, deployment, actor: User):
        """One read-only eligibility snapshot, also rechecked by confirmation."""
        from app.models.company import Company
        from app.services import direct_placement_service as direct_service
        year, semester = get_current_academic_term()
        checks = []
        def check(code, label, passed):
            checks.append({"code": code, "label": label, "passed": bool(passed)})
        can_approve = actor.role == UserRole.COORDINATOR
        if can_approve:
            try:
                ensure_coordinator_student_access(db, actor, deployment.student_id,
                    academic_year=deployment.academic_year, semester=deployment.semester, mode="write")
            except HTTPException as error:
                if error.status_code not in (403, 404): raise
                can_approve = False
        check('authority', 'Active coordinator designation and current-term student assignment', can_approve)
        check('term', 'Deployment belongs to the current academic term',
              (deployment.academic_year, deployment.semester) == (year, semester))
        check('status', 'Awaiting official deployment confirmation', deployment.status == DeploymentStatus.PRE_DEPLOYMENT)
        student = db.get(User, deployment.student_id)
        check('student', 'Student account is active', student and student.is_active and student.role == UserRole.STUDENT)
        application = db.get(Application, deployment.application_id)
        matches = application and application.status == ApplicationStatus.ACCEPTED and (
            application.student_id, application.company_id, application.academic_year, application.semester
        ) == (deployment.student_id, deployment.company_id, deployment.academic_year, deployment.semester)
        check('acceptance', 'Company accepted the matching internship application', matches)
        from app.services.placement_letter import letter_state
        letter = letter_state(db, application) if application else {}
        check('endorsement', 'Placement endorsement is recorded',
              letter.get('ready') and (not letter.get('combined') or letter.get('sent_at')))
        conflict = db.query(InternshipDeployment.id).filter(
            InternshipDeployment.student_id == deployment.student_id,
            InternshipDeployment.academic_year == deployment.academic_year,
            InternshipDeployment.semester == deployment.semester,
            InternshipDeployment.id != deployment.id,
            InternshipDeployment.status != DeploymentStatus.CANCELLED).first()
        check('unique', 'No conflicting internship deployment in this term', not conflict)
        company = db.get(Company, deployment.company_id)
        moa = moa_state(company)
        for item in moa['checks']:
            check('moa', item['label'], item['passed'])
        direct = None
        if direct_service.available(db):
            from app.models.direct_placement import DirectPlacement
            direct = db.query(DirectPlacement).filter(DirectPlacement.application_id == deployment.application_id).first()
        if direct:
            cleared = True
            try:
                direct_service.ensure_application_ready(db, application) if application else None
                cleared = bool(application)
            except HTTPException as error:
                if error.status_code != 409: raise
                cleared = False
            check('direct', 'Direct placement has student acknowledgement, partnership clearance and valid coordinator assignment', cleared)
        checklist = cls.get_checklist(db, deployment)
        named_checks = {DocumentType.ORIENTATION.value, DocumentType.INTERNSHIP_CONTRACT.value,
                        DocumentType.INTERNSHIP_PLAN_CONTRACT.value}
        other_documents_verified = True
        for item in checklist['items']:
            if not item['required']:
                continue
            verified = item['status'] == 'verified'
            if item['document_type'] in named_checks:
                check(item['document_type'], f"{item['label']} is verified", verified)
            else:
                other_documents_verified = other_documents_verified and verified
        check('documents', 'Other required pre-deployment documents are verified', other_documents_verified)
        check('acceptance_letter', 'Company Acceptance Letter is verified', checklist['acceptance_letter_status'] == 'verified')
        dates = [value for value in [company.moa_signed_at if company else None,
                 company.moa_effective_at if company else None] if value]
        if application and application.decided_at:
            dates.append((application.decided_at.replace(tzinfo=timezone.utc).astimezone(timezone(timedelta(hours=8)))).date())
        if direct and direct.student_decided_at:
            dates.append((direct.student_decided_at.replace(tzinfo=timezone.utc).astimezone(timezone(timedelta(hours=8)))).date())
        today = manila_today()
        schedule = start_schedule_for(application, deployment)
        proposal_required = bool(schedule or (application and application.placement_letter is not None))
        minimum = max(dates, default=None)
        expiry = company.moa_expires_at if company else None
        maximum = (expiry or today) if proposal_required else min(today, expiry or today)
        if proposal_required:
            minimum = max(today, minimum or today)
            proposed_date = date.fromisoformat(schedule['start_date']) if schedule else None
            proposed = schedule and schedule.get('status', 'proposed') == 'proposed'
            check('dates', 'Company proposed an eligible start date within the MOA period',
                  proposed and minimum <= proposed_date <= maximum)
        else:
            check('dates', 'An eligible deployment date is available', not minimum or minimum <= maximum)
        approver = db.get(User, deployment.confirmed_by) if deployment.confirmed_by else None
        return {
            'checks': checks, 'ready': all(item['passed'] for item in checks),
            'blockers': [item['label'] for item in checks if not item['passed']],
            'checklist': checklist, 'source': 'direct_placement' if direct else 'regular_application',
            'company_name': company.name if company else 'Company unavailable',
            'position': application.position if application else None,
            'minimum_date': minimum, 'maximum_date': maximum,
            'start_schedule': schedule, 'company_proposal_required': proposal_required,
            'confirmed_by_name': ' '.join(filter(None, [approver.first_name, approver.last_name])) if approver else None,
        }

    @staticmethod
    def create_for_accepted_application(
        db: Session,
        application: Application,
    ) -> InternshipDeployment:
        """
        Adds the deployment to the current transaction.
        The caller must commit the application and deployment
        together.
        """
        if application.status != ApplicationStatus.ACCEPTED:
            raise HTTPException(
                status_code=409,
                detail="Application must be accepted first",
            )

        year, semester = get_current_academic_term()

        if (
            application.academic_year != year
            or application.semester != semester
        ):
            raise HTTPException(
                status_code=403,
                detail="Application is not in the current term",
            )

        existing = (
            db.query(InternshipDeployment)
            .filter(
                InternshipDeployment.application_id == application.id
            )
            .first()
        )

        if existing:
            return existing

        deployment = InternshipDeployment(
            id=str(uuid.uuid4()),
            application_id=application.id,
            student_id=application.student_id,
            company_id=application.company_id,
            academic_year=application.academic_year,
            semester=application.semester,
            status=DeploymentStatus.PRE_DEPLOYMENT,
        )

        db.add(deployment)
        db.flush()

        return deployment

    @classmethod
    def confirm_deployment(
        cls,
        db: Session,
        deployment_id: str,
        actor: User,
        deployment_date: date,
    ) -> InternshipDeployment:
        if actor.role != UserRole.COORDINATOR:
            raise HTTPException(
                status_code=403,
                detail="Coordinator role required",
            )

        identity = db.query(InternshipDeployment.student_id).filter(InternshipDeployment.id == deployment_id).first()
        if identity:
            db.query(User).filter(User.id == identity[0]).with_for_update().first()
        deployment = (
            db.query(InternshipDeployment).populate_existing()
            .filter(
                InternshipDeployment.id == deployment_id
            )
            .with_for_update()
            .first()
        )

        if deployment is None:
            raise HTTPException(
                status_code=404,
                detail="Deployment not found",
            )

        year, semester = get_current_academic_term()

        if (
            deployment.academic_year != year
            or deployment.semester != semester
        ):
            raise HTTPException(
                status_code=403,
                detail="Historical deployments are read-only",
            )

        ensure_coordinator_student_access(
            db,
            actor,
            deployment.student_id,
            academic_year=year,
            semester=semester,
            mode="write",
        )

        require_placement_moa(db, deployment.company_id)
        approval = cls.get_approval(db, deployment, actor)
        if not approval['ready']:
            raise HTTPException(409, detail={
                'message': 'Deployment approval requirements are incomplete',
                'blockers': approval['blockers'],
            })
        if approval['company_proposal_required']:
            proposed_date = date.fromisoformat(approval['start_schedule']['start_date'])
            if deployment_date != proposed_date:
                raise HTTPException(409, 'The proposed start date changed. Refresh and confirm the latest company date.')
            application = db.get(Application, deployment.application_id, populate_existing=True)
            application.start_schedule = {**application.start_schedule, 'status': 'confirmed'}
        elif ((approval['minimum_date'] and deployment_date < approval['minimum_date'])
                or deployment_date > approval['maximum_date']):
            raise HTTPException(422, 'Deployment date must follow MOA effectivity, company acceptance and any student acknowledgement, and cannot be in the future or after MOA expiry')

        deployment.status = DeploymentStatus.DEPLOYED
        deployment.confirmed_by = actor.id
        deployment.confirmed_at = datetime.utcnow()
        deployment.deployment_date = deployment_date

        db.commit()
        db.refresh(deployment)

        return deployment

    @staticmethod
    def find_active_deployment(
        db: Session,
        student_id: str,
    ) -> InternshipDeployment | None:
        year, semester = get_current_academic_term()

        return (
            db.query(InternshipDeployment)
            .filter(
                InternshipDeployment.student_id == student_id,
                InternshipDeployment.academic_year == year,
                InternshipDeployment.semester == semester,
                InternshipDeployment.status == DeploymentStatus.DEPLOYED,
                InternshipDeployment.confirmed_by.isnot(None),
                InternshipDeployment.confirmed_at.isnot(None),
                InternshipDeployment.deployment_date.isnot(None),
            )
            .first()
        )

    @staticmethod
    def require_active_deployment(db: Session, student_id: str) -> InternshipDeployment:
        deployment = DeploymentService.find_active_deployment(db, student_id)
        if deployment is None:
            raise HTTPException(
                status_code=403,
                detail=(
                    "Official internship deployment is required "
                    "before submitting DTR or journals"
                ),
            )
        if not attendance_available(deployment):
            raise HTTPException(403, f"Attendance and journals open on {deployment.deployment_date:%B %d, %Y} (Philippine time).")
        return deployment
