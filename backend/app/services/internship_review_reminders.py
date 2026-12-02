"""Scheduled reminders for start arrangements and outstanding reviews."""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import String, and_, case, cast, func, inspect, or_

from app.core.assignment_access import get_current_academic_term
from app.models.application import Application, ApplicationStatus
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.document import Document
from app.models.document_deadline import DocumentDeadline
from app.models.dtr import DTR, DTRStatus
from app.models.dtr_correction import DTRCorrection
from app.models.internship_completion import InternshipCompletionCase as Completion
from app.models.internship_completion import InternshipCompletionEvent as CompletionEvent
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment as Deployment
from app.models.internship_reminder import AttendanceAbsenceRequest, PlacementReminderReceipt as Receipt
from app.models.journal import Journal, JournalStatus
from app.models.user import User, UserRole
from app.services import completion_service, document_deadlines
from app.services.deployment_service import DeploymentService
from app.services.internship_reminders import predeployment_ready
from app.services.notification_scope import NotificationScope
from app.services.placement_reminders import MANILA, business_days_after, pending_steps
from app.services.workflow_notifications import enqueue


def supervisors(scope, deployment):
    return scope.supervisors[deployment.company_id] & scope.roles['hte_supervisor']


def lock_active_user(db, user_id):
    return db.query(User.id).filter(User.id == user_id, User.is_active.is_(True)).with_for_update(skip_locked=True).first()


def remind(db, scope, recipients, kind, record_id, step, title, message, data, *, notification_type='application'):
    if not recipients or db.get(Receipt, (kind, record_id, step)) is not None:
        return 0
    enqueue(db, recipients, notification_type, title, message, data, scope=scope)
    db.add(Receipt(kind=kind, record_id=record_id, step_id=step))
    return 1


def readiness_timestamp(db, deployment, application):
    checklist = DeploymentService.get_checklist(db, deployment)
    if not checklist['ready_for_deployment']:
        return None
    ids = [item['document_id'] for item in checklist['items'] if item['required']]
    approval_dates = [reviewed_at or created_at for reviewed_at, created_at in db.query(
        Document.reviewed_at, Document.created_at,
    ).filter(Document.id.in_(ids))]
    letter = application.acceptance_letter or {}
    approval_dates.extend([deployment.created_at, letter.get('reviewed_at') or letter.get('submitted_at')])
    return max((value for stamp in approval_dates if (value := business_days_after(stamp, 0))), default=None)


