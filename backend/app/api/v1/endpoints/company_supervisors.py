"""Invite and manage supervisors for a specific company."""
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import logging
from secrets import token_urlsafe
from urllib.parse import urlsplit, urlunsplit

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.v1.endpoints.companies import require_company_manager
from app.core.config import settings
from app.core.database import get_db
from app.core.mailer import _link_with_token, email_is_configured, send_action_email
from app.core.security import get_password_hash
from app.models.company import Company
from app.models.company_supervisor_invitation import CompanySupervisorAccessEvent as AccessEvent
from app.models.company_supervisor_invitation import CompanySupervisorInvitation as Invitation
from app.models.hte_supervisor_company import HTESupervisorCompany as Link
from app.models.user import User, UserRole
from app.services import emailjs_delivery

router = APIRouter(tags=["Company supervisors"])
company_path = "/companies/{company_id}/supervisors"
invitation_lifetime = timedelta(hours=48)
resend_interval = timedelta(minutes=1)
logger = logging.getLogger(__name__)


class InvitationInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    first_name: str = Field(min_length=1, max_length=100)
    last_name: str = Field(min_length=1, max_length=100)
    email: EmailStr = Field(max_length=255)
    existing_supervisor_id: str | None = Field(default=None, min_length=1, max_length=36)


class AcceptInvitation(BaseModel):
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    password: str = Field(min_length=8, max_length=128)


def utcnow():
    return datetime.now(timezone.utc).replace(tzinfo=None)


def stamp(value):
    return value.replace(tzinfo=timezone.utc).isoformat()


def company_record(db, company_id, *, lock=False):
    query = db.query(Company).filter_by(id=company_id)
    company = (query.populate_existing().with_for_update() if lock else query).first()
    if not company:
        raise HTTPException(404, "Company not found.")
    return company


def require_active_company(company):
    if not company.is_active:
        raise HTTPException(409, "Reactivate the company before granting supervisor access.")


def user_for_email(db, email, *, lock=False):
    query = db.query(User).filter(func.lower(User.email) == email)
    if lock:
        query = query.populate_existing().with_for_update()
    matches = query.limit(2).all()
    if len(matches) > 1:
        raise HTTPException(409, "This email matches multiple accounts. Ask Admin for help.")
    return matches[0] if matches else None


def user_name(user):
    return " ".join(filter(None, [user.first_name, user.middle_name, user.last_name]))


def audit(db, company_id, actor, action, email):
    db.add(AccessEvent(company_id=company_id, actor_id=actor.id, actor_name=user_name(actor),
                       action=action, subject_email=email, occurred_at=utcnow()))


def commit(db):
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "The account or company access changed. Refresh and try again.") from exc


def send_invitation(db, email, company_name, token):
    try:
        origin = urlsplit(settings.COMPANY_INVITATION_URL or settings.PASSWORD_RESET_URL or "")
        if origin.scheme not in {"http", "https"} or not origin.hostname or origin.username or origin.password:
            return False
        action_url = urlunsplit((origin.scheme, origin.netloc, "/accept-company-invitation", "", ""))
        template_id = settings.EMAILJS_COMPANY_INVITATION_TEMPLATE_ID
        if template_id:
            if origin.scheme != "https" or template_id == settings.EMAILJS_OTP_TEMPLATE_ID:
                return False
            try:
                emailjs_delivery.send_template(db, template_id, {
                    "to_email": email,
                    "company_name": company_name,
                    "invitation_url": _link_with_token(action_url, token, token_in_fragment=True),
                    "expires_hours": int(invitation_lifetime.total_seconds() / 3600),
                }, user_agent="AIMS/1.0 (company-invitation backend)")
            finally:
                # The invitation is already saved. Persist provider pacing even on delivery failure.
                db.commit()
            return True
        if not email_is_configured():
            return False
        send_action_email(email, "Your AIMS Company Supervisor invitation",
            f"You have been invited to supervise interns for {company_name}. "
            "Open this link within 48 hours to set your password and activate your account.",
            action_url, token, token_in_fragment=True)
    except Exception:
        logger.warning("Company supervisor invitation email delivery failed")
        return False
    return True


def issue(db, row, company_name, actor, action):
    token = token_urlsafe(32)
    row.token_digest = sha256(token.encode()).hexdigest()
    row.issued_at = utcnow()
    row.expires_at = row.issued_at + invitation_lifetime
    audit(db, row.company_id, actor, action, row.email)
    email = row.email
    commit(db)
    return {"status": "invited", "email_sent": send_invitation(db, email, company_name, token)}


@router.get(company_path)
def get_supervisors(company_id: str, response: Response, db: Session = Depends(get_db),
                    actor: User = Depends(require_company_manager)):
    company_record(db, company_id)
    response.headers["Cache-Control"] = "private, no-store"
    links = db.query(Link, User).join(User, User.id == Link.supervisor_id).filter(
        Link.company_id == company_id, Link.is_active.is_(True), User.role == UserRole.HTE_SUPERVISOR,
    ).order_by(User.last_name, User.first_name).all()
    rows = db.query(Invitation).filter(Invitation.company_id == company_id, Invitation.token_digest.isnot(None)
        ).order_by(Invitation.issued_at.desc()).all()
    events = db.query(AccessEvent).filter_by(company_id=company_id
        ).order_by(AccessEvent.occurred_at.desc(), AccessEvent.id).limit(15).all()
    current = utcnow()
    return {
        "supervisors": [{"id": link.id, "name": user_name(user), "email": user.email,
                         "status": "active" if user.is_active else "inactive"} for link, user in links],
        "invitations": [{"id": row.id, "name": f"{row.first_name} {row.last_name}", "email": row.email,
                         "status": "pending" if row.expires_at > current else "expired",
                         "expires_at": stamp(row.expires_at)} for row in rows],
        "history": [{"id": event.id, "action": event.action, "email": event.subject_email,
                     "actor": event.actor_name, "at": stamp(event.occurred_at)} for event in events],
    }


