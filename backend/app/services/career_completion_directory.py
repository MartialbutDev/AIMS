"""Read-only Career Center internship roster for the current academic term."""
from collections import Counter, defaultdict

from app.core.assignment_access import get_current_academic_term
from app.models.application import Application, ApplicationStatus
from app.models.company import Company
from app.models.coordinator_assignment import CoordinatorStudentAssignment as Assignment
from app.models.dean_coordinator_designation import DeanCoordinatorDesignation as Designation
from app.models.internship_completion import InternshipCompletionCase as Case
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment as Deployment
from app.models.user import User, UserRole
from app.services.academic_requirements import PROGRAM_CATALOG, student_programs
from app.services.completion_service import today
from app.services.internship_progress import record_conflict


def stage_for(deployment, completion, application, day):
    if deployment:
        if deployment.status == DeploymentStatus.COMPLETED:
            return 'completed'
        if deployment.status == DeploymentStatus.PRE_DEPLOYMENT:
            return 'pre_deployment'
        if completion:
            return {
                'requested': 'completion_requested',
                'company_confirmed': 'awaiting_acknowledgment',
                'acknowledged': 'ready_to_archive',
                'returned': 'completion_returned',
            }[completion.status]
        return 'deployment_scheduled' if deployment.deployment_date > day else 'active'
    if application:
        return 'pre_deployment' if application.status == ApplicationStatus.ACCEPTED else 'application_in_progress'
    return 'awaiting_placement'


def build_directory(db):
    year, semester = get_current_academic_term(db)
    term = {'academic_year': year, 'semester': semester}
    programs = {entry['code']: {'code': entry['code'], 'name': entry['name'], 'coordinators': []}
                for entry in PROGRAM_CATALOG}
    assignments = db.query(Assignment).filter_by(**term).all()
    coordinator_ids = {row.coordinator_id for row in assignments}
    coordinator_ids.update(row[0] for row in db.query(Designation.coordinator_id).filter_by(**term, is_active=True))
    students = db.query(User).filter(User.role == UserRole.STUDENT, User.id.in_({row.student_id for row in assignments})).order_by(
        User.last_name, User.first_name, User.id).all()
    student_ids = {student.id for student in students}
    program_by_student = student_programs(db, (year, semester), assignments, student_ids=student_ids)

    placements = db.query(Deployment).filter_by(**term).filter(Deployment.student_id.in_(student_ids)).all()
    active_placements = defaultdict(list)
    for placement in placements:
        if placement.status != DeploymentStatus.CANCELLED:
            active_placements[placement.student_id].append(placement)
    cases = {case.deployment_id: case for case in db.query(Case).filter(Case.deployment_id.in_(
        [placement.id for placement in placements]))}
    linked_applications = {placement.application_id for placement in placements}
    applications = defaultdict(list)
    for application in db.query(Application).filter_by(**term).filter(
        Application.student_id.in_(student_ids),
        Application.status.in_((ApplicationStatus.PENDING, ApplicationStatus.REVIEWING,
                                ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW, ApplicationStatus.ACCEPTED)),
    ).order_by(Application.applied_date.desc(), Application.id):
        if application.id not in linked_applications:
            applications[application.student_id].append(application)

    accepted_counts = {sid: sum(app.status == ApplicationStatus.ACCEPTED for app in apps)
                       for sid, apps in applications.items()}
    company_ids = {placement.company_id for placement in placements}
    company_ids.update(app.company_id for items in applications.values() for app in items)
    companies = dict(db.query(Company.id, Company.name).filter(Company.id.in_(company_ids)).all())
    owner_counts = Counter(row.student_id for row in assignments)
    day = today()
    student_details = {}
    for student in students:
        sid = student.id
        deployments = active_placements[sid]
        deployment = deployments[0] if len(deployments) == 1 else None
        case = cases.get(deployment.id) if deployment else None
        available = applications[sid]
        application = next((app for app in available if app.status == ApplicationStatus.ACCEPTED), available[0] if available else None)
        conflict = record_conflict(deployments, owner_counts[sid], accepted_counts.get(sid, 0), case)
        stage = 'record_conflict' if conflict else stage_for(deployment, case, application, day)
        placement = deployment or application
        student_details[sid] = {
            'id': sid, 'name': f'{student.first_name} {student.last_name}', 'student_number': student.student_id,
            'stage': stage, 'company_name': companies.get(placement.company_id) if placement and not conflict else None,
            'start_date': deployment.deployment_date if deployment and not conflict else None,
            'completed_at': case.approved_at if case and stage == 'completed' else None,
            'deployment_id': deployment.id if deployment and not conflict and deployment.status in (
                DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED) else None,
        }

    student_order = {student.id: index for index, student in enumerate(students)}
    assigned = defaultdict(set)
    for row in assignments:
        if row.student_id in student_details:
            assigned[row.coordinator_id].add(row.student_id)
    for coordinator in db.query(User).filter(User.id.in_(coordinator_ids), User.role == UserRole.COORDINATOR).order_by(
        User.last_name, User.first_name, User.id,
    ):
        program = programs.get(coordinator.department_program)
        if program:
            roster = (student_details[sid] for sid in assigned[coordinator.id]
                      if program_by_student.get(sid) == program['code'])
            program['coordinators'].append({
                'id': coordinator.id, 'name': f'{coordinator.first_name} {coordinator.last_name}',
                'students': sorted(roster, key=lambda row: student_order[row['id']]),
            })
    return {**term, 'programs': list(programs.values())}
