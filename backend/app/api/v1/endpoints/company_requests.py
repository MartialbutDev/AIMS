"""Student suggestions and Career Center review of prospective internship hosts."""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, ConfigDict, EmailStr, Field, StringConstraints, model_validator
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.assignment_access import get_current_academic_term
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.company import Company
from app.models.company_request import CompanyRequest, utcnow
from app.core.assignment_access import coordinator_student_ids
from app.models.user import User, UserRole
from app.services import company_intake, company_requests as service
from app.services.notification_scope import NotificationScope
from app.services.workflow_notifications import enqueue

router = APIRouter(prefix="/company-requests", tags=["Company requests"])


class RequestInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    company_name: str = Field(min_length=2, max_length=255)
    address: str = Field(min_length=3, max_length=500)
    contact_person: str | None = Field(default=None, max_length=100)
    contact_email: Annotated[EmailStr, StringConstraints(max_length=255)] | None = None
    contact_phone: str | None = Field(default=None, min_length=5, max_length=40)
    reason: str = Field(min_length=5, max_length=500)

    @model_validator(mode="after")
    def require_contact(self):
        if not (self.contact_email or self.contact_phone):
            raise ValueError("Provide a company contact email or phone number.")
        return self


class ReviewInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    action: Literal["awaiting_moa", "link", "decline"]
    company_id: str | None = Field(default=None, max_length=36)
    note: str = Field(default="", max_length=500)
    version: int = Field(ge=1)


def current_term(db):
    if not service.available(db):
        raise HTTPException(503, "Company requests are unavailable. Ask your administrator to apply the database update.")
    return get_current_academic_term(db)


def career_center(actor):
    if actor.role != UserRole.CAREER_CENTER:
        raise HTTPException(403, "Career Center access required.")


@router.post("")
def submit_request(payload: RequestInput, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role != UserRole.STUDENT:
        raise HTTPException(403, "Student access required.")
    year, semester = current_term(db)
    key = service.company_key(payload.company_name)
    db.query(User.id).filter_by(id=actor.id).with_for_update().one()
    existing = service.current_requests(db, year, semester).filter(
        CompanyRequest.student_id == actor.id, CompanyRequest.company_key == key, CompanyRequest.status != "declined",
    ).first()
    if existing:
        companies, intakes = service.company_states(db, [existing], year, semester)
        return {"request": service.serialize(existing, companies, intakes), "existing_company": None, "duplicate": True}

    matches = db.query(Company.id, Company.name).filter(Company.is_active.is_(True)).all()
    match = next((entry for entry in matches if service.company_key(entry.name) == key), None)
    partner = db.get(Company, match.id) if match else None
    if partner and company_intake.summaries(db, [partner], year, semester)[partner.id]["can_apply"]:
        return {"request": None, "existing_company": {"id": partner.id, "name": partner.name}, "duplicate": False}

    row = CompanyRequest(**payload.model_dump(), company_key=key, student_id=actor.id,
                         academic_year=year, semester=semester, company_id=partner.id if partner else None)
    db.add(row)
    db.flush()
    scope = NotificationScope(db)
    enqueue(db, scope.roles["career_center"] | scope.coordinators[actor.id], "application",
            "New internship company request", "A student requested a company. Open the request queue for details.",
            {"source": "company_request", "request_id": row.id}, scope=scope)
    db.commit()
    companies, intakes = service.company_states(db, [row], year, semester)
    return {"request": service.serialize(row, companies, intakes), "existing_company": None, "duplicate": False}


@router.get("")
def list_requests(offset: int = Query(0, ge=0), limit: int = Query(20, ge=1, le=50),
                  request_id: str | None = Query(None, max_length=36),
                  db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role not in (UserRole.STUDENT, UserRole.COORDINATOR, UserRole.CAREER_CENTER):
        raise HTTPException(403, "Company request access is unavailable for this role.")
    year, semester = current_term(db)
    query = service.current_requests(db, year, semester)
    if actor.role == UserRole.STUDENT:
        query = query.filter_by(student_id=actor.id)
    elif actor.role == UserRole.COORDINATOR:
        assigned = coordinator_student_ids(db, actor, year, semester)
        query = query.filter(CompanyRequest.student_id.in_(assigned))
    if request_id:
        query = query.filter_by(id=request_id)
        offset = 0
    total = query.count()
    rows = query.order_by(CompanyRequest.updated_at.desc(), CompanyRequest.id).offset(offset).limit(limit).all()
    companies, intakes = service.company_states(db, rows, year, semester)
    students = {}
    if actor.role != UserRole.STUDENT and rows:
        students = {user.id: " ".join(filter(None, (user.first_name, user.last_name))) for user in db.query(User).filter(
            User.id.in_({row.student_id for row in rows}))}
    return {"items": [service.serialize(row, companies, intakes, students.get(row.student_id)) for row in rows], "total": total}


@router.get("/partners")
def find_partners(q: str = Query("", max_length=255), db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    career_center(actor)
    query = db.query(Company.id, Company.name)
    if q.strip():
        query = query.filter(func.lower(Company.name).contains(q.strip().lower(), autoescape=True))
    return [{"id": row.id, "name": row.name} for row in query.order_by(Company.name).limit(20)]


@router.put("/{request_id}")
def review_request(request_id: str, payload: ReviewInput, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    career_center(actor)
    year, semester = current_term(db)
    row = service.current_requests(db, year, semester).filter_by(id=request_id).with_for_update().first()
    if not row:
        raise HTTPException(404, "Company request not found.")
    if row.version != payload.version or row.status == "declined":
        raise HTTPException(409, "The request changed or is closed. Refresh the queue.")
    if payload.action == "link":
        partner = db.get(Company, payload.company_id) if payload.company_id else None
        if not partner:
            raise HTTPException(422, "Select a registered company to link.")
        row.company_id = partner.id
        row.status = "linked"
    elif payload.action == "decline":
        if not payload.note:
            raise HTTPException(422, "Enter a reason for declining this request.")
        row.status = "declined"
    else:
        if row.status == "linked":
            raise HTTPException(409, "This request is linked. Its status follows the company’s MOA and intake.")
        row.status = "awaiting_moa"
    row.review_note = payload.note or None
    row.reviewed_by = actor.id
    row.updated_at = utcnow()
    row.version += 1
    companies, intakes = service.company_states(db, [row], year, semester)
    result = service.serialize(row, companies, intakes)
    if result["status"] != row.notified_status or payload.note:
        service.notify_update(db, row, result["status"], NotificationScope(db))
    db.commit()
    return result
