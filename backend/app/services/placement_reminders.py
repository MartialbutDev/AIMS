"""Remind the person who can move an internship placement forward."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import inspect, literal

from app.core.assignment_access import get_current_academic_term
from app.models.application import Application, ApplicationStatus
from app.models.direct_placement import DirectPlacement
from app.models.internship_reminder import PlacementReminderReceipt as Receipt
from app.models.user import UserRole
from app.services.direct_placement_service import ACTIVE, assigned_coordinator_ready
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue


MANILA = timezone(timedelta(hours=8))


def business_days_after(timestamp, days):
    if isinstance(timestamp, str):
        try:
            timestamp = datetime.fromisoformat(timestamp)
        except ValueError:
            return None
    if not isinstance(timestamp, datetime):
        return None
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    due_at = timestamp.astimezone(MANILA)
    while days:
        due_at += timedelta(days=1)
        if due_at.weekday() < 5:
            days -= 1
    return due_at


def notify_direct_placement(db, scope, placement):
    student = scope.users.get(placement.student_id)
    if not student or student.role != UserRole.STUDENT or not assigned_coordinator_ready(db, placement):
        return False
    enqueue(db, {student.id}, 'application', 'Direct placement awaiting a response',
            f'Review the proposal for {placement.company_name} and acknowledge or decline it.',
            {'source': 'direct_placement', 'placement_id': placement.id}, scope=scope)
    return True


def notify_company_decision(db, scope, application):
    supervisors = scope.supervisors[application.company_id] & scope.roles['hte_supervisor']
    if not supervisors:
        return False
    enqueue(db, supervisors, 'application', 'Company decision still pending',
            'Review the forwarded Letter of Intent and record your decision in the Applicant Desk.',
            {'source': 'company_placement_letter', 'application_id': application.id}, scope=scope)
    return True


def notify_acceptance_review(db, scope, application):
    recipients = scope.coordinators[application.student_id]
    if not recipients:
        return False
    enqueue(db, recipients, 'application', 'Acceptance Letter still awaiting review',
            'Open the application to verify the Acceptance Letter or request a replacement.',
            {'source': 'acceptance_letter', 'application_id': application.id}, scope=scope)
    return True


def pending_steps(db, query, model, kind, step_id, timestamp, days, checked_at):
    sent = db.query(Receipt.record_id).filter(
        Receipt.record_id == model.id, Receipt.kind == kind, Receipt.step_id == step_id,
    ).exists()
    pending = query.filter(step_id.is_not(None), timestamp.is_not(None), ~sent)
    for record_id, step, started_at in pending.with_entities(model.id, step_id, timestamp).order_by(model.id).all():
        due_at = business_days_after(started_at, days)
        if due_at is None or checked_at < due_at:
            continue
        # Decision routes lock this same record. Recheck the pending version before notifying.
        record = pending.filter(model.id == record_id, step_id == step, timestamp == started_at).populate_existing().with_for_update(
            of=model, skip_locked=True,
        ).first()
        if record is not None and db.get(Receipt, (kind, record_id, step)) is None:
            yield record, Receipt(kind=kind, record_id=record_id, step_id=step)


def process_placement_reminders(db, checked_at=None):
    tables = set(inspect(db.connection()).get_table_names())
    if Receipt.__tablename__ not in tables:
        return 0
    checked_at = checked_at or datetime.now(timezone.utc)
    year, semester = get_current_academic_term(db)
    applications = db.query(Application).filter_by(academic_year=year, semester=semester)
    sent_at = Application.placement_letter['sent_at'].as_string()
    submitted_at = Application.acceptance_letter['submitted_at'].as_string()
    submission_id = Application.acceptance_letter['submission_id'].as_string()
    workflows = [
        (applications.filter(Application.status.in_([ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW])),
         Application, 'company_decision', sent_at, sent_at, 3, notify_company_decision),
        (applications.filter(Application.status == ApplicationStatus.ACCEPTED,
                             Application.acceptance_letter['status'].as_string() == 'pending'),
         Application, 'acceptance_review', submission_id, submitted_at, 2, notify_acceptance_review),
    ]
    if DirectPlacement.__tablename__ in tables:
        placements = db.query(DirectPlacement).filter_by(
            academic_year=year, semester=semester, student_decision='pending',
        ).filter(DirectPlacement.status.in_(ACTIVE))
        workflows.append((placements, DirectPlacement, 'direct_placement', literal('proposal'),
                          DirectPlacement.created_at, 2, notify_direct_placement))

    scope = None
    count = 0
    for query, model, kind, step_id, timestamp, days, notify in workflows:
        for record, receipt in pending_steps(db, query, model, kind, step_id, timestamp, days, checked_at):
            if scope is None:
                scope = NotificationScope(db)
            if notify(db, scope, record):
                db.add(receipt)
                count += 1
    db.commit()
    return count
