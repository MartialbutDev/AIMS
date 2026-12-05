"""Current-term coordinator roster preview and atomic account creation."""
import csv
import io
import re
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from pydantic import BaseModel, EmailStr, Field, field_validator
from sqlalchemy import func, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.assignment_access import COORDINATOR_PROGRAMS, get_current_academic_term, has_active_dean_designation
from app.core.database import get_db
from app.core.document_upload_limits import MAX_UPLOAD_BYTES, UPLOAD_SIZE_MESSAGE
from app.core.security import get_password_hash, require_role
from app.models.coordinator_assignment import CoordinatorStudentAssignment
from app.models.user import User, UserRole
from app.schemas.user import StudentGender
from app.services.ocr_service import OCRService
from app.services.official_student_roster import TITLE, read_official_roster
from app.services.academic_requirements import PROGRAM_CATALOG, student_programs

router = APIRouter()
COLUMNS = ("student_id", "full_name", "program", "semester", "email")
HEADERS = {"studentid": "student_id", "studentidno": "student_id", "studentnumber": "student_id",
           "fullname": "full_name", "program": "program", "semester": "semester", "email": "email",
           "gender": "gender", "contactnumber": "phone", "contactno": "phone",
           "phone": "phone", "phonenumber": "phone", "mobile": "phone", "mobilenumber": "phone"}
PROFILE_COLUMNS = ("gender", "phone")
MAX_ROWS = 100


class StudentRow(BaseModel):
    student_id: str = Field(pattern=r"^[0-9]{8,50}$")
    full_name: str = Field(min_length=3, max_length=200)
    program: str = Field(min_length=1, max_length=100)
    semester: str = Field(pattern=r"^[12]$")
    email: EmailStr
    gender: StudentGender | None = None
    phone: str | None = Field(default=None, max_length=20)

    @field_validator("gender", "phone", mode="before")
    @classmethod
    def normalize_profile_field(cls, value):
        return (value.strip() or None) if isinstance(value, str) else value

    @field_validator("gender", mode="before")
    @classmethod
    def normalize_gender(cls, value):
        return value.lower() if isinstance(value, str) else value


class ImportRequest(BaseModel):
    academic_year: str
    semester: str
    rows: list[StudentRow] = Field(min_length=1, max_length=MAX_ROWS)


def roster_term(db=Depends(get_db), actor=Depends(require_role("coordinator"))):
    year, semester = get_current_academic_term(db)
    if actor.role != UserRole.COORDINATOR or not has_active_dean_designation(db, actor.id, year, semester):
        raise HTTPException(403, "An active coordinator designation is required for this term.")
    if actor.department_program not in COORDINATOR_PROGRAMS:
        raise HTTPException(403, "Ask Admin to assign your academic program before importing students.")
    return year, semester, actor.id, actor.department_program


def validate_program(value, expected, number):
    entry = next(program for program in PROGRAM_CATALOG if program["code"] == expected)
    allowed = {roster_key(label) for label in (entry["code"], entry["name"], *entry["aliases"])}
    if roster_key(value or "") not in allowed:
        raise HTTPException(422, f"Row {number}: enter a valid {expected} program. Your roster must contain only {expected} students.")


def roster_key(value):
    return re.sub(r"[^a-z0-9]", "", value.lower())


def header_key(value):
    return HEADERS.get(roster_key(value))


def normalize_semester(value):
    match = re.fullmatch(r"(?:semester\s*)?(1(?:st)?|first|2(?:nd)?|second)(?:\s*sem(?:ester)?)?", value, re.I)
    if match:
        return "1" if match[1].lower() in {"1", "1st", "first"} else "2"
    return value


def parse_csv(text):
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    keys = [header_key(cell) for cell in next(reader, [])]
    if len(keys) != len(set(keys)) or not set(COLUMNS) <= set(keys) <= set(COLUMNS + PROFILE_COLUMNS):
        raise HTTPException(422, "Use the required roster headings shown on the import form. Gender and Contact Number may also be included.")
    for cells in reader:
        if not any(cell.strip() for cell in cells):
            continue
        if len(cells) != len(keys):
            raise HTTPException(422, f"Check the columns on CSV line {reader.line_num}.")
        yield dict(zip(keys, (cell.strip() for cell in cells)))


def parse_pdf(text):
    # Fixed column order. Never silently omit ambiguous or unrecognized data lines.
    lines = [s.strip() for s in text.splitlines() if s.strip()]
    for index, line in enumerate(lines, 1):
        normalized = re.sub(r"[^a-z]", "", line.lower())
        if re.fullmatch(r"student(?:id(?:no)?|number)fullnameprogramsemesteremail(?:gender(?:contact(?:number|no)|phone(?:number)?|mobile(?:number)?))?", normalized):
            continue
        cells = [v.strip() for v in re.split(r"\s*\|\s*|\s{2,}", line)]
        if len(cells) not in (5, 7):
            # Scans with single spaces can still be separated using the program code and email.
            match = re.fullmatch(
                r"(\d+)\s+(.+?)\s+([A-Za-z]{2,12})\s+((?:Semester\s+)?[12](?:st|nd)?(?:\s+Semester)?)\s+(\S+@\S+)"
                r"(?:\s+(male|female)\s+([+\d(][\d().\s-]*))?", line, re.I,
            )
            if not match:
                raise HTTPException(422, f"Could not separate PDF line {index}. Use a clearer table or upload CSV.")
            cells = match.groups()[:5] if match.group(6) is None else match.groups()
        yield dict(zip(COLUMNS + PROFILE_COLUMNS, cells))