def parse_day(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def adjacent_business_day(day, direction):
    day += timedelta(days=direction)
    while day.weekday() >= 5:
        day += timedelta(days=direction)
    return day


def approaching(day, today):
    return adjacent_business_day(day, -1) <= today < day


def remind_start_dates(db, scope, deployments, checked_at):
    proposed_date = Application.start_schedule['start_date'].as_string()
    schedule_status = Application.start_schedule['status'].as_string()
    updated_at = Application.start_schedule['updated_at'].as_string()
    step = func.coalesce(updated_at, proposed_date)
    start_reminded = db.query(Receipt.record_id).filter(
        Receipt.kind == 'start_date_needed', Receipt.record_id == Deployment.id, Receipt.step_id == 'initial',
    ).exists()
    def schedule_reminded(kind):
        return db.query(Receipt.record_id).filter(
            Receipt.kind == kind, Receipt.record_id == Deployment.id, Receipt.step_id == step,
        ).exists()

    count = 0
    today = checked_at.astimezone(MANILA).date()
    proposed = or_(schedule_status == 'proposed', schedule_status.is_(None))
    upcoming = deployments.join(Application, Application.id == Deployment.application_id).filter(
        Deployment.status == DeploymentStatus.PRE_DEPLOYMENT, Application.status == ApplicationStatus.ACCEPTED,
        or_(
            and_(proposed_date.is_(None), Application.acceptance_letter['status'].as_string() == 'verified', ~start_reminded),
            and_(proposed, proposed_date > today.isoformat(), proposed_date <= (today + timedelta(days=3)).isoformat(),
                 ~schedule_reminded('start_date_approaching')),
            and_(proposed, proposed_date < today.isoformat(), ~schedule_reminded('start_date_passed')),
            and_(schedule_status == 'returned', updated_at.is_not(None), ~schedule_reminded('start_date_correction')),
        ),
    )
    for identifier, student_id in upcoming.with_entities(Deployment.id, Deployment.student_id).order_by(Deployment.id):
        if not lock_active_user(db, student_id):
            continue
        deployment = upcoming.filter(Deployment.id == identifier).populate_existing().with_for_update(of=Deployment, skip_locked=True).first()
        if not deployment:
            continue
        application = db.get(Application, deployment.application_id, populate_existing=True)
        if not application or application.status != ApplicationStatus.ACCEPTED:
            continue
        schedule = application.start_schedule or {}
        data = {'source': 'deployment_review', 'deployment_id': deployment.id,
                'student_id': student_id, 'application_id': application.id}
        if not schedule:
            if db.get(Receipt, ('start_date_needed', deployment.id, 'initial')) is not None:
                continue
            ready_at = readiness_timestamp(db, deployment, application)
            due_at = business_days_after(ready_at, 2)
            if due_at is not None and checked_at >= due_at:
                count += remind(db, scope, supervisors(scope, deployment), 'start_date_needed', deployment.id, 'initial',
                                'Start date still needed',
                                'The student’s pre-deployment documents are verified. Open Internship progress to propose a start date.',
                                data)
        elif schedule.get('status') == 'returned':
            returned_at = schedule.get('updated_at')
            due_at = business_days_after(returned_at, 2)
            if due_at is not None and checked_at >= due_at:
                count += remind(db, scope, supervisors(scope, deployment), 'start_date_correction', deployment.id, returned_at,
                                'Start date correction still needed',
                                'Open Internship progress to review the coordinator’s feedback and propose a corrected start date.',
                                data)
        elif schedule.get('status', 'proposed') == 'proposed':
            start = parse_day(schedule.get('start_date'))
            if start is None:
                continue
            version = schedule.get('updated_at') or start.isoformat()
            if approaching(start, today):
                count += remind(db, scope, scope.coordinators[student_id], 'start_date_approaching', deployment.id, version,
                                'Proposed start date is approaching',
                                f'The proposed start date is {start}. Open Deployment approval to review the placement or return the date for correction.',
                                data)
            elif today >= adjacent_business_day(start, 1):
                count += remind(db, scope, scope.coordinators[student_id], 'start_date_passed', deployment.id, version,
                                'Proposed start date passed — deployment still pending',
                                f'The proposed start date of {start} passed. Open Deployment approval to review the placement and request a new date.',
                                data)
    return count


def remind_absence_requests(db, scope, active, today):
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == 'absence_decision', Receipt.record_id == AttendanceAbsenceRequest.id, Receipt.step_id == 'planned',
    ).exists()
    pending = db.query(AttendanceAbsenceRequest).filter(
        AttendanceAbsenceRequest.deployment_id.in_(active.with_entities(Deployment.id).statement),
        AttendanceAbsenceRequest.status == 'pending', AttendanceAbsenceRequest.kind == 'planned',
        AttendanceAbsenceRequest.workday > today, AttendanceAbsenceRequest.workday <= today + timedelta(days=3),
        ~sent,
    )
    count = 0
    for identifier, deployment_id, workday in pending.with_entities(
        AttendanceAbsenceRequest.id, AttendanceAbsenceRequest.deployment_id, AttendanceAbsenceRequest.workday,
    ).order_by(AttendanceAbsenceRequest.id):
        if not approaching(workday, today):
            continue
        deployment = active.filter_by(id=deployment_id).populate_existing().with_for_update(skip_locked=True).first()
        if not deployment or deployment.student_id not in scope.users:
            continue
        request = pending.filter_by(id=identifier).populate_existing().with_for_update(skip_locked=True).first()
        if request is None or not approaching(request.workday, today):
            continue
        count += remind(db, scope, supervisors(scope, deployment), 'absence_decision', request.id, 'planned',
                        'Absence request needs a decision',
                        f'A planned absence on {request.workday} is awaiting your decision.',
                        {'source': 'attendance_absence', 'absence_id': request.id, 'deployment_id': deployment.id},
                        notification_type='dtr')
    return count


