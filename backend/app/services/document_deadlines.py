"""Resolve staff deadlines from the current coordinator assignment."""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
import json

from sqlalchemy import inspect

from app.models.application import Application, ApplicationStatus
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.dean_coordinator_designation import DeanCoordinatorDesignation
from app.models.document import Document, DocumentType
from app.models.document_deadline import DocumentDeadline, DocumentDeadlineReceipt
from app.models.notification import Notification, NotificationType
from app.models.notification_settings import NotificationSettings
from app.models.user import User, UserRole
from app.services.acceptance_letter import acceptance_state
from app.services.academic_requirements import student_programs
from app.services.document_version_service import effective_documents

DOCUMENTS = {
    "resume": "Résumé / CV",
    "application_letter": "Application Letter",
    "orientation": "Orientation Certificate",
    "waiver": "Waiver / Consent",
    "medical_certificate": "Medical Certificate",
    "internship_plan": "Internship Plan",
    "internship_contract": "Internship Contract",
    "internship_plan_contract": "Internship Plan & Internship Contract",
    "acceptance_letter": "Company Acceptance Letter",
}
DUE_SOON_DAYS = 3
REMINDER_KIND = "document_deadline"
ACTION_STATUSES = {"missing", "rejected", "approval_revoked"}


def today_in_manila():
    return datetime.now(timezone(timedelta(hours=8))).date()


def available(db):
    return inspect(db.connection()).has_table(DocumentDeadline.__tablename__)


def active_assignments(db, year, semester):
    return db.query(CoordinatorStudentAssignment).join(
        DeanCoordinatorDesignation,
        (DeanCoordinatorDesignation.coordinator_id == CoordinatorStudentAssignment.coordinator_id)
        & (DeanCoordinatorDesignation.academic_year == CoordinatorStudentAssignment.academic_year)
        & (DeanCoordinatorDesignation.semester == CoordinatorStudentAssignment.semester),
    ).join(User, User.id == CoordinatorStudentAssignment.student_id).filter(
        CoordinatorStudentAssignment.academic_year == year,
        CoordinatorStudentAssignment.semester == semester,
        DeanCoordinatorDesignation.is_active.is_(True),
        User.is_active.is_(True),
        User.role == UserRole.STUDENT,
    )


def term_deadlines(db, year, semester):
    return db.query(DocumentDeadline).filter_by(academic_year=year, semester=semester).filter(
        DocumentDeadline.document_type.in_(DOCUMENTS),
    )


def document_statuses(db, student_ids, kinds, year, semester):
    legacy = {"internship_contract", "internship_plan"}
    combined = "internship_plan_contract"
    requested = set(kinds)
    if requested & (legacy | {combined}):
        requested.update(legacy | {combined})
    documents = db.query(Document).filter(
        Document.uploaded_by.in_(student_ids), Document.academic_year == year,
        Document.semester == semester, Document.type.in_([DocumentType(kind) for kind in requested - {"acceptance_letter"}]),
    ).all()
    statuses = {(doc.uploaded_by, doc.type.value): doc.verification_status
                for doc in effective_documents(db, documents)}
    if requested & (legacy | {combined}):
        for student_id in student_ids:
            packet_status = statuses.get((student_id, combined))
            if packet_status == "verified":
                for kind in legacy:
                    statuses[student_id, kind] = "verified"
            elif all(statuses.get((student_id, kind)) == "verified" for kind in legacy):
                statuses[student_id, combined] = "verified"
            elif packet_status == "pending":
                for kind in legacy:
                    if statuses.get((student_id, kind)) != "verified":
                        statuses[student_id, kind] = "pending"
    if "acceptance_letter" in kinds:
        applications = db.query(Application).filter(
            Application.student_id.in_(student_ids), Application.academic_year == year,
            Application.semester == semester, Application.status == ApplicationStatus.ACCEPTED,
        ).order_by(Application.applied_date.desc(), Application.id).all()
        for application in applications:
            if (letter := acceptance_state(application)) is not None:
                statuses.setdefault((application.student_id, "acceptance_letter"), letter["status"])

    return statuses


def status_for(statuses, student_id, kind):
    fallback = "awaiting_acceptance" if kind == "acceptance_letter" else "missing"
    return statuses.get((student_id, kind), fallback)


def actionable_documents(db, student_id, year, semester):
    statuses = document_statuses(db, [student_id], DOCUMENTS.keys(), year, semester)
    return {kind: label for kind, label in DOCUMENTS.items()
            if kind not in {"internship_plan", "internship_contract"}
            and status_for(statuses, student_id, kind) in ACTION_STATUSES}


