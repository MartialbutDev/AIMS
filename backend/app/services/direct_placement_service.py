"""Direct placement gates; company acceptance and school deployment remain separate."""
import hashlib
import json
import uuid
from datetime import datetime, timezone
from fastapi import HTTPException
from sqlalchemy import inspect
from app.core.designation_scope import dean_designation_scope
from app.core.assignment_access import get_current_academic_term, get_coordinator_student_assignment, has_active_dean_designation, matching_assignments
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.models.coordinator_assignment import CoordinatorStudentAssignment as Assignment
from app.models.dean_coordinator_designation import DeanCoordinatorDesignation as Designation
from app.models.direct_placement import DirectPlacement as Placement, DirectPlacementEvent as Event, DIRECT_PLACEMENT_TABLES
from app.models.internship_deployment import InternshipDeployment, DeploymentStatus
from app.models.notification import Notification, NotificationType
from app.models.user import User, UserRole
from app.services.endorsement_service import endorsement_state
from app.services.partnership_service import moa_state

ACTIVE = ('pending', 'released')
TERMINAL_APPLICATIONS = (ApplicationStatus.REJECTED, ApplicationStatus.WITHDRAWN)


def utcnow(): return datetime.now(timezone.utc).replace(tzinfo=None)


def available(db):
    tables = [inspect(db.connection()).has_table(t) for t in DIRECT_PLACEMENT_TABLES]
    if any(tables) and not all(tables):
        raise HTTPException(503, 'Direct placement schema is incomplete. Contact the administrator before changing placements.')
    return all(tables)


def lock_student(db, student_id):
    student = db.query(User).filter(User.id == student_id).with_for_update().populate_existing().first()
    if not student or student.role != UserRole.STUDENT or not student.is_active:
        raise HTTPException(404, 'Active student not found')
    return student


def assignment_for(db, actor, student_id, write=False):
    year, semester = get_current_academic_term()
    if actor.role == UserRole.COORDINATOR:
        return get_coordinator_student_assignment(db, actor, student_id, mode='write' if write else 'read')
    if actor.role != UserRole.DEAN:
        raise HTTPException(403, 'Coordinator or Dean access required')
    assignment = db.query(Assignment).join(Designation, Designation.coordinator_id == Assignment.coordinator_id).filter(
        Assignment.student_id == student_id, Assignment.academic_year == year, Assignment.semester == semester,
        Designation.academic_year == year, Designation.semester == semester, Designation.is_active.is_(True),
        dean_designation_scope(actor.id)).first()
    if not assignment:
        raise HTTPException(404, 'Student is outside your current Dean designation scope')
    return assignment


def assigned_coordinator_ready(db, placement):
    assignment = db.query(Assignment).filter(Assignment.student_id == placement.student_id,
        Assignment.academic_year == placement.academic_year, Assignment.semester == placement.semester).first()
    coordinator = db.query(User).filter(User.id == placement.coordinator_id, User.role == UserRole.COORDINATOR, User.is_active.is_(True)).first()
    return bool(assignment and assignment.coordinator_id == placement.coordinator_id and coordinator and
                matching_assignments(db, coordinator, (placement.academic_year, placement.semester), [assignment]) and
                has_active_dean_designation(db, placement.coordinator_id, placement.academic_year, placement.semester))


def basis(company):
    if not company: return None
    fields = [company.id, company.name, company.is_active, company.is_moa_signed, company.moa_reference,
              str(company.moa_signed_at), str(company.moa_effective_at), str(company.moa_expires_at)]
    return hashlib.sha256(json.dumps(fields).encode()).hexdigest()


def partnership_ready(db, placement):
    company = db.query(Company).filter(Company.id == placement.company_id).populate_existing().first() if placement.company_id else None
    return bool(placement.partnership_status == 'cleared' and moa_state(company)['ready'] and placement.partnership_basis == basis(company))


def event(db, placement, actor_id, action, details):
    db.add(Event(id=str(uuid.uuid4()), placement_id=placement.id, actor_id=actor_id, action=action,
                 details=json.dumps(details), created_at=utcnow()))


def notify_student(db, placement, title, message):
    if db.info.get("workflow_notifications"):
        return  # The immutable placement event supplies transactional fan-out.
    db.add(Notification(id=str(uuid.uuid4()), user_id=placement.student_id, type=NotificationType.APPLICATION,
        title=title, message=message, is_read=False, created_at=utcnow(),
        data=json.dumps({'source': 'direct_placement', 'route': '/(student)/applications/direct-placements',
                         'placement_id': placement.id, 'academic_year': placement.academic_year, 'semester': placement.semester})))


def require_no_direct_conflict(db, student_id, year, semester, application_id=None):
    # Older installations and isolated existing test fixtures need no new table to keep working.
    if not available(db): return
    query = db.query(Placement).filter(Placement.student_id == student_id, Placement.academic_year == year,
                                      Placement.semester == semester, Placement.status.in_(ACTIVE))
    for placement in query.all():
        if placement.application_id != application_id or application_id is None:
            raise HTTPException(409, 'An active direct placement exists. Resolve or cancel it before proceeding.')