def notify_predeployment_ready(db, scope, deployments):
    kind = 'predeployment_documents_verified'
    step = 'verified'
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == kind, Receipt.record_id == Deployment.id, Receipt.step_id == step,
    ).exists()
    candidates = deployments.join(Application, Application.id == Deployment.application_id).filter(
        Deployment.status == DeploymentStatus.PRE_DEPLOYMENT, Application.status == ApplicationStatus.ACCEPTED,
        Application.acceptance_letter['status'].as_string() == 'verified', ~sent,
    )
    count = 0
    for identifier, student_id in candidates.with_entities(Deployment.id, Deployment.student_id).order_by(Deployment.id).all():
        if student_id not in scope.roles['student'] or not lock_active_user(db, student_id):
            continue
        deployment = candidates.filter(Deployment.id == identifier).populate_existing().first()
        if predeployment_ready(db, deployment):
            count += remind(db, scope, {student_id}, kind, identifier, step,
                            'Your pre-deployment documents are verified',
                            'Wait for your confirmed start date. Open Pre-deployment to track your status.',
                            {'source': 'predeployment_verified', 'deployment_id': identifier},
                            notification_type='document')
    return count


def remind_journal_reviews(db, scope, checked_at):
    year, semester = scope.term
    pending = db.query(Journal).filter(
        Journal.academic_year == year, Journal.semester == semester,
        Journal.status.in_([JournalStatus.SUBMITTED, JournalStatus.REVIEWING]),
    )
    groups = defaultdict(list)
    count = 0
    for journal, receipt in pending_steps(db, pending, Journal, 'journal_review', cast(Journal.submitted_date, String),
                                         Journal.submitted_date, 2, checked_at):
        recipients = scope.coordinators[journal.student_id]
        if not recipients:
            continue
        for coordinator in recipients:
            groups[coordinator].append(journal)
        db.add(receipt)
        count += 1
    for coordinator, journals in groups.items():
        first = journals[0]
        message = ('One weekly journal is awaiting your review.' if len(journals) == 1
                   else f'{len(journals)} weekly journals are awaiting your review.')
        enqueue(db, {coordinator}, 'journal', 'Weekly journals still awaiting review', message,
                {'source': 'journal_review_reminder', 'journal_id': first.id, 'student_id': first.student_id,
                 'record_count': len(journals)}, scope=scope)
    return count


def remind_attendance(db, scope, active, tables, checked_at):
    year, semester = scope.term
    review_kind = case((DTR.company_status == 'awaiting', 'dtr_company_review'), else_='dtr_coordinator_review')
    sent = db.query(Receipt.record_id).filter(Receipt.kind == review_kind, Receipt.record_id == DTR.id,
                                              Receipt.step_id == cast(DTR.attendance_revision, String)).exists()
    review_started = case((DTR.company_status == 'awaiting', DTR.submitted_date), else_=DTR.company_reviewed_at)
    latest_possible = (checked_at.astimezone(timezone.utc) - timedelta(days=2)).replace(tzinfo=None)
    pending = db.query(DTR).filter_by(academic_year=year, semester=semester, status=DTRStatus.SUBMITTED).filter(
        DTR.time_out.is_not(None), DTR.company_status.in_(['awaiting', 'confirmed']), review_started <= latest_possible, ~sent,
    )
    if DTRCorrection.__tablename__ in tables:
        correction_pending = db.query(DTRCorrection.id).filter(
            DTRCorrection.dtr_id == DTR.id, DTRCorrection.status.in_(['company_review', 'coordinator_review']),
        ).exists()
        pending = pending.filter(~correction_pending)
    reminders = defaultdict(list)
    today = checked_at.astimezone(MANILA).date()
    count = 0
    for identifier, student_id in pending.with_entities(DTR.id, DTR.student_id).order_by(DTR.id):
        if len(scope.deployments[student_id]) != 1 or not lock_active_user(db, student_id):
            continue
        row = pending.filter(DTR.id == identifier).populate_existing().with_for_update(skip_locked=True).first()
        deployment = active.filter(Deployment.student_id == student_id).populate_existing().first()
        if (not row or not deployment or not deployment.confirmed_at or not deployment.confirmed_by
                or not deployment.deployment_date or not deployment.deployment_date <= row.date.date() <= today
                or (row.deployment_id and row.deployment_id != deployment.id)):
            continue
        if Completion.__tablename__ in tables and db.query(Completion.id).filter(
            Completion.deployment_id == deployment.id, Completion.status.notin_(['returned', 'withdrawn']),
        ).first():
            continue
        workplace = row.company_status == 'awaiting'
        if workplace and not (row.image_in_path and row.image_out_path):
            continue
        if not workplace and (not row.company_reviewed_by or row.company_review_revision != row.attendance_revision):
            continue
        timestamp = row.submitted_date if workplace else row.company_reviewed_at
        due_at = business_days_after(timestamp, 2)
        kind = 'dtr_company_review' if workplace else 'dtr_coordinator_review'
        step = str(row.attendance_revision)
        if due_at is None or checked_at < due_at or db.get(Receipt, (kind, row.id, step)) is not None:
            continue
        recipients = supervisors(scope, deployment) if workplace else scope.coordinators[student_id]
        if not recipients:
            continue
        for recipient in recipients:
            reminders[recipient].append((row.id, deployment.id, student_id))
        db.add(Receipt(kind=kind, record_id=row.id, step_id=step))
        count += 1
    for recipient, records in reminders.items():
        dtr_id, deployment_id, student_id = records[0]
        message = ('One attendance record is awaiting your review.' if len(records) == 1
                   else f'{len(records)} attendance records are awaiting your review.')
        enqueue(db, {recipient}, 'dtr', 'DTR review still pending', message,
                {'source': 'dtr_review_reminder', 'dtr_id': dtr_id, 'deployment_id': deployment_id,
                 'student_id': student_id, 'record_count': len(records)}, scope=scope)
    return count


