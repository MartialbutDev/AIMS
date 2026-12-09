"""Generate, record and download paper placement letters."""
from datetime import datetime, timedelta, timezone
from html import escape
from io import BytesIO
from pathlib import Path
from uuid import uuid4
from xml.dom.minidom import parseString
from zipfile import ZIP_DEFLATED, ZipFile

import pymupdf
from fastapi import APIRouter, Depends, HTTPException, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.api.v1.endpoints.applications import _get_application, _require_current_application
from app.core.assignment_access import ensure_coordinator_student_access
from app.core.database import get_db
from app.core.document_upload_limits import MAX_UPLOAD_BYTES, UPLOAD_SIZE_MESSAGE
from app.core.file_storage import staged_file, storage_root, stored_file
from app.core.scanned_documents import PHOTO_ERRORS, photo_to_pdf
from app.core.security import get_current_user
from app.models.application import ApplicationStatus
from app.models.user import User, UserRole
from app.services.placement_ocr import check_signed_pdf
from app.services.placement_letter import (
    notify_student_letter,
    SIGNERS, SignedPdfConfirmation, confirm_signed_pdf, letter_state, now, replace_signed_pdf, require_pdf_version,
)

router = APIRouter()
LETTERHEAD = Path(__file__).resolve().parents[3] / "resources" / "placement_letters" / "letterhead.pdf"
WORD_TEMPLATE = LETTERHEAD.with_name("letter-template.docx")
WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


class Signature(BaseModel):
    signer: str


def coordinator_application(application_id, db, actor, *, write=False):
    if actor.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    application = _get_application(db, application_id, lock=write)
    ensure_coordinator_student_access(db, actor, application.student_id, academic_year=application.academic_year,
                                      semester=application.semester, mode="write" if write else "read")
    if application.placement_letter is None:
        raise HTTPException(404, "This placement uses the earlier endorsement process.")
    if application.placement_letter.get("faculty_letter_id"):
        raise HTTPException(409, "Manage this letter in Documents to Sign.")
    if write:
        _require_current_application(application)
        if (application.status not in (ApplicationStatus.PENDING, ApplicationStatus.REVIEWING)
                or application.placement_letter.get("sent_at")):
            raise HTTPException(409, "This letter is read-only after forwarding or closure.")
    return application


def prepare_letter(app, actor):
    letter = app.placement_letter
    if not letter.get("generated_at"):
        student = app.student
        app.placement_letter = {
            "generated_at": now(), "generated_by": actor.id, "signatures": {},
            "student_name": " ".join(filter(None, (student.first_name, student.middle_name, student.last_name))),
            "company_name": app.company.name, "position": app.position,
            "format_version": 3,
            "student_number": student.student_id,
            "company_contact": app.company.contact_person,
            "company_address": app.company.address,
            "coordinator_name": " ".join(filter(None, (actor.first_name, getattr(actor, "middle_name", None), actor.last_name))),
            "coordinator_email": actor.email,
        }
        return True
    return False


@router.post("/{application_id}/placement-letter/generate")
def generate(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor, write=True)
    if prepare_letter(app, actor):
        db.commit()
    return letter_state(db, app)


def letter_layout(letter, academic_year, semester):
    if letter.get("format_version") in (2, 3):
        return campus_letter_layout(letter, academic_year, semester)
    company, student, position = (escape(letter[key]) for key in ("company_name", "student_name", "position"))
    year, semester = escape(academic_year), escape(semester)
    html = f"""<p>Date: {escape(letter['generated_at'][:10])}</p>
    <p>To the Internship Representative<br><b>{company}</b></p>
    <p>Dear Internship Representative,</p>
    <p>We request an internship placement with your organization and formally endorse <b>{student}</b>
    for the placement as <b>{position}</b> in academic year {year}, semester {semester}.</p>
    <p>Please let the department know whether you can accept this student for internship training.</p>
    <p>Respectfully,</p>
    <p style="margin-top:32px">________________________________<br>Internship Coordinator</p>
    <p style="margin-top:32px">________________________________<br>Department Head</p>
    <p style="margin-top:32px">________________________________<br>Dean</p>"""
    return html, "body { font-family: sans-serif; font-size: 11pt; }"