def release_application(db, placement, actor_id):
    if placement.application_id or placement.status not in ACTIVE: return
    if placement.student_decision != 'acknowledged' or not partnership_ready(db, placement): return
    from app.services.endorsement_service import endorsement_state
    combined = placement.combined_letter_required
    if not combined and not endorsement_state(db, placement.student_id, placement.academic_year, placement.semester)['ready']: return
    if not assigned_coordinator_ready(db, placement):
        raise HTTPException(409, 'Coordinator assignment changed. Cancel and recreate this proposal under the current assignment.')
    existing = db.query(Application.id).filter(Application.student_id == placement.student_id,
        Application.academic_year == placement.academic_year, Application.semester == placement.semester,
        ~Application.status.in_(TERMINAL_APPLICATIONS)).first()
    deployment = db.query(InternshipDeployment.id).filter(InternshipDeployment.student_id == placement.student_id,
        InternshipDeployment.academic_year == placement.academic_year, InternshipDeployment.semester == placement.semester,
        InternshipDeployment.status != DeploymentStatus.CANCELLED).first()
    if existing or deployment:
        raise HTTPException(409, 'Another active application or placement exists. Resolve it before releasing this proposal.')
    from app.services.company_intake import require_capacity
    require_capacity(db, placement.company_id, placement.academic_year, placement.semester, new_application=True)
    application = Application(id=str(uuid.uuid4()), student_id=placement.student_id, company_id=placement.company_id,
        academic_year=placement.academic_year, semester=placement.semester, position=placement.position,
        cover_letter='SCHOOL-ARRANGED DIRECT PLACEMENT\n'+placement.reason,
        status=ApplicationStatus.PENDING if combined else ApplicationStatus.ENDORSED,
        placement_letter={} if combined else None, endorsed_by=None if combined else placement.coordinator_id,
        endorsed_at=None if combined else utcnow(), applied_date=utcnow())
    db.add(application); db.flush()
    placement.application_id, placement.status = application.id, 'released'
    if combined:
        event(db, placement, actor_id, 'ready_for_coordinator_letter', {'application_id': application.id})
        notify_student(db, placement, 'Coordinator preparing placement letter',
                       'Your coordinator will prepare the Letter of Intent and Endorsement for this company.')
        return
    event(db, placement, actor_id, 'released_to_company', {'application_id': application.id})
    notify_student(db, placement, 'Direct placement sent to company', 'Your acknowledged placement has partnership clearance and is awaiting the company’s decision.')


def ensure_application_ready(db, application):
    if not available(db): return
    placement = db.query(Placement).filter(Placement.application_id == application.id).populate_existing().first()
    if not placement: return
    if placement.status != 'released' or placement.student_decision != 'acknowledged' or not partnership_ready(db, placement) or not assigned_coordinator_ready(db, placement):
        raise HTTPException(409, 'Direct placement is not cleared. Resolve partnership review, student acknowledgement or coordinator assignment first.')
    if placement.company_id != application.company_id or placement.student_id != application.student_id or (placement.academic_year, placement.semester) != (application.academic_year, application.semester):
        raise HTTPException(409, 'Direct placement does not match this application')


def application_changed(db, application, actor_id):
    if not available(db): return
    placement = db.query(Placement).filter(Placement.application_id == application.id).first()
    if not placement: return
    if application.status == ApplicationStatus.REJECTED:
        placement.status, placement.closed_at = 'rejected', utcnow()
    elif application.status == ApplicationStatus.WITHDRAWN:
        placement.status, placement.closed_at = 'cancelled', utcnow()
    event(db, placement, actor_id, 'application_'+application.status.value, {'application_id': application.id})


def is_proposal_creator(placement, actor):
    return actor.role in (UserRole.COORDINATOR, UserRole.DEAN) and placement.proposed_by == actor.id


def serialize(db, placement, actor, history=False):
    company = db.query(Company).filter(Company.id == placement.company_id).first() if placement.company_id else None
    student = db.query(User).filter(User.id == placement.student_id).one()
    application = db.query(Application).filter(Application.id == placement.application_id).first() if placement.application_id else None
    deployment = db.query(InternshipDeployment).filter(InternshipDeployment.application_id == placement.application_id).first() if placement.application_id else None
    result = {key: getattr(placement, key) for key in ['id','student_id','coordinator_id','academic_year','semester','company_id','company_name','contact_person','contact_email','position','reason','status','partnership_status','partnership_notes','student_decision','application_id']}
    if placement.combined_letter_required:
        result['combined_letter_required'] = True
    result.update(student_name=f'{student.first_name} {student.last_name}', student_number=student.student_id,
        created_at=placement.created_at.replace(tzinfo=timezone.utc), application_status=application.status.value if application else None,
        partnership_ready=partnership_ready(db, placement), moa=moa_state(company),
        coordinator_ready=assigned_coordinator_ready(db, placement), deployment=None,
        endorsement=endorsement_state(db, placement.student_id, placement.academic_year, placement.semester))
    result['can_cancel'] = (
        is_proposal_creator(placement, actor)
        and placement.status in ACTIVE
        and not (deployment and deployment.status in (DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED))
    )
    if application:
        from app.services.acceptance_letter import acceptance_state
        result['acceptance_letter'] = acceptance_state(application)
    if application and placement.combined_letter_required:
        from app.services.placement_letter import letter_state
        result['endorsement'] = letter_state(db, application)
    if deployment:
        result['deployment'] = {'id':deployment.id, 'status':deployment.status.value}
        if actor.role in (UserRole.COORDINATOR,UserRole.STUDENT):
            from app.services.deployment_service import DeploymentService
            result['deployment']['checklist'] = DeploymentService.get_checklist(db, deployment)
    if history:
        result['history'] = []
        for item in db.query(Event).filter(Event.placement_id == placement.id).order_by(Event.created_at,Event.id).all():
            author = db.query(User).filter(User.id == item.actor_id).first()
            result['history'].append(dict(id=item.id, action=item.action, actor_name=f'{author.first_name} {author.last_name}' if author else 'Recorded user',
                created_at=item.created_at.replace(tzinfo=timezone.utc), details=json.loads(item.details)))
    return result