def remind_completion(db, scope, active, checked_at):
    sent = db.query(Receipt.record_id).filter(Receipt.kind == 'completion_review', Receipt.record_id == Completion.id,
                                              Receipt.step_id == cast(Completion.version, String)).exists()
    latest_possible = (checked_at.astimezone(timezone.utc) - timedelta(days=3)).replace(tzinfo=None)
    pending = db.query(Completion).join(Deployment, Completion.deployment_id == Deployment.id).filter(
        Deployment.id.in_(active.with_entities(Deployment.id).statement),
        Completion.status.in_(['requested', 'company_confirmed']), Completion.submitted_at <= latest_possible, ~sent,
    )
    count = 0
    for identifier, student_id in pending.with_entities(Completion.id, Deployment.student_id).order_by(Completion.id):
        if not lock_active_user(db, student_id):
            continue
        case = pending.filter(Completion.id == identifier).populate_existing().first()
        if not case:
            continue
        deployment = db.get(Deployment, case.deployment_id, populate_existing=True)
        workplace = case.status == 'requested'
        timestamp = case.submitted_at if workplace else (case.company_confirmation or {}).get('confirmed_at')
        due_at = business_days_after(timestamp, 3)
        if due_at is None or checked_at < due_at:
            continue
        if workplace:
            recipients = supervisors(scope, deployment)
            message = 'Open Completion to review the student’s request and submit the company evaluation.'
        else:
            recipients = scope.coordinators[student_id]
            message = 'Open Completion to review the company evaluation and record your decision.'
        count += remind(db, scope, recipients, 'completion_review', case.id, str(case.version),
                        'Completion review still pending', message,
                        {'source': 'completion', 'deployment_id': deployment.id, 'application_id': deployment.application_id})
    return count


def remind_time_corrections(db, scope, active, checked_at):
    year, semester = scope.term
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == 'time_correction_review', Receipt.record_id == DTRCorrection.id,
        Receipt.step_id == DTRCorrection.status,
    ).exists()
    pending = db.query(DTRCorrection).join(DTR, DTR.id == DTRCorrection.dtr_id).filter(
        DTR.academic_year == year, DTR.semester == semester, DTR.student_id == DTRCorrection.student_id,
        DTRCorrection.status.in_(['company_review', 'coordinator_review']),
        DTRCorrection.deployment_id.in_(active.with_entities(Deployment.id).statement), ~sent,
    )
    count = 0
    for identifier, in pending.with_entities(DTRCorrection.id).order_by(DTRCorrection.id).all():
        correction = pending.filter(DTRCorrection.id == identifier).populate_existing().with_for_update(
            of=DTRCorrection, skip_locked=True,
        ).first()
        if (not correction or correction.student_id not in scope.roles['student']
                or len(scope.deployments[correction.student_id]) != 1):
            continue
        deployment = active.filter(Deployment.id == correction.deployment_id,
                                   Deployment.student_id == correction.student_id).populate_existing().first()
        if not deployment:
            continue
        workplace = correction.status == 'company_review'
        started_at = correction.created_at if workplace else next(
            (event.get('at') for event in reversed(correction.history or [])
             if event.get('action') == 'coordinator_review'), None,
        )
        due_at = business_days_after(started_at, 2)
        if due_at is None or checked_at < due_at:
            continue
        recipients = supervisors(scope, deployment) if workplace else scope.coordinators[correction.student_id]
        count += remind(db, scope, recipients, 'time_correction_review', correction.id, correction.status,
                        'Time correction awaiting review', 'Open the time correction to record your decision.',
                        {'source': 'dtr_correction', 'correction_id': correction.id, 'dtr_id': correction.dtr_id,
                         'student_id': correction.student_id, 'deployment_id': deployment.id},
                        notification_type='dtr')
    return count


