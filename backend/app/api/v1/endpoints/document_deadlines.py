"""Set and view document deadlines for the active term."""
from datetime import date
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.assignment_access import coordinator_student_ids, get_current_academic_term, has_active_dean_designation
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.document_deadline import DocumentDeadline
from app.models.user import User, UserRole
from app.services import document_deadlines as service

router = APIRouter(prefix="/document-deadlines", tags=["Document deadlines"])


class DeadlineChange(BaseModel):
    academic_year: str
    semester: str
    document_type: str
    due_date: date | None
    student_id: str | None = None


def validate_kind(kind):
    if kind not in service.DOCUMENTS:
        raise HTTPException(422, "Choose a supported document.")


def current_term(db):
    if not service.available(db):
        raise HTTPException(503, "Document deadline scheduling is unavailable.")
    return get_current_academic_term(db)


def coordinator_term(db, actor):
    if actor.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    year, semester = current_term(db)
    if not has_active_dean_designation(db, actor.id, year, semester):
        raise HTTPException(403, "An active coordinator designation is required.")
    return year, semester


def coordinator_assignments(db, actor, year, semester):
    return service.active_assignments(db, year, semester).filter(
        CoordinatorStudentAssignment.coordinator_id == actor.id,
        CoordinatorStudentAssignment.student_id.in_(coordinator_student_ids(db, actor, year, semester)),
    )


@router.get("/coordinator")
def coordinator_view(document_type: str = "resume", student_id: str | None = None,
                     db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    year, semester = coordinator_term(db, actor)
    validate_kind(document_type)
    assignments = coordinator_assignments(db, actor, year, semester).all()
    options = service.DOCUMENTS
    if student_id is not None:
        if not any(assignment.student_id == student_id for assignment in assignments):
            raise HTTPException(404, "Student assignment not found.")
        options = service.actionable_documents(db, student_id, year, semester)
    selected = document_type if document_type in options else next(iter(options), None)
    deadlines = service.term_deadlines(db, year, semester).filter_by(
        coordinator_id=actor.id, document_type=selected,
    ).all() if selected else []
    today = service.today_in_manila()
    effective = service.effective_rows(db, assignments, deadlines, year, semester)
    users = db.query(User).filter(User.id.in_({row.student_id for row in assignments})).order_by(User.last_name, User.first_name, User.id)
    return {
        "academic_year": year, "semester": semester, "document_types": options,
        "document_type": selected,
        "group_due_date": next((row.due_date for row in deadlines if row.student_id is None), None),
        "students": [
            {"id": student.id, "name": " ".join(filter(None, [student.first_name, student.last_name])),
             "deadline": next((service.serialize(row, status, today) for row, status in effective.get(student.id, ())), None)}
            for student in users
        ],
    }


@router.put("/coordinator")
def save_deadline(payload: DeadlineChange, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    db.query(User.id).filter(User.id == actor.id).with_for_update().one()
    year, semester = coordinator_term(db, actor)
    if (payload.academic_year, payload.semester) != (year, semester):
        raise HTTPException(409, "The active term changed. Reload your deadlines.")
    validate_kind(payload.document_type)
    if payload.student_id is not None:
        if not coordinator_assignments(db, actor, year, semester).filter(
            CoordinatorStudentAssignment.student_id == payload.student_id,
        ).first():
            raise HTTPException(404, "Student assignment not found.")
        if payload.due_date is not None and payload.document_type not in service.actionable_documents(
            db, payload.student_id, year, semester,
        ):
            raise HTTPException(409, "This student no longer needs to submit that document. Reload the deadline options.")

    key = dict(coordinator_id=actor.id, student_id=payload.student_id, academic_year=year,
               semester=semester, document_type=payload.document_type)
    existing = db.query(DocumentDeadline).filter_by(**key).first()
    if payload.due_date is None:
        if existing is not None:
            db.delete(existing)
    else:
        if existing is None:
            existing = DocumentDeadline(id=str(uuid4()), **key)
            db.add(existing)
        existing.due_date = payload.due_date
    db.commit()
    return {"due_date": payload.due_date}


@router.get("/my")
def my_deadlines(db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    if actor.role != UserRole.STUDENT:
        raise HTTPException(403, "Student access required.")
    year, semester = current_term(db)
    assignments = service.active_assignments(db, year, semester).filter(
        CoordinatorStudentAssignment.student_id == actor.id,
    ).all()
    deadlines = service.term_deadlines(db, year, semester).filter(
        DocumentDeadline.coordinator_id.in_({row.coordinator_id for row in assignments}),
    ).all()
    effective = service.effective_rows(db, assignments, deadlines, year, semester)
    today = service.today_in_manila()
    return {"items": [service.serialize(row, status, today)
                      for row, status in sorted(effective.get(actor.id, ()), key=lambda pair: (pair[0].due_date, pair[0].document_type))]}
