"""Send one alert per company, expiry date and warning stage."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import case, inspect

from app.models.application import Application, ApplicationStatus
from app.models.company import Company, CompanyMOAAlertReceipt as Receipt
from app.models.direct_placement import DirectPlacement
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment as Deployment
from app.services.notification_scope import NotificationScope
from app.services.partnership_service import MOA_EXPIRING_WITHIN_DAYS, moa_state
from app.services.workflow_notifications import enqueue


def notify_affected_placements(db, scope, tables, company, data, title, message):
    year, semester = scope.term
    started = db.query(Deployment.student_id).filter_by(
        company_id=company.id, academic_year=year, semester=semester,
    ).filter(Deployment.status.in_([DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED]))
    apps = db.query(Application).filter_by(company_id=company.id, academic_year=year, semester=semester).filter(
        Application.status.in_([
            ApplicationStatus.PENDING, ApplicationStatus.REVIEWING, ApplicationStatus.ENDORSED,
            ApplicationStatus.INTERVIEW, ApplicationStatus.ACCEPTED,
        ]),
        ~Application.student_id.in_(started),
    )
    student_targets = {app.student_id: {'application_id': app.id} for app in apps}
    staff_recipients = {coordinator for student_id in student_targets for coordinator in scope.coordinators[student_id]}
    if DirectPlacement.__tablename__ in tables:
        proposals = db.query(DirectPlacement).filter_by(
            company_id=company.id, academic_year=year, semester=semester,
        ).filter(DirectPlacement.status.in_(['pending', 'released']), ~DirectPlacement.student_id.in_(started))
        for proposal in proposals:
            student_targets.setdefault(proposal.student_id, {'placement_id': proposal.id})
            staff_recipients.add(proposal.proposed_by)
    for student_id, target in student_targets.items():
        enqueue(db, {student_id}, 'system', title, message, {**data, **target}, scope=scope)
    enqueue(db, staff_recipients, 'system', title, message, data, scope=scope)


def process_moa_alerts(db, today=None):
    today = today or datetime.now(timezone(timedelta(hours=8))).date()
    tables = set(inspect(db.connection()).get_table_names())
    if Receipt.__tablename__ not in tables:
        return 0
    stage = case((Company.moa_expires_at < today, 'expired'), else_='expiring')
    sent = db.query(Receipt.company_id).filter(
        Receipt.company_id == Company.id, Receipt.expires_at == Company.moa_expires_at, Receipt.stage == stage,
    ).exists()
    candidates = db.query(Company).filter(
        Company.is_active.is_(True), Company.is_moa_signed.is_(True),
        Company.moa_expires_at <= today + timedelta(days=MOA_EXPIRING_WITHIN_DAYS), ~sent,
    ).order_by(Company.id).with_for_update(skip_locked=True).all()
    if not candidates:
        return 0

    scope = NotificationScope(db)
    count = 0
    for company in candidates:
        state = moa_state(company, today=today)
        if not state['ready'] and not state['expired']:
            continue
        expiry = company.moa_expires_at
        expired = state['expired']
        phase = 'expired' if expired else 'expiring'
        if db.get(Receipt, (company.id, expiry, phase)):
            continue
        recipients = scope.roles['career_center'] | scope.supervisors[company.id]
        data = {'source': 'company_moa', 'company_id': company.id, 'expires_at': expiry.isoformat(), 'action': phase}
        title = 'Company MOA expired' if expired else 'Company MOA expiring soon'
        message = (f'{company.name}’s MOA expired on {expiry:%b %d, %Y}. '
                   'Applications are paused until the agreement is renewed.' if expired else
                   f'{company.name}’s MOA expires on {expiry:%b %d, %Y}. Review the agreement before it expires.')
        enqueue(db, recipients, 'system', title, message, data, scope=scope)
        if expired:
            notify_affected_placements(db, scope, tables, company, data, title, message)
        db.add(Receipt(company_id=company.id, expires_at=expiry, stage=phase))
        count += 1
    db.commit()
    return count