def remind_attendance_disputes(db, scope, active, tables, checked_at):
    year, semester = scope.term
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == 'attendance_dispute', Receipt.record_id == DTR.id,
        Receipt.step_id == cast(DTR.attendance_revision, String),
    ).exists()
    pending = db.query(DTR).filter_by(
        academic_year=year, semester=semester, status=DTRStatus.SUBMITTED, company_status='disputed',
    ).filter(DTR.time_out.is_not(None), DTR.company_reviewed_at.is_not(None), ~sent)
    if DTRCorrection.__tablename__ in tables:
        correction_pending = db.query(DTRCorrection.id).filter(
            DTRCorrection.dtr_id == DTR.id, DTRCorrection.status.in_(['company_review', 'coordinator_review']),
        ).exists()
        pending = pending.filter(~correction_pending)
    count = 0
    today = checked_at.astimezone(MANILA).date()
    for identifier, student_id in pending.with_entities(DTR.id, DTR.student_id).order_by(DTR.id).all():
        if len(scope.deployments[student_id]) != 1 or not lock_active_user(db, student_id):
            continue
        row = pending.filter(DTR.id == identifier).populate_existing().with_for_update(skip_locked=True).first()
        deployment = active.filter(Deployment.student_id == student_id).populate_existing().first()
        if (not row or not deployment or not deployment.confirmed_at or not deployment.confirmed_by
                or not deployment.deployment_date or not deployment.deployment_date <= row.date.date() <= today
                or (row.deployment_id and row.deployment_id != deployment.id)):
            continue
        if Completion.__tablename__ in tables and db.query(Completion.id).filter(
            Completion.deployment_id == deployment.id, Completion.status.notin_(['returned', 'withdrawn']),
        ).first():
            continue
        due_at = business_days_after(row.company_reviewed_at, 2)
        if due_at is None or checked_at < due_at:
            continue
        count += remind(db, scope, supervisors(scope, deployment), 'attendance_dispute', row.id,
                        str(row.attendance_revision), 'Attendance dispute still unresolved',
                        'Open the attendance record to review the dispute and confirm attendance once it is resolved.',
                        {'source': 'attendance_review', 'dtr_id': row.id, 'student_id': student_id,
                         'deployment_id': deployment.id}, notification_type='dtr')
    return count


def notify_completion_ready(db, scope):
    kind = 'completion_request_ready'
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == kind, Receipt.record_id == Deployment.id, Receipt.step_id == 'first_request',
    ).exists()
    candidates = completion_service.first_request_candidates(db, *scope.term).filter(~sent)
    count = 0
    for identifier, student_id in candidates.with_entities(Deployment.id, Deployment.student_id).order_by(Deployment.id).all():
        if student_id not in scope.roles['student'] or not lock_active_user(db, student_id):
            continue
        deployment = candidates.filter(Deployment.id == identifier).populate_existing().first()
        if not deployment or not completion_service.checklist(db, deployment)['ready_to_request']:
            continue
        count += remind(db, scope, {student_id}, kind, deployment.id, 'first_request',
                        'You’re ready to request internship completion',
                        'Open Completion to review your checklist and submit your request.',
                        {'source': 'completion', 'action': 'request_ready', 'deployment_id': deployment.id},
                        notification_type='system')
    return count


def remind_returned_completion(db, scope, active, checked_at):
    sent = db.query(Receipt.record_id).filter(
        Receipt.kind == 'completion_returned', Receipt.record_id == Completion.id,
        Receipt.step_id == cast(Completion.version, String),
    ).exists()
    pending = db.query(Completion).join(Deployment, Completion.deployment_id == Deployment.id).filter(
        Deployment.id.in_(active.with_entities(Deployment.id).statement), Completion.status == 'returned', ~sent,
    )
    count = 0
    for identifier, student_id in pending.with_entities(Completion.id, Deployment.student_id).order_by(Completion.id).all():
        if student_id not in scope.roles['student'] or not lock_active_user(db, student_id):
            continue
        case = pending.filter(Completion.id == identifier).populate_existing().first()
        if not case:
            continue
        deployment = db.get(Deployment, case.deployment_id)
        returned_at = db.query(CompletionEvent.created_at).filter(
            CompletionEvent.case_id == case.id, CompletionEvent.action.in_(['returned', 'reopened']),
            CompletionEvent.created_at >= case.submitted_at,
        ).order_by(CompletionEvent.created_at.desc()).limit(1).scalar()
        due_at = business_days_after(returned_at, 2)
        if due_at is None or checked_at < due_at:
            continue
        count += remind(db, scope, {student_id}, 'completion_returned', case.id, str(case.version),
                        'Completion request returned — action still needed',
                        'Open Completion to read the feedback and resubmit when your requirements are ready.',
                        {'source': 'completion', 'action': 'returned_reminder', 'deployment_id': deployment.id})
    return count