def campus_letter_layout(letter, academic_year, semester):
    company, student, position = (escape(letter[key]) for key in ("company_name", "student_name", "position"))
    contact = escape(letter.get("company_contact") or "Internship Representative")
    address = escape(letter.get("company_address") or "").replace("\n", "<br>")
    address_line = "<br>" + address if address else ""
    student_number = escape(letter.get("student_number") or "Unavailable")
    coordinator = escape(letter["coordinator_name"])
    email = escape(letter["coordinator_email"])
    issued_at = datetime.fromisoformat(letter["generated_at"]).astimezone(timezone(timedelta(hours=8)))
    date_label = f"{issued_at:%B} {issued_at.day}, {issued_at.year}"
    year, semester = escape(academic_year), escape(semester)
    header = """
    <div class="letterhead">
      <div class="university">University of Science and Technology of Southern Philippines</div>
      <div>Cagayan de Oro Campus</div>
      <div class="college">College of Information Technology and Computing</div>
    </div>
    """ if letter.get("format_version") == 2 else ""
    html = f"""
    {header}
    <p>{date_label}</p>
    <p><b>{contact}</b><br>{company}{address_line}</p>
    <p>Dear {contact},</p>
    <p>On behalf of the College of Information Technology and Computing, we would like to
    request an internship placement with your organization and formally endorse the student
    below for the position of <b>{position}</b> in Academic Year {year}, Semester {semester}.</p>
    <table>
      <tr><th>Student ID No.</th><th>Student name</th></tr>
      <tr><td>{student_number}</td><td>{student}</td></tr>
    </table>
    <p>We would appreciate your assistance in assigning work relevant to the student's program
    and providing guidance during the internship. If you accept the student, please issue a
    company Acceptance Letter confirming the placement. You may contact the internship
    coordinator at {email} for questions or to discuss the placement.</p>
    <p>Thank you for considering this request and supporting our students' practical training.</p>
    <p class="closing">Respectfully,</p>
    <div class="signature"><b>{coordinator}</b><br>Internship Coordinator</div>
    <div class="signature">Department Head</div>
    <p class="noted">Noted by</p>
    <div class="signature">Dean, College of Information Technology and Computing</div>
    """
    css = """
    body { font-family: serif; font-size: 11pt; color: #171717; line-height: 1.25; }
    p { margin: 0 0 11pt; }
    .letterhead { text-align: center; border-bottom: 1pt solid #222; padding-bottom: 9pt; margin-bottom: 18pt; }
    .university { font-weight: bold; font-size: 12pt; }
    .college { font-weight: bold; margin-top: 2pt; }
    table { width: 100%; margin: 0 0 12pt; border-collapse: collapse; }
    th, td { border: 1px solid #333; padding: 5pt 8pt; text-align: left; }
    th { background-color: #eeeeee; }
    .closing { margin-bottom: 26pt; }
    .signature { border-top: 1px solid #333; width: 265pt; padding-top: 3pt; margin-bottom: 27pt; }
    .noted { margin: 0 0 24pt; }
    """
    return html, css


def render_letter(letter, academic_year, semester):
    html, css = letter_layout(letter, academic_year, semester)
    version = letter.get("format_version")
    if version == 3:
        pdf = pymupdf.open(LETTERHEAD)
        content_box = pymupdf.Rect(53, 179, 543, 801)
    else:
        pdf = pymupdf.open()
        pdf.new_page(width=595, height=842)
        content_box = pymupdf.Rect(51, 42, 544, 800) if version == 2 else pymupdf.Rect(50, 48, 545, 794)
    with pdf:
        spare, _ = pdf[0].insert_htmlbox(content_box, html, css=css, scale_low=0.85)
        if spare < 0:
            raise HTTPException(422, "The letter details are too long for the letterhead. Review the company and student details.")
        return pdf.tobytes(garbage=4, deflate=True)


@router.get("/{application_id}/placement-letter/draft")
def draft(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor)
    letter = app.placement_letter
    if not letter.get("generated_at"):
        raise HTTPException(404, "Generate the letter first.")
    return Response(render_letter(letter, app.academic_year, app.semester), media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="letter-of-intent-and-endorsement.pdf"',
                             "Cache-Control": "private, no-store"})