@router.post(company_path + "/invitations")
def add_supervisor(company_id: str, body: InvitationInput, db: Session = Depends(get_db),
                   actor: User = Depends(require_company_manager)):
    email = str(body.email).lower()
    # Existing access management locks the user before the company.
    supervisor = user_for_email(db, email, lock=bool(body.existing_supervisor_id))
    company = company_record(db, company_id, lock=True)
    require_active_company(company)
    invitation = db.query(Invitation).filter_by(company_id=company_id, email=email).first()
    if not supervisor:
        supervisor = user_for_email(db, email)
    if supervisor:
        if supervisor.role != UserRole.HTE_SUPERVISOR or not supervisor.is_active:
            raise HTTPException(409, "This email belongs to an account that cannot be linked. Ask Admin for help.")
        link = db.query(Link).filter_by(supervisor_id=supervisor.id, company_id=company_id).first()
        if link and link.is_active:
            return {"status": "already_linked"}
        if body.existing_supervisor_id != supervisor.id:
            return {"status": "confirm_existing", "supervisor": {
                "id": supervisor.id, "name": user_name(supervisor), "email": supervisor.email,
            }}
        if link:
            link.is_active = True
        else:
            db.add(Link(supervisor_id=supervisor.id, company_id=company_id, is_active=True))
        if invitation:
            invitation.token_digest = None
        audit(db, company_id, actor, "access_linked", email)
        commit(db)
        return {"status": "linked"}

    if body.existing_supervisor_id:
        raise HTTPException(409, "This account changed. Search for the supervisor again.")
    if invitation and invitation.token_digest and invitation.expires_at > utcnow():
        return {"status": "already_pending"}
    if not invitation:
        invitation = Invitation(company_id=company_id, email=email)
        db.add(invitation)
    invitation.first_name, invitation.last_name = body.first_name, body.last_name
    return issue(db, invitation, company.name, actor, "invitation_created")


def invitation_for_company(db, company_id, invitation_id):
    row = db.query(Invitation).filter_by(id=invitation_id, company_id=company_id).first()
    if not row or not row.token_digest:
        raise HTTPException(404, "Pending invitation not found.")
    return row


@router.post(company_path + "/invitations/{invitation_id}/resend")
def resend_invitation(company_id: str, invitation_id: str, db: Session = Depends(get_db),
                      actor: User = Depends(require_company_manager)):
    company = company_record(db, company_id, lock=True)
    require_active_company(company)
    row = invitation_for_company(db, company_id, invitation_id)
    if user_for_email(db, row.email):
        raise HTTPException(409, "An account now exists for this email. Use Add company supervisor to link it, or ask Admin for help.")
    if row.issued_at + resend_interval > utcnow():
        raise HTTPException(429, "Wait one minute before resending this invitation.")
    return issue(db, row, company.name, actor, "invitation_resent")


@router.delete(company_path + "/invitations/{invitation_id}")
def cancel_invitation(company_id: str, invitation_id: str, db: Session = Depends(get_db),
                      actor: User = Depends(require_company_manager)):
    company_record(db, company_id, lock=True)
    row = invitation_for_company(db, company_id, invitation_id)
    row.token_digest = None
    audit(db, company_id, actor, "invitation_cancelled", row.email)
    commit(db)
    return {"status": "cancelled"}


@router.delete(company_path + "/links/{link_id}")
def remove_link(company_id: str, link_id: str, db: Session = Depends(get_db),
                actor: User = Depends(require_company_manager)):
    link = db.query(Link).filter_by(id=link_id, company_id=company_id).first()
    if not link:
        raise HTTPException(404, "Company supervisor link not found.")
    supervisor = db.query(User).filter_by(id=link.supervisor_id).with_for_update().first()
    company_record(db, company_id, lock=True)
    link = db.query(Link).filter_by(id=link_id, company_id=company_id).populate_existing().first()
    if not supervisor or not link:
        raise HTTPException(404, "Company supervisor link not found.")
    if link.is_active:
        link.is_active = False
        audit(db, company_id, actor, "access_removed", supervisor.email)
        commit(db)
    return {"status": "removed"}


@router.post("/auth/company-supervisor-invitations/accept")
def accept_invitation(body: AcceptInvitation, db: Session = Depends(get_db)):
    digest = sha256(body.token.encode()).hexdigest()
    company_id = db.query(Invitation.company_id).filter_by(token_digest=digest).scalar()
    invalid = "This invitation has expired or was cancelled or used. Ask Career Center for a new invitation."
    if not company_id:
        raise HTTPException(400, invalid)
    company = company_record(db, company_id, lock=True)
    row = db.query(Invitation).filter_by(company_id=company_id, token_digest=digest).first()
    if not row or row.expires_at <= utcnow() or not company.is_active:
        raise HTTPException(400, invalid)
    if user_for_email(db, row.email):
        raise HTTPException(409, "This email already has an AIMS account. Ask Career Center to link your company access.")
    supervisor = User(email=row.email, first_name=row.first_name, last_name=row.last_name,
                      role=UserRole.HTE_SUPERVISOR, is_active=True, is_verified=True,
                      hashed_password=get_password_hash(body.password))
    db.add(supervisor)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "This email already has an AIMS account. Ask Career Center to link your company access.") from None
    db.add(Link(supervisor_id=supervisor.id, company_id=company_id, is_active=True))
    row.token_digest = None
    audit(db, company_id, supervisor, "invitation_accepted", supervisor.email)
    commit(db)
    return {"message": "Your company account is active. Sign in as Company to continue."}
