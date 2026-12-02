"""Company directory and applicant workbench for internship coordinators."""
from collections import defaultdict
import re
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import Session

from app.api.v1.endpoints.applications import _get_application
from app.api.v1.endpoints.placement_letters import render_word_template, word_download
from app.core.assignment_access import coordinator_student_ids, get_current_academic_term, has_active_dean_designation
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.application import Application, ApplicationStatus as Status
from app.models.company import Company
from app.models.direct_placement import DirectPlacement
from app.models.faculty_signing import FacultyLetter
from app.models.coordinator_assignment import CoordinatorStudentAssignment as Assignment
from app.models.internship_deployment import DeploymentStatus, InternshipDeployment as Deployment
from app.models.user import User, UserRole
from app.services import academic_requirements as academics, direct_placement_service, faculty_signing
from app.services.notification_scope import NotificationScope
from app.services.partnership_service import moa_state
from app.services.placement_letter import letter_state
from app.services.workflow_notifications import enqueue

router = APIRouter(prefix="/coordinator/companies", tags=["Coordinator companies"])
REVIEW = (Status.PENDING, Status.REVIEWING)
FORWARDED = (Status.ENDORSED, Status.INTERVIEW)
REMOVABLE = REVIEW + FORWARDED + (Status.ACCEPTED,)


def coordinator(actor: User = Depends(get_current_user)):
    if actor.role != UserRole.COORDINATOR:
        raise HTTPException(403, "Coordinator access required.")
    return actor


def catalog_programs(company):
    coverage = company.ustp_coverage or ""
    return [program["code"] for program in academics.PROGRAM_CATALOG
            if academics.program_matches(coverage, [
                program["code"], program["name"], program["name"].removeprefix("Bachelor of Science in "),
                *program["aliases"],
            ])]


def eligible_partner(company):
    coverage = company.ustp_coverage or ""
    citc = re.search(r"\b(?:CITC|College of Information Technology (?:and|&) Computing)\b", coverage, re.I)
    return company.is_active and moa_state(company)["ready"] and bool(citc or catalog_programs(company))


def company_card(company):
    return {"id": company.id, "name": company.name, "programs": catalog_programs(company)}


def company_profile(company):
    agreement = moa_state(company)
    status = "inactive" if not company.is_active else "active" if agreement["ready"] else (
        "expired" if agreement["expired"] else "pending"
    )
    fields = ("industry", "description", "address", "ustp_coverage", "nature_of_partnership",
              "contact_person", "contact_email", "contact_phone", "website",
              "moa_reference", "moa_effective_at", "moa_expires_at")
    return {**{field: getattr(company, field) for field in fields}, "moa_status": status}


def scoped(db, actor, term):
    year, semester = term
    return db.query(Application).filter(
        Application.academic_year == year, Application.semester == semester,
        Application.student_id.in_(coordinator_student_ids(db, actor, year, semester)),
    )


def letter_applications(db, actor, term, company_id):
    return scoped(db, actor, term).filter(
        Application.company_id == company_id, Application.status.in_(REVIEW), Application.placement_letter.is_not(None),
    ).join(User, User.id == Application.student_id).filter(
        User.student_id.is_not(None), func.trim(User.student_id) != "",
    ).order_by(User.last_name, User.first_name, User.student_id, Application.id)


def stats(counts):
    return {
        "total": sum(counts.values()),
        "awaiting_review": sum(counts.get(status, 0) for status in REVIEW),
        "with_company": sum(counts.get(status, 0) for status in FORWARDED),
        "accepted": counts.get(Status.ACCEPTED, 0),
        "declined": counts.get(Status.REJECTED, 0),
    }


def company_groups(db, actor, term):
    grouped = defaultdict(dict)
    rows = scoped(db, actor, term).filter(Application.status != Status.WITHDRAWN).with_entities(
        Application.company_id, Application.status, func.count(),
    ).group_by(Application.company_id, Application.status)
    for company_id, status, count in rows:
        grouped[company_id][status] = count
    return grouped


