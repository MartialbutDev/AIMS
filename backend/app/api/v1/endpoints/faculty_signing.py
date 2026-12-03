"""Admin signing assignments and the faculty inbox."""
from io import BytesIO
from xml.etree import ElementTree
from zipfile import ZipFile
from fastapi import APIRouter, Depends, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.api.v1.endpoints.applications import prepare_coordinator_forwarding
from app.services import direct_placement_service
from app.services.notification_scope import NotificationScope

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
from app.services.placement_letter import SignedPdfConfirmation, confirm_signed_pdf, notify_company_letter, notify_student_letter, now, replace_signed_pdf, require_pdf_version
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


@router.get("/faculty-letters/coordinators")
def inbox_coordinators(response: Response, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    ensure_ready(db)
    response.headers["Cache-Control"] = "private, no-store"
    rows = flow.accessible_letters(db, actor).filter(FacultyLetter.data["voided_at"].as_string().is_(None)).with_entities(
        FacultyLetter.coordinator_id, FacultyLetter.data["steps"], FacultyLetter.data["signatures"],
    )
    coordinators = {}
    for coordinator_id, steps, signatures in rows:
        own_roles = {step["role"] for step in steps if step["user_id"] == actor.id}
        if not own_roles:
            continue
        group = coordinators.setdefault(coordinator_id, {
            "id": coordinator_id, "name": steps[0]["name"], "awaiting": 0, "signed": 0,
        })
        pending = next((step for step in steps if step["role"] not in signatures), None)
        group["signed"] += int(bool(own_roles.intersection(signatures)))
        group["awaiting"] += int(bool(pending and pending["user_id"] == actor.id))
    items = sorted(coordinators.values(), key=lambda row: (row["name"].casefold(), row["id"]))
    return {"items": items, "awaiting": sum(row["awaiting"] for row in items),
            "signed": sum(row["signed"] for row in items)}


@router.get("/faculty-letters")
def inbox(response: Response, offset: int = Query(0, ge=0),
          coordinator_id: str | None = Query(None, max_length=36),
          db: Session = Depends(get_db), actor: User = Depends(faculty)):
    ensure_ready(db)
    response.headers["Cache-Control"] = "private, no-store"
    query = flow.accessible_letters(db, actor)
    if coordinator_id:
        query = query.filter(FacultyLetter.coordinator_id == coordinator_id, FacultyLetter.data["voided_at"].as_string().is_(None))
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
    awaiting_decision = 0
    applications = db.query(Application.placement_letter, Application.status).filter(Application.id.in_(row.data["application_ids"]))
    for placement, status in applications:
        if placement and placement.get("faculty_letter_id") == row.id and placement.get("sent_at"):
            forwarded.append(placement["sent_at"])
            if status in (ApplicationStatus.ENDORSED, ApplicationStatus.INTERVIEW):
                awaiting_decision += 1
    return {**flow.serialize(row, actor), "coordinator_id": row.coordinator_id,
            "coordinator_name": row.data["steps"][0]["name"], "students": [{"number": entry[0], "name": entry[1]} for entry in row.data["roster"]],
            "forwarded_count": len(forwarded), "awaiting_company_decision_count": awaiting_decision,
            "last_forwarded_at": max(forwarded, default=None)}


@router.get("/faculty-letters/{identifier}/word")
def letter_word(identifier: str, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier)
    return word_download(render_word_template(row.data["values"], row.data["roster"], dual=row.data["dual"]),
                         "group-letter-of-intent-and-endorsement.docx")


@router.get("/faculty-letters/{identifier}/preview")
def letter_preview(identifier: str, response: Response, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    row = accessible(db, actor, identifier)
    response.headers["Cache-Control"] = "private, no-store"
    word = render_word_template(row.data["values"], row.data["roster"], dual=row.data["dual"])
    with ZipFile(BytesIO(word)) as bundle:
        document = ElementTree.fromstring(bundle.read("word/document.xml"))
    namespace = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"

    def text(element):
        return "".join(node.text or "" for node in element.iter(namespace + "t"))

    blocks = []
    for element in document.find(namespace + "body"):
        if element.tag == namespace + "tbl":
            rows = [[text(cell) for cell in record.findall(namespace + "tc")]
                    for record in element.findall(namespace + "tr")]
            if rows:
                blocks.append({"rows": rows})
        else:
            paragraph = text(element).strip()
            if paragraph:
                blocks.append({"text": paragraph})
    return {"blocks": blocks}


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
                   "The previous signature was recorded. Open Documents to Sign to review the letter.", action="signature_requested")
    else:
        company_name = row.company_name if len(row.company_name) <= 212 else row.company_name[:209] + "..."
        flow.alert(db, row, {row.coordinator_id}, f"Letter of Intent for {company_name}: signatures complete",
                   "The letter has been signed by all required signers and is ready for pickup at the Dean’s Office.")
        for app in apps:
            notify_student_letter(db, app)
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
    first_upload = not row.data.get("signed_file")
    relative, path = write_signed_pdf(read_signed_pdf(file, max_pages=100))
    try:
        row.data = replace_signed_pdf(row.data, relative, actor)
        for app in apps:
            app.placement_letter = {**app.placement_letter, "signed_file": relative, "signed_pdf_review": None}
            if first_upload:
                notify_student_letter(db, app, uploaded=True)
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


@router.post("/faculty-letters/{identifier}/signed/confirm-and-forward")
def confirm_and_forward_group(identifier: str, body: SignedPdfConfirmation, db: Session = Depends(get_db),
                              actor: User = Depends(faculty)):
    return send_group(db, actor, identifier, reviewed_version=body.version)


@router.post("/faculty-letters/{identifier}/forward")
def forward_group(identifier: str, db: Session = Depends(get_db), actor: User = Depends(faculty)):
    return send_group(db, actor, identifier)


def send_group(db, actor, identifier, *, reviewed_version=None):
    """Serialize group sends and commit the PDF review with all handoffs."""
    row = accessible(db, actor, identifier, lock=True)
    term = (row.academic_year, row.semester)
    if actor.id != row.coordinator_id or term != get_current_academic_term(db) or not has_active_dean_designation(db, actor.id, *term):
        raise HTTPException(403, "Only the assigned coordinator can send this letter in the current term.")
    if row.data.get("voided_at") or flow.next_step(row):
        raise HTTPException(409, "Finish signing before sending the letter.")
    apps = linked_applications(db, row)
    if len(apps) != len(row.data["application_ids"]) or any(
        (app.placement_letter or {}).get("faculty_letter_id") != row.id for app in apps
    ):
        raise HTTPException(409, "The application group changed. Refresh this letter.")
    if reviewed_version is not None:
        require_pdf_version(row.data, reviewed_version)
    remaining = [app for app in apps if not app.placement_letter.get("sent_at")]
    if not remaining:
        return {"sent": 0}
    students = coordinator_student_ids(db, actor, *term)
    if any(app.status not in OPEN or app.student_id not in students for app in remaining):
        raise HTTPException(409, "Some applicants are no longer eligible to be forwarded.")
    scope = NotificationScope(db)
    if not scope.supervisors[remaining[0].company_id]:
        raise HTTPException(409, "Ask Career Center to link an active company supervisor before sending this letter.")
    try:
        if reviewed_version is not None:
            review = confirm_signed_pdf(row.data, reviewed_version, actor)
            row.data = {**row.data, "signed_pdf_review": review}
            for app in remaining:
                if app.placement_letter.get("signed_file") != row.data["signed_file"]:
                    raise HTTPException(409, "The signed copy for an application changed. Refresh this letter.")
                app.placement_letter = {**app.placement_letter, "signed_pdf_review": review}
        for app in remaining:
            prepare_coordinator_forwarding(db, app, actor)
            app.status = ApplicationStatus.ENDORSED
            app.updated_date = app.endorsed_at
            direct_placement_service.application_changed(db, app, actor.id)
        notify_company_letter(db, remaining[0], scope=scope)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {"sent": len(remaining)}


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