def remind_overdue_documents(db, scope, today):
    year, semester = scope.term
    deadlines = document_deadlines.term_deadlines(db, year, semester)
    overdue_coordinators = deadlines.filter(DocumentDeadline.due_date < today).with_entities(
        DocumentDeadline.coordinator_id,
    ).distinct().order_by(DocumentDeadline.coordinator_id).all()
    count = 0
    for coordinator, in overdue_coordinators:
        if coordinator not in scope.roles['coordinator'] or not lock_active_user(db, coordinator):
            continue
        assignments = document_deadlines.active_assignments(db, year, semester).filter(
            CoordinatorStudentAssignment.coordinator_id == coordinator,
        ).all()
        # Include future overrides so an individual extension takes precedence over a group deadline.
        rows = document_deadlines.effective_rows(
            db, assignments, deadlines.filter_by(coordinator_id=coordinator).populate_existing().all(), year, semester,
        )
        students = set()
        kinds = set()
        items = 0
        for student_id, requirements in rows.items():
            if coordinator not in scope.coordinators[student_id]:
                continue
            for deadline, status in requirements:
                if document_deadlines.urgency(deadline.due_date, status, today) != 'overdue':
                    continue
                step = f'{student_id}:{deadline.due_date.isoformat()}'
                if db.get(Receipt, ('overdue_document', deadline.id, step)) is not None:
                    continue
                db.add(Receipt(kind='overdue_document', record_id=deadline.id, step_id=step))
                students.add(student_id)
                kinds.add(deadline.document_type)
                items += 1
        if items:
            message = ('One document submission is overdue.' if items == 1
                       else f'{items} document submissions from {len(students)} '
                            f'{"student are" if len(students) == 1 else "students are"} overdue.')
            data = {'source': 'overdue_document_summary', 'record_count': items, 'document_type': min(kinds)}
            enqueue(db, {coordinator}, 'document', 'Required document still missing after the deadline',
                    message + ' Open Document submission deadlines to review outstanding items.', data, scope=scope)
            count += items
    return count


def process_internship_review_reminders(db, checked_at=None):
    tables = set(inspect(db.connection()).get_table_names())
    if Receipt.__tablename__ not in tables:
        return 0
    checked_at = checked_at or datetime.now(timezone.utc)
    year, semester = get_current_academic_term(db)
    deployments = db.query(Deployment).filter_by(academic_year=year, semester=semester)
    scope = NotificationScope(db)
    active = deployments.filter(Deployment.status == DeploymentStatus.DEPLOYED)
    count = remind_start_dates(db, scope, deployments, checked_at)
    count += notify_predeployment_ready(db, scope, deployments)
    count += remind_attendance(db, scope, active, tables, checked_at)
    count += remind_attendance_disputes(db, scope, active, tables, checked_at)
    if DTRCorrection.__tablename__ in tables:
        count += remind_time_corrections(db, scope, active, checked_at)
    if Completion.__tablename__ in tables:
        count += remind_completion(db, scope, active, checked_at)
        if CompletionEvent.__tablename__ in tables:
            if {DTRCorrection.__tablename__, Journal.__tablename__} <= tables:
                count += notify_completion_ready(db, scope)
            count += remind_returned_completion(db, scope, active, checked_at)
    if AttendanceAbsenceRequest.__tablename__ in tables:
        count += remind_absence_requests(db, scope, active, checked_at.astimezone(MANILA).date())
    if Journal.__tablename__ in tables:
        count += remind_journal_reviews(db, scope, checked_at)
    if DocumentDeadline.__tablename__ in tables:
        count += remind_overdue_documents(db, scope, checked_at.astimezone(MANILA).date())
    db.commit()
    return count