@router.get("")
def chosen_companies(db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    grouped = company_groups(db, actor, term)
    companies = db.query(Company).filter(Company.id.in_(grouped)).order_by(Company.name).all() if grouped else []
    return {"academic_year": term[0], "semester": term[1], "items": [
        {**company_card(company), **stats(grouped[company.id])} for company in companies
    ]}


@router.get("/directory")
def directory(q: str = Query("", max_length=100), offset: int = Query(0, ge=0),
              limit: int = Query(24, ge=1, le=60), db: Session = Depends(get_db),
              actor: User = Depends(coordinator)):
    companies = db.query(Company).filter(Company.is_active.is_(True)).order_by(Company.name, Company.id)
    if q.strip():
        companies = companies.filter(func.lower(Company.name).contains(q.strip().lower(), autoescape=True))
    partners = [company_card(company) for company in companies if eligible_partner(company)]
    return {"total": len(partners), "items": partners[offset:offset + limit]}


@router.get("/{company_id}/profile")
def partner_profile(company_id: str, db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    company = db.get(Company, company_id)
    if not company or not eligible_partner(company):
        raise HTTPException(404, "Active CITC partner not found.")
    return {**company_card(company), "profile": company_profile(company)}


@router.get("/{company_id}")
def detail(company_id: str, offset: int = Query(0, ge=0), limit: int = Query(30, ge=1, le=60),
           focus_application: str | None = Query(None, max_length=36),
           db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    company = db.get(Company, company_id)
    query = scoped(db, actor, term).filter(Application.company_id == company_id, Application.status != Status.WITHDRAWN)
    counts = dict(query.with_entities(Application.status, func.count()).group_by(Application.status).all())
    if not company or not (counts or eligible_partner(company)):
        raise HTTPException(404, "Company not found in your workspace.")
    designation = has_active_dean_designation(db, actor.id, *term)
    if focus_application:
        query = query.order_by(case((Application.id == focus_application, 0), else_=1))
    page = query.order_by(Application.applied_date.desc(), Application.id).offset(offset).limit(limit).all()
    ids = [row.id for row in page]
    deployments = dict(db.query(Deployment.application_id, Deployment.status).filter(
        Deployment.application_id.in_(ids),
    )) if ids else {}
    proposals = {
        proposal.application_id: proposal
        for proposal in db.query(DirectPlacement).filter(DirectPlacement.application_id.in_(ids))
    } if ids and direct_placement_service.available(db) else {}
    student_ids = {row.student_id for row in page}
    assignments = db.query(Assignment).filter_by(coordinator_id=actor.id, academic_year=term[0], semester=term[1]).filter(
        Assignment.student_id.in_(student_ids),
    ).all() if page else []
    programs = {row.student_id: row.roster_program for row in assignments}
    codes = academics.student_programs(db, term, assignments, student_ids=student_ids) if page else {}
    students = {user.id: user for user in db.query(User).filter(User.id.in_([row.student_id for row in page]))} if page else {}
    return {**company_card(company), **stats(counts), "profile": company_profile(company),
            "coordinator_program": actor.department_program,
            "items": [{
                "id": row.id, "name": " ".join(filter(None, (students[row.student_id].first_name,
                    students[row.student_id].middle_name, students[row.student_id].last_name))),
                "student_number": students[row.student_id].student_id, "program": programs.get(row.student_id),
                "position": row.position, "status": row.status.value, "program_code": codes.get(row.student_id),
                "can_remove": designation and row.status in REMOVABLE
                    and (row.id not in proposals or direct_placement_service.is_proposal_creator(proposals[row.id], actor))
                    and deployments.get(row.id) not in
                    (DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED),
                "letter": letter_state(db, row) if row.placement_letter is not None else None,
                "letter_read_only": not designation or row.status not in REVIEW,
                "can_select_for_letter": designation and row.status in REVIEW and row.placement_letter is not None
                    and not any((row.placement_letter or {}).get(key) for key in ("faculty_letter_id", "signed_file", "signatures"))
                    and bool(codes.get(row.student_id)) and bool((students[row.student_id].student_id or "").strip()),
            } for row in page]}


class Removal(BaseModel):
    reason: str = Field(default="", max_length=500)


def require_designation(db, actor, term):
    if not has_active_dean_designation(db, actor.id, *term):
        raise HTTPException(403, "An active coordinator designation is required.")


@router.post("/{company_id}/applications/{application_id}/remove")
def remove(company_id: str, application_id: str, payload: Removal,
           db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    allowed = scoped(db, actor, term).filter_by(id=application_id, company_id=company_id)
    if not allowed.with_entities(Application.id).first():
        raise HTTPException(404, "Application not found in your workspace.")
    require_designation(db, actor, term)
    row = _get_application(db, application_id, lock=True)
    # Check the assignment again after taking the shared application/student locks.
    if not allowed.with_entities(Application.id).first():
        raise HTTPException(404, "Application not found in your workspace.")
    if row.status == Status.WITHDRAWN:
        return {"message": "Application already removed."}
    if direct_placement_service.available(db):
        proposal = db.query(DirectPlacement).filter_by(application_id=row.id).first()
        if proposal and not direct_placement_service.is_proposal_creator(proposal, actor):
            raise HTTPException(403, "Only the person who created this direct placement can cancel it.")
    deployment = db.query(Deployment).filter_by(application_id=row.id).with_for_update().first()
    if row.status not in REMOVABLE or (deployment and deployment.status in (DeploymentStatus.DEPLOYED, DeploymentStatus.COMPLETED)):
        raise HTTPException(409, "Only open applications and placements awaiting deployment can be removed.")
    shared = row.status in FORWARDED + (Status.ACCEPTED,)
    if deployment and deployment.status == DeploymentStatus.PRE_DEPLOYMENT:
        deployment._coordinator_company_removal = True
        deployment.status = DeploymentStatus.CANCELLED
    row._coordinator_company_removal = True
    row.status = Status.WITHDRAWN
    row.updated_date = func.now()
    row.feedback = payload.reason.strip() or "Your coordinator removed this application."
    direct_placement_service.application_changed(db, row, actor.id)
    scope = NotificationScope(db)
    event = {"source": "application", "action": "coordinator_removed", "application_id": row.id}
    enqueue(db, {row.student_id}, "application", "Internship application removed",
            f"Your coordinator removed your application for {row.company.name}. Open Applications for details.",
            event, scope=scope)
    if shared:
        enqueue(db, scope.supervisors[company_id], "application", "Internship application removed",
                f"The coordinator removed an application for {row.company.name}.", event, scope=scope)
    db.commit()
    return {"message": "Application removed and student notified."}


class LetterSelection(BaseModel):
    application_ids: list[str] = Field(min_length=1)


@router.get("/{company_id}/letters/tracking")
def company_letters(company_id: str, response: Response, db: Session = Depends(get_db),
                    actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    response.headers["Cache-Control"] = "private, no-store"
    if not faculty_signing.available(db):
        return []
    active = scoped(db, actor, term).filter(Application.company_id == company_id,
                                            Application.status != Status.WITHDRAWN)
    linked = active.with_entities(Application.placement_letter["faculty_letter_id"].as_string()).statement
    created_at = FacultyLetter.data["created_at"].as_string()
    rows = db.query(FacultyLetter).filter(
        FacultyLetter.id.in_(linked), FacultyLetter.coordinator_id == actor.id,
        FacultyLetter.academic_year == term[0], FacultyLetter.semester == term[1],
    ).order_by(created_at.desc(), FacultyLetter.id).all()
    return [{"id": row.id, "created_at": row.data["created_at"],
             "student_count": len(row.data["roster"])} for row in rows]


@router.get("/{company_id}/letters/eligible")
def eligible_letter_students(company_id: str, response: Response, program: str | None = None,
                             unassigned_only: bool = False,
                             db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    require_designation(db, actor, term)
    response.headers["Cache-Control"] = "private, no-store"
    roster = {}
    query = letter_applications(db, actor, term, company_id)
    if unassigned_only:
        query = query.filter(
            Application.placement_letter["faculty_letter_id"].as_string().is_(None),
            Application.placement_letter["signed_file"].as_string().is_(None),
            func.coalesce(Application.placement_letter["signatures"].as_string(), "{}") == "{}",
        )
    applicants = query.with_entities(
        Application.id, User.id, User.student_id, User.first_name, User.middle_name, User.last_name,
    ).all()
    student_ids = {row[1] for row in applicants}
    assignments = db.query(Assignment).filter_by(coordinator_id=actor.id, academic_year=term[0], semester=term[1]).filter(
        Assignment.student_id.in_(student_ids),
    ).all()
    codes = academics.student_programs(db, term, assignments, student_ids=student_ids)
    for app_id, user_id, number, first, middle, last in applicants:
        code = codes.get(user_id)
        if code and (program is None or program == code):
            roster.setdefault(user_id, {"id": app_id, "student_number": number, "program_code": code,
                                        "name": " ".join(filter(None, (first, middle, last)))})
    if program is None and len({row["program_code"] for row in roster.values()}) > 1:
        raise HTTPException(409, "Choose a program to select all eligible students for one letter.")
    return list(roster.values())


@router.post("/{company_id}/letters")
def generate_letters(company_id: str, payload: LetterSelection,
                     db: Session = Depends(get_db), actor: User = Depends(coordinator)):
    term = get_current_academic_term(db)
    require_designation(db, actor, term)
    ids = set(payload.application_ids)
    if len(ids) != len(payload.application_ids):
        raise HTTPException(422, "Select each student only once.")
    applications = letter_applications(db, actor, term, company_id).filter(Application.id.in_(ids)).order_by(None).order_by(
        Application.id,
    ).populate_existing().with_for_update(of=Application).all()
    applications.sort(key=lambda row: (row.student.last_name, row.student.first_name, row.student.student_id))
    if len(applications) != len(ids) or len({row.student_id for row in applications}) != len(ids):
        raise HTTPException(409, "Some selected students are no longer eligible. Refresh the list and try again.")

    company = applications[0].company
    issued_at = datetime.now(timezone(timedelta(hours=8)))
    positions = {row.position.strip() for row in applications}
    position = applications[0].position if len(positions) == 1 else "internship placements appropriate to their programs"
    if len(applications) > 1 and len(positions) == 1:
        position = "the position of " + position
    students = [(student.student_id, full_name(student),
                 (student.gender or "").replace("_", " ").strip().capitalize() or "Not provided",
                 student.email or "Not provided", student.phone or "Not provided")
                for student in (row.student for row in applications)]
    values = {
        "letter_date": f"{issued_at:%B} {issued_at.day}, {issued_at.year}",
        "company_contact": company.contact_person or "Internship Representative",
        "company_name": company.name,
        "company_address": " ".join((company.address or "[Company address]").split()),
        "position": position,
        "academic_year": term[0],
        "semester": f"Semester {term[1]}",
        "coordinator_name": full_name(actor),
        "coordinator_email": actor.email,
    }
    if not faculty_signing.available(db):
        raise HTTPException(503, "Apply the academic signing database update first.")
    linked = {(row.placement_letter or {}).get("faculty_letter_id") for row in applications}
    if linked != {None}:
        existing = db.get(FacultyLetter, next(iter(linked))) if len(linked) == 1 else None
        if not existing or existing.coordinator_id != actor.id or set(existing.data["application_ids"]) != ids:
            raise HTTPException(409, "Some students are on another letter. Open Documents to Sign to review it.")
        letter = existing
    else:
        if any(row.placement_letter.get("signatures") or row.placement_letter.get("signed_file") for row in applications):
            raise HTTPException(409, "Some students already have a signed or partially signed individual letter.")
        letter = faculty_signing.create_letter(db, actor, term, applications, values, students)
    content = render_word_template(letter.data["values"], letter.data["roster"], dual=letter.data["dual"])
    db.commit()
    response = word_download(content, "group-letter-of-intent-and-endorsement.docx")
    response.headers["X-AIMS-Letter-Id"] = letter.id
    return response


def full_name(user):
    return " ".join(filter(None, (user.first_name, user.middle_name, user.last_name)))