@router.post("/preview")
def preview(file: UploadFile, term=Depends(roster_term)):
    content = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, UPLOAD_SIZE_MESSAGE)
    extension = Path(file.filename or "").suffix.lower()
    try:
        if extension == ".csv":
            parsed = parse_csv(content.decode("utf-8-sig"))
        elif extension == ".pdf" and content.startswith(b"%PDF-"):
            with TemporaryDirectory() as folder:
                path = Path(folder) / "roster.pdf"
                path.write_bytes(content)
                parsed = read_official_roster(path, term[0], term[1])
                if parsed is None:
                    extracted = OCRService.extract_text_from_pdf(str(path))
                    if TITLE in " ".join(extracted.lower().split()):
                        raise HTTPException(422, "Upload the original official class-list PDF with selectable text, or use CSV.")
                    parsed = parse_pdf(extracted)
        else:
            raise HTTPException(422, "Choose a UTF-8 CSV or readable PDF roster.")
        rows = []
        for row in parsed:
            if len(rows) >= MAX_ROWS:
                raise HTTPException(422, "Import up to 100 students at a time.")
            row["semester"] = normalize_semester(row["semester"])
            row["gender"] = row.get("gender", "").lower()
            row["phone"] = row.get("phone", "")
            validate_program(row["program"], term[3], len(rows) + 1)
            rows.append(row)
    except (UnicodeError, csv.Error) as exc:
        raise HTTPException(422, "Check the CSV formatting and save it as UTF-8.") from exc
    if not rows:
        raise HTTPException(422, "No student rows found.")
    return {"academic_year": term[0], "semester": term[1], "rows": rows}


def split_name(full_name):
    name = " ".join(full_name.split())
    if "," in name:
        last, first = (part.strip() for part in name.split(",", 1))
    else:
        first, _, last = name.rpartition(" ")
    if not first or not last or max(len(first), len(last)) > 100:
        raise ValueError
    return first, last


@router.post("/confirm")
def confirm(payload: ImportRequest, term=Depends(roster_term), db: Session = Depends(get_db)):
    year, semester, coordinator_id, program = term
    coordinator = db.query(User).filter_by(id=coordinator_id, role=UserRole.COORDINATOR, is_active=True).populate_existing().with_for_update().first()
    if not coordinator or coordinator.department_program != program:
        raise HTTPException(409, "Your coordinator program changed. Preview the roster again.")
    if (payload.academic_year, payload.semester) != (year, semester):
        raise HTTPException(409, "The active term changed. Preview the roster again.")
    seen_ids, seen_emails = set(), set()
    created = skipped = 0
    try:
        for number, row in enumerate(payload.rows, 1):
            email = str(row.email).lower()
            validate_program(row.program, program, number)
            if row.semester != semester:
                raise HTTPException(422, f"Row {number}: check the active semester.")
            if row.student_id in seen_ids or email in seen_emails:
                raise HTTPException(422, f"Row {number}: duplicate student ID or email in roster.")
            seen_ids.add(row.student_id)
            seen_emails.add(email)
            try:
                first, last = split_name(row.full_name)
            except ValueError:
                raise HTTPException(422, f"Row {number}: enter the student's given name and surname.")
            matches = db.query(User).filter(or_(User.student_id == row.student_id, func.lower(User.email) == email)).all()
            if matches:
                assignment = db.query(CoordinatorStudentAssignment).filter_by(student_id=matches[0].id,
                    coordinator_id=coordinator_id, academic_year=year, semester=semester).first()
                if (len(matches) == 1 and matches[0].role == UserRole.STUDENT and matches[0].student_id == row.student_id
                        and matches[0].email.lower() == email and assignment):
                    known = student_programs(db, (year, semester), [assignment], student_ids=[matches[0].id])
                    if known.get(matches[0].id) != program:
                        raise HTTPException(409, f"Row {number}: the existing assignment needs program review by Admin.")
                    skipped += 1
                    continue
                raise HTTPException(409, f"Row {number}: existing account or assignment. Ask an administrator to review it.")
            user = User(email=email, student_id=row.student_id, first_name=first, last_name=last,
                        hashed_password=get_password_hash(row.student_id), role=UserRole.STUDENT,
                        is_active=True, is_verified=False, gender=row.gender, phone=row.phone)
            db.add(user)
            db.flush()
            db.add(CoordinatorStudentAssignment(student_id=user.id, coordinator_id=coordinator_id,
                academic_year=year, semester=semester, roster_program=program))
            created += 1
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Account or assignment changed. Review the roster again.") from exc
    except HTTPException:
        db.rollback()
        raise
    return {"created": created, "skipped": skipped}