def render_word_template(values, students=(), *, dual=False):
    """Populate the Word controls while keeping them editable."""
    output = BytesIO()
    with ZipFile(WORD_TEMPLATE) as template, ZipFile(output, "w", ZIP_DEFLATED) as result:
        for member in template.infolist():
            content = template.read(member)
            if member.filename == "word/document.xml":
                document = parseString(content)
                for control in document.getElementsByTagNameNS(WORD_NS, "sdt"):
                    tag = control.getElementsByTagNameNS(WORD_NS, "tag")[0].getAttributeNS(WORD_NS, "val")
                    if dual and tag == "department_head":
                        paragraph = control.parentNode
                        paragraph.parentNode.removeChild(paragraph)
                        continue
                    if tag in values:
                        target = control.getElementsByTagNameNS(WORD_NS, "t")[0]
                        target.replaceChild(document.createTextNode(values[tag]), target.firstChild)
                    if dual and tag == "coordinator_name":
                        label = control.parentNode.getElementsByTagNameNS(WORD_NS, "t")[-1]
                        label.firstChild.data = "Department Head / Coordinator"
                if students:
                    populate_student_rows(document, students)
                content = document.toxml(encoding="UTF-8")
            result.writestr(member, content)
    return output.getvalue()


def populate_student_rows(document, students):
    rows = document.getElementsByTagNameNS(WORD_NS, "tr")
    header, template_row = rows[0], rows[1]
    table = template_row.parentNode
    headings = ("Student ID No.", "Student name", "Gender", "Email", "Phone number")
    widths = (1450, 2350, 1050, 3200, 1670)
    grid = table.getElementsByTagNameNS(WORD_NS, "tblGrid")[0]
    for column in list(grid.getElementsByTagNameNS(WORD_NS, "gridCol")):
        grid.removeChild(column)
    for width in widths:
        column = document.createElementNS(WORD_NS, "w:gridCol")
        column.setAttributeNS(WORD_NS, "w:w", str(width))
        grid.appendChild(column)
    write_roster_cells(header, headings, widths)
    header_properties = document.createElementNS(WORD_NS, "w:trPr")
    header_properties.appendChild(document.createElementNS(WORD_NS, "w:tblHeader"))
    header.insertBefore(header_properties, header.firstChild)
    for student in students:
        row = template_row.cloneNode(deep=True)
        write_roster_cells(row, student, widths)
        table.insertBefore(row, template_row)
    table.removeChild(template_row)
    if len(students) > 1:
        replacements = {
            "request an internship placement": "request internship placements",
            "endorse the student below for the position of": "endorse the students below for",
            "the student's program": "each student's program",
            "If you accept the student, please issue a Company Acceptance Letter confirming the placement.":
                "Please issue a Company Acceptance Letter for each student you accept.",
        }
        for node in document.getElementsByTagNameNS(WORD_NS, "t"):
            if node.firstChild:
                for original, revised in replacements.items():
                    node.firstChild.data = node.firstChild.data.replace(original, revised)


def write_roster_cells(row, values, widths):
    cells = list(row.getElementsByTagNameNS(WORD_NS, "tc"))
    template = cells[-1]
    for _ in range(len(widths) - len(cells)):
        cell = template.cloneNode(deep=True)
        row.appendChild(cell)
        cells.append(cell)
    for cell, value, width in zip(cells, values, widths, strict=True):
        cell.getElementsByTagNameNS(WORD_NS, "tcW")[0].setAttributeNS(WORD_NS, "w:w", str(width))
        for control in cell.getElementsByTagNameNS(WORD_NS, "sdt"):
            # Keep the roster as normal editable text across Word-compatible editors.
            run = control.getElementsByTagNameNS(WORD_NS, "r")[0].cloneNode(deep=True)
            control.parentNode.replaceChild(run, control)
        run = cell.getElementsByTagNameNS(WORD_NS, "r")[0]
        text = run.getElementsByTagNameNS(WORD_NS, "t")[0]
        text.firstChild.data = value
        properties = run.getElementsByTagNameNS(WORD_NS, "rPr")
        if properties:
            formatting = properties[0]
        else:
            formatting = row.ownerDocument.createElementNS(WORD_NS, "w:rPr")
            run.insertBefore(formatting, run.firstChild)
        size = row.ownerDocument.createElementNS(WORD_NS, "w:sz")
        size.setAttributeNS(WORD_NS, "w:val", "19")
        formatting.appendChild(size)


def word_download(content, filename="letter-of-intent-and-endorsement.docx"):
    return Response(content, media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": f'attachment; filename="{filename}"',
                             "Cache-Control": "private, no-store"})


