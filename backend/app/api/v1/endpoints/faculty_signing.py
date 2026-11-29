"""Admin signing assignments and the faculty inbox."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.endpoints.placement_letters import (
    read_signed_pdf, render_word_template, signed_pdf_response, word_download, write_signed_pdf,
)
from app.core.assignment_access import coordinator_student_ids, get_current_academic_term, has_active_dean_designation
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.application import Application, ApplicationStatus
from app.models.faculty_signing import FacultyLetter
from app.models.user import User, UserRole
from app.services import faculty_signing as flow
from app.services.placement_letter import SignedPdfConfirmation, confirm_signed_pdf, now, replace_signed_pdf, require_pdf_version
from app.services.placement_ocr import check_signed_pdf

router = APIRouter(tags=["Academic information and faculty signing"])
OPEN = (ApplicationStatus.PENDING, ApplicationStatus.REVIEWING)


def faculty(actor: User = Depends(get_current_user)):
    if not actor.is_active or actor.role not in (UserRole.COORDINATOR, UserRole.DEPARTMENT_HEAD, UserRole.DEAN):
        raise HTTPException(403, "Faculty signing access required.")
    return actor


def ensure_ready(db):
    if not flow.available(db):
        raise HTTPException(503, "Apply the academic signing database update first.")





@router.get("/faculty-letters/access")
def inbox_access(db: Session = Depends(get_db), actor: User = Depends(faculty)):
    if not flow.available(db):
        return {"allowed": False, "department_program": None}
    term = get_current_academic_term(db)
    dean = flow.signing_dean(db) if actor.role == UserRole.DEAN else None
    current_officer = actor.is_department_head or (dean and dean.id == actor.id)
    return {"allowed": bool(current_officer or flow.accessible_letters(db, actor).with_entities(FacultyLetter.id).first()
                            or has_active_dean_designation(db, actor.id, *term)),
            "department_program": actor.department_program if actor.is_department_head and actor.role in (UserRole.COORDINATOR, UserRole.DEPARTMENT_HEAD) else None}


@router.get("/faculty-letters")
def inbox(response: Response, offset: int = Query(0, ge=0),
          db: Session = Depends(get_db), actor: User = Depends(faculty)):
    ensure_ready(db)
    response.headers["Cache-Control"] = "private, no-store"
    query = flow.accessible_letters(db, actor)
    rows = query.order_by(FacultyLetter.data["created_at"].as_string().desc(), FacultyLetter.id).offset(offset).limit(25).all()
    return {"items": [flow.serialize(row, actor) for row in rows], "total": query.count()}


def accessible(db, actor, identifier, lock=False):
    ensure_ready(db)
    query = flow.accessible_letters(db, actor).filter(FacultyLetter.id == identifier)
    if lock:
        query = query.populate_existing().with_for_update()
    row = query.first()
    if not row:
        raise HTTPException(404, "Letter not found.")
    return row


@router.get("/faculty-letters/{identifier}")
def letter_detail(identifier: str, response: Response, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier)
    response.headers["Cache-Control"] = "private, no-store"
    forwarded = []
    for (placement,) in db.query(Application.placement_letter).filter(Application.id.in_(row.data["application_ids"])):
        if placement and placement.get("faculty_letter_id") == row.id and placement.get("sent_at"):
            forwarded.append(placement["sent_at"])
    return {**flow.serialize(row, actor), "students": [{"number": entry[0], "name": entry[1]} for entry in row.data["roster"]],
            "forwarded_count": len(forwarded), "last_forwarded_at": max(forwarded, default=None)}


@router.get("/faculty-letters/{identifier}/word")
def letter_word(identifier: str, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier)
    return word_download(render_word_template(row.data["values"], row.data["roster"], dual=row.data["dual"]),
                         "group-letter-of-intent-and-endorsement.docx")


def linked_applications(db, row):
    ids = row.data["application_ids"]
    return db.query(Application).filter(Application.id.in_(ids)).order_by(Application.id).populate_existing().with_for_update(of=Application).all()


def require_open_roster(db, row, apps):
    coordinator = db.get(User, row.coordinator_id)
    assigned_students = coordinator_student_ids(db, coordinator, row.academic_year, row.semester) if coordinator else set()
    if (len(apps) != len(row.data["application_ids"]) or any(
        app.student_id not in assigned_students or app.status not in OPEN
        or (app.placement_letter or {}).get("faculty_letter_id") != row.id for app in apps
    )):
        raise HTTPException(409, "The applications changed. The coordinator can void this letter and prepare a new one.")


class SignatureTurn(BaseModel):
    role: str = Field(min_length=1, max_length=35)


@router.post("/faculty-letters/{identifier}/sign")
def confirm_signature(identifier: str, body: SignatureTurn, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier, lock=True)
    data = row.data
    recorded = data["signatures"].get(body.role)
    if recorded and recorded["recorded_by"] == actor.id:
        return flow.serialize(row, actor)
    pending = flow.next_step(row)
    if not pending or pending["user_id"] != actor.id or pending["role"] != body.role:
        raise HTTPException(409, "This letter is not awaiting your signature.")
    apps = linked_applications(db, row)
    require_open_roster(db, row, apps)
    signatures = {**data["signatures"], body.role: {"at": now(), "recorded_by": actor.id}}
    row.data = {**data, "signatures": signatures}
    for app in apps:
        app.placement_letter = {**app.placement_letter, "signatures": signatures}
    next_signer = flow.next_step(row)
    if next_signer:
        flow.alert(db, row, {next_signer["user_id"]}, "Letter of Intent ready for your signature",
                   "The previous signature was recorded. Open Documents to Sign to review the letter.")
    else:
        flow.alert(db, row, {row.coordinator_id}, "Letter of Intent signatures complete",
                   "The letter has been signed by all required signers and is ready for pickup at the Dean’s Office.")
    db.commit()
    return flow.serialize(row, actor)


def editable_scan(db, actor, identifier):
    row = accessible(db, actor, identifier, lock=True)
    if actor.id != row.coordinator_id:
        raise HTTPException(403, "Only the letter’s coordinator can update the signed copy.")
    term = (row.academic_year, row.semester)
    if term != get_current_academic_term(db) or not has_active_dean_designation(db, actor.id, *term):
        raise HTTPException(403, "An active coordinator designation for the current term is required.")
    if row.data.get("voided_at") or flow.next_step(row):
        raise HTTPException(409, "Record the required paper signatures before uploading.")
    apps = linked_applications(db, row)
    require_open_roster(db, row, apps)
    if any(app.placement_letter.get("sent_at") for app in apps):
        raise HTTPException(409, "A forwarded copy is read-only.")
    return row, apps


@router.post("/faculty-letters/{identifier}/signed")
def upload_group_scan(identifier: str, file: UploadFile, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row, apps = editable_scan(db, actor, identifier)
    relative, path = write_signed_pdf(read_signed_pdf(file, max_pages=100))
    row.data = replace_signed_pdf(row.data, relative, actor)
    for app in apps:
        app.placement_letter = {**app.placement_letter, "signed_file": relative, "signed_pdf_review": None}
    try:
        db.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return flow.serialize(row, actor)


@router.post("/faculty-letters/{identifier}/signed/confirm")
def confirm_group_scan(identifier: str, body: SignedPdfConfirmation, db: Session = Depends(get_db),
                       actor: User = Depends(faculty)):
    row, apps = editable_scan(db, actor, identifier)
    review = confirm_signed_pdf(row.data, body.version, actor)
    row.data = {**row.data, "signed_pdf_review": review}
    for app in apps:
        app.placement_letter = {**app.placement_letter, "signed_pdf_review": review}
    db.commit()
    return flow.serialize(row, actor)


@router.get("/faculty-letters/{identifier}/signed")
def signed_group_scan(identifier: str, version: str | None = None, db: Session = Depends(get_db),
                      actor: User = Depends(faculty)):
    return signed_pdf_response(accessible(db, actor, identifier).data, version)


@router.get("/faculty-letters/{identifier}/signed/ocr")
def check_group_scan(identifier: str, version: str, response: Response, db: Session = Depends(get_db),
                     actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier)
    data = row.data
    require_pdf_version(data, version)
    company = data.get("values", {}).get("company_name") or row.company_name
    numbers = tuple(entry[0] for entry in data["roster"])
    relative = data["signed_file"]
    db.rollback()
    response.headers["Cache-Control"] = "private, no-store"
    return check_signed_pdf(relative, company, numbers)


@router.post("/faculty-letters/{identifier}/void")
def void_letter(identifier: str, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier, lock=True)
    if actor.id != row.coordinator_id:
        raise HTTPException(403, "Only the letter’s coordinator can void it.")
    apps = linked_applications(db, row)
    if any((app.placement_letter or {}).get("sent_at") and app.placement_letter.get("faculty_letter_id") == row.id for app in apps):
        raise HTTPException(409, "A forwarded letter must stay in the record.")
    if not row.data.get("voided_at"):
        row.data = {**row.data, "voided_at": now()}
        for app in apps:
            if (app.placement_letter or {}).get("faculty_letter_id") == row.id:
                app.placement_letter = {}
        flow.alert(db, row, {row.data["department_head_id"], row.data["dean_id"]}, "Letter of Intent withdrawn",
                   "This letter is closed. Its signature history remains available.")
        db.commit()
    return flow.serialize(row, actor)