def effective_rows(db, assignments, deadlines, year, semester):
    """Return effective deadlines and document states for the selected assignments."""
    scoped = {(row.coordinator_id, row.student_id, row.document_type): row for row in deadlines}
    if not scoped or not assignments:
        return {}
    programs = student_programs(db, (year, semester), assignments,
        student_ids={row.student_id for row in assignments})
    coordinator_programs = dict(db.query(User.id, User.department_program).filter(
        User.id.in_({row.coordinator_id for row in assignments}),
        User.role == UserRole.COORDINATOR, User.is_active.is_(True),
        User.department_program.isnot(None),
    ))
    assignments = [row for row in assignments
        if programs.get(row.student_id) and programs[row.student_id] == coordinator_programs.get(row.coordinator_id)]
    kinds = {key[2] for key in scoped}
    statuses = document_statuses(db, {row.student_id for row in assignments}, kinds, year, semester)
    result = defaultdict(list)
    for assignment in assignments:
        for kind in kinds:
            scope = (assignment.coordinator_id, assignment.student_id, kind)
            row = scoped.get(scope) or scoped.get((assignment.coordinator_id, None, kind))
            if row is not None:
                result[assignment.student_id].append((row, status_for(statuses, assignment.student_id, kind)))
    return result


def urgency(due_date, status, today):
    if status not in ACTION_STATUSES:
        return None
    if due_date < today:
        return "overdue"
    if due_date <= today + timedelta(days=DUE_SOON_DAYS):
        return "due_soon"
    return None


def serialize(row, status, today):
    return {"document_type": row.document_type, "label": DOCUMENTS[row.document_type],
            "due_date": row.due_date, "individual": row.student_id is not None,
            "status": status, "urgency": urgency(row.due_date, status, today)}


def reminder_period(due_date, status, today):
    level = urgency(due_date, status, today)
    if level == "due_soon":
        return due_date
    if level == "overdue":
        days = (today - due_date).days
        return due_date + timedelta(days=1 + 7 * ((days - 1) // 7))
    return None


def stage_reminders(db, year, semester, local, created_at, source, reminder):
    if not 9 <= local.hour < 20 or not available(db):
        return 0
    deadlines = term_deadlines(db, year, semester).all()
    windows = {row.coordinator_id for row in deadlines if row.due_date <= local.date() + timedelta(days=DUE_SOON_DAYS)}
    if not windows:
        return 0
    assignments = active_assignments(db, year, semester).filter(
        CoordinatorStudentAssignment.coordinator_id.in_(windows),
    ).all()
    rows = effective_rows(db, assignments, deadlines, year, semester)
    disabled = {user_id for user_id, in db.query(NotificationSettings.user_id).filter(
        NotificationSettings.user_id.in_(rows), NotificationSettings.document_reminders.is_(False),
    )}
    count = 0
    for student_id, deadlines in rows.items():
        if student_id in disabled:
            continue
        for row, status in deadlines:
            period = reminder_period(row.due_date, status, local.date())
            if period is None or db.get(DocumentDeadlineReceipt, (row.id, student_id, row.due_date, period)):
                continue
            label = DOCUMENTS[row.document_type]
            overdue = local.date() > row.due_date
            due = f"{row.due_date:%b} {row.due_date.day}, {row.due_date.year}"
            action = "Upload a corrected copy" if status in {"rejected", "approval_revoked"} else "Upload your document"
            db.add(DocumentDeadlineReceipt(deadline_id=row.id, student_id=student_id, due_date=row.due_date, period=period))
            db.add(Notification(user_id=student_id, type=NotificationType.DOCUMENT,
                title=f"{label} {'overdue' if overdue else 'due soon'}",
                message=f"{action}. {'It was due' if overdue else 'It is due'} {due}.",
                created_at=created_at, data=json.dumps({
                    "source": source, "reminder_kind": REMINDER_KIND,
                    "deadline_id": row.id, "due_date": row.due_date.isoformat(),
                    "period": period.isoformat(), "route": reminder.route,
                    "document_type": row.document_type, "overdue": overdue,
                    "web_path": "/student/documents",
                })))
            count += 1
    return count


def phone_preview(data):
    kind = data.get("document_type")
    if not isinstance(kind, str) or kind not in DOCUMENTS:
        return None
    try:
        date_due = date.fromisoformat(data.get("due_date"))
    except (TypeError, ValueError):
        return None
    overdue = data.get("overdue") is True
    return (f"{DOCUMENTS[kind]} {'overdue' if overdue else 'due soon'}",
            f"Open Documents. {'Due date was' if overdue else 'Due'} {date_due:%b} {date_due.day}, {date_due.year}.")


def reminder_current(db, user_id, data, year, semester, today):
    if not available(db):
        return False
    assignments = active_assignments(db, year, semester).filter(
        CoordinatorStudentAssignment.student_id == user_id,
    ).all()
    deadlines = term_deadlines(db, year, semester).filter(
        DocumentDeadline.coordinator_id.in_({row.coordinator_id for row in assignments}),
    ).all()
    for row, status in effective_rows(db, assignments, deadlines, year, semester).get(user_id, ()):
        if row.id == data.get("deadline_id") and row.due_date.isoformat() == data.get("due_date"):
            period = reminder_period(row.due_date, status, today)
            return period is not None and period.isoformat() == data.get("period")
    return False