@router.get("/{application_id}/placement-letter/word-template")
def word_template(application_id: str, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    application = coordinator_application(application_id, db, actor)
    letter = application.placement_letter
    if not letter.get("generated_at"):
        raise HTTPException(404, "Generate the letter first.")
    issued_at = datetime.fromisoformat(letter["generated_at"]).astimezone(timezone(timedelta(hours=8)))
    values = {
        "letter_date": f"{issued_at:%B} {issued_at.day}, {issued_at.year}",
        "company_contact": letter.get("company_contact") or application.company.contact_person or "Internship Representative",
        "company_name": letter["company_name"],
        "company_address": " ".join((letter.get("company_address") or application.company.address or "[Company address]").split()),
        "position": letter["position"],
        "academic_year": application.academic_year,
        "semester": f"Semester {application.semester}",
        "student_number": letter.get("student_number") or application.student.student_id or "[Student ID number]",
        "student_name": letter["student_name"],
        "coordinator_name": letter.get("coordinator_name") or "[Internship Coordinator name]",
        "coordinator_email": letter.get("coordinator_email") or "[Coordinator email]",
    }
    return word_download(render_word_template(values))


@router.post("/{application_id}/placement-letter/signatures")
def signature(application_id: str, payload: Signature, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor, write=True)
    letter = app.placement_letter
    signatures = letter.get("signatures", {})
    if payload.signer in signatures:
        return letter_state(db, app)
    if not letter.get("generated_at") or len(signatures) >= len(SIGNERS) or payload.signer != SIGNERS[len(signatures)]:
        raise HTTPException(409, "Generate the letter and record paper signatures in order.")
    app.placement_letter = {**letter, "signatures": {**signatures, payload.signer: {"at": now(), "recorded_by": actor.id}}}
    if payload.signer == SIGNERS[-1]:
        notify_student_letter(db, app)
    db.commit()
    return letter_state(db, app)


@router.post("/{application_id}/placement-letter/signed")
def upload_signed(application_id: str, file: UploadFile, db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor, write=True)
    letter = app.placement_letter
    if not all(signer in letter.get("signatures", {}) for signer in SIGNERS):
        raise HTTPException(409, "Record all three paper signatures before uploading.")
    relative, path = write_signed_pdf(read_signed_pdf(file))
    try:
        app.placement_letter = replace_signed_pdf(letter, relative, actor)
        if not letter.get("signed_file"):
            notify_student_letter(db, app, uploaded=True)
        db.commit()
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return letter_state(db, app)


def read_signed_pdf(file, *, max_pages=6):
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, UPLOAD_SIZE_MESSAGE)
    try:
        if not content.startswith(b"%PDF-"):
            return photo_to_pdf(content)
        with pymupdf.open(stream=content, filetype="pdf") as pdf:
            if pdf.needs_pass or not 1 <= pdf.page_count <= max_pages:
                raise ValueError
    except PHOTO_ERRORS as exc:
        raise HTTPException(422, f"Upload a readable, unlocked PDF of up to {max_pages} pages, JPG or PNG.") from exc
    return content


def write_signed_pdf(content):
    relative = f"uploads/placement_letters/{uuid4().hex}.pdf"
    path = storage_root() / relative
    with staged_file(path) as output:
        output.write(content)
    return relative, path


@router.post("/{application_id}/placement-letter/signed/confirm")
def confirm_scan(application_id: str, body: SignedPdfConfirmation, db: Session = Depends(get_db),
                 actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor, write=True)
    letter = app.placement_letter
    if not all(signer in letter.get("signatures", {}) for signer in SIGNERS):
        raise HTTPException(409, "Record all three paper signatures before confirming the PDF.")
    app.placement_letter = {**letter, "signed_pdf_review": confirm_signed_pdf(letter, body.version, actor)}
    db.commit()
    return letter_state(db, app)


@router.get("/{application_id}/placement-letter/signed")
def signed(application_id: str, version: str | None = None, db: Session = Depends(get_db),
           actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor)
    return signed_pdf_response(app.placement_letter, version)


@router.get("/{application_id}/placement-letter/signed/ocr")
def check_individual_scan(application_id: str, version: str, response: Response, db: Session = Depends(get_db),
                          actor: User = Depends(get_current_user)):
    app = coordinator_application(application_id, db, actor)
    letter = app.placement_letter
    require_pdf_version(letter, version)
    company = letter.get("company_name") or app.company.name
    student_number = letter.get("student_number") or app.student.student_id
    relative = letter["signed_file"]
    db.rollback()
    response.headers["Cache-Control"] = "private, no-store"
    return check_signed_pdf(relative, company, (student_number,))


def signed_pdf_response(letter, version):
    require_pdf_version(letter, version)
    return FileResponse(stored_file(letter["signed_file"], "uploads/placement_letters"), media_type="application/pdf",
                        filename="signed-letter-of-intent-and-endorsement.pdf", headers={"Cache-Control": "private, no-store"})
