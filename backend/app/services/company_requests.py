"""Company-request status follows the governing MOA and intake rules."""
from hashlib import sha256
from unicodedata import normalize

from sqlalchemy import inspect, text

from app.core.assignment_access import get_current_academic_term
from app.models.company import Company
from app.models.company_request import CompanyRequest, utcnow
from app.services import company_intake
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue

MESSAGES = {
    "under_review": ("Company request under review", "Career Center is reviewing your requested company."),
    "awaiting_moa": ("Company request awaiting MOA", "Career Center is working on the agreement for your requested company."),
    "awaiting_intake": ("Company request awaiting intake", "Your requested company has a valid agreement. Applications open when intake and slots are available."),
    "available": ("Requested company available to apply", "Open Find a company to review the partner and apply."),
    "declined": ("Company request declined", "Open Find a company to read Career Center’s decision."),
}


def available(db):
    return inspect(db.connection()).has_table(CompanyRequest.__tablename__)


def company_key(name):
    normalized = " ".join(normalize("NFKC", name).casefold().split())
    return sha256(normalized.encode("utf-8")).hexdigest()


def current_requests(db, year, semester):
    return db.query(CompanyRequest).filter_by(academic_year=year, semester=semester)


def company_states(db, rows, year, semester):
    ids = {row.company_id for row in rows if row.company_id}
    partners = db.query(Company).filter(Company.id.in_(ids)).all() if ids else []
    return ({partner.id: partner for partner in partners},
            company_intake.summaries(db, partners, year, semester) if partners else {})


def request_status(row, intake):
    if row.status != "linked":
        return row.status
    if not intake or intake["status"] in ("moa_expired", "moa_unavailable"):
        return "awaiting_moa"
    if intake["can_apply"]:
        return "available"
    return "awaiting_intake"


def serialize(row, companies, intakes, student_name=None):
    company = companies.get(row.company_id)
    stage = request_status(row, intakes.get(row.company_id))
    return {
        "id": row.id, "company_name": row.company_name, "address": row.address,
        "contact_person": row.contact_person, "contact_email": row.contact_email,
        "contact_phone": row.contact_phone, "reason": row.reason, "status": stage,
        "company": {"id": company.id, "name": company.name} if company else None,
        "student_name": student_name, "review_note": row.review_note, "version": row.version,
        "created_at": row.created_at, "updated_at": row.updated_at,
    }


def notify_update(db, row, stage, scope):
    title, message = MESSAGES[stage]
    enqueue(db, {row.student_id}, "application", title, message,
            {"source": "company_request", "request_id": row.id, "status": stage}, scope=scope)
    row.notified_status = stage


def process_updates(db):
    if not available(db):
        return 0
    if db.bind.dialect.name == "postgresql" and not db.execute(
        text("SELECT pg_try_advisory_xact_lock(87411926)")
    ).scalar():
        db.rollback()
        return 0
    year, semester = get_current_academic_term(db)
    rows = current_requests(db, year, semester).filter_by(status="linked").with_for_update(skip_locked=True).all()
    _, intakes = company_states(db, rows, year, semester)
    changed = [(row, stage) for row in rows
               if (stage := request_status(row, intakes.get(row.company_id))) != row.notified_status]
    if changed:
        scope = NotificationScope(db)
        for row, stage in changed:
            row.updated_at = utcnow()
            notify_update(db, row, stage, scope)
    db.commit()
    return len(changed)
