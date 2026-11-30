"""Track paper signatures and notify the assigned faculty at each handoff."""
from fastapi import HTTPException
from sqlalchemy import inspect, or_

from app.models.faculty_signing import FacultyLetter
from app.models.application import Application
from app.models.coordinator_assignment import CoordinatorStudentAssignment as Assignment
from app.models.user import User, UserRole
from app.services.academic_requirements import student_programs
from app.services.placement_letter import now, signed_pdf_fields
from app.services.workflow_notifications import enqueue

LABELS = {
    "coordinator": "Coordinator",
    "coordinator_department_head": "Department Head / Coordinator",
    "department_head": "Department Head",
    "dean": "Dean",
}


def available(db):
    return inspect(db.connection()).has_table("faculty_letters")


def signing_dean(db):
    deans = db.query(User).filter(User.role == UserRole.DEAN, User.is_active.is_(True)).order_by(
        User.is_signing_dean.desc(), User.id,
    ).limit(2).all()
    if deans and (len(deans) == 1 or deans[0].is_signing_dean):
        return deans[0]
    return None


def faculty_name(user):
    return " ".join(filter(None, (user.first_name, user.middle_name, user.last_name)))


def accessible_letters(db, actor):
    query = db.query(FacultyLetter)
    if actor.role == UserRole.DEPARTMENT_HEAD:
        return query.filter(FacultyLetter.data["department_head_id"].as_string() == actor.id,
                            FacultyLetter.data["program"].as_string() == actor.department_program)
    return query.filter(or_(
        FacultyLetter.coordinator_id == actor.id,
        FacultyLetter.data["department_head_id"].as_string() == actor.id,
        FacultyLetter.data["dean_id"].as_string() == actor.id,
    ))


def next_step(letter):
    if letter.data.get("voided_at"):
        return None
    return next((step for step in letter.data["steps"] if step["role"] not in letter.data["signatures"]), None)


def serialize(letter, actor):
    data = letter.data
    pending = next_step(letter)
    return {
        "id": letter.id, "company_name": letter.company_name, "academic_year": letter.academic_year,
        "semester": letter.semester, "created_at": data["created_at"], "voided_at": data.get("voided_at"),
        **signed_pdf_fields(data),
        "signed_file": bool(data.get("signed_file")), "uploaded_at": data.get("uploaded_at"),
        "previous_signed_pdf_count": len(data.get("previous_signed_files", [])),
        "is_coordinator": actor.id == letter.coordinator_id,
        "next_role": pending["role"] if pending else None,
        "can_sign": bool(pending and pending["user_id"] == actor.id),
        "signed_by_viewer": any(entry.get("recorded_by") == actor.id for entry in data["signatures"].values()),
        "steps": [{**{key: step[key] for key in ("role", "name")},
                   "label": LABELS[step["role"]], "signed_at": data["signatures"].get(step["role"], {}).get("at")}
                  for step in data["steps"]],
    }


def alert(db, letter, recipients, title, message, *, exclude_actor=True, action=None):
    data = {"source": "faculty_letter", "letter_id": letter.id}
    if action:
        data["action"] = action
    company_id = letter.data.get("company_id")
    if not company_id and (ids := letter.data.get("application_ids")):
        company_id = db.query(Application.company_id).filter(Application.id == ids[0]).scalar()
    if company_id:
        data["company_id"] = company_id
    enqueue(db, set(recipients), "application", title, message, data, exclude_actor=exclude_actor)


def create_letter(db, actor, term, applications, values, roster):
    if not available(db):
        raise HTTPException(503, "Academic signing is unavailable until the database is updated.")
    student_ids = {app.student_id for app in applications}
    assignments = db.query(Assignment).filter_by(academic_year=term[0], semester=term[1]).filter(
        Assignment.student_id.in_(student_ids),
    ).all()
    programs = student_programs(db, term, assignments, student_ids=student_ids)
    selected = {programs.get(sid) for sid in student_ids}
    if None in selected:
        raise HTTPException(409, "Confirm the academic program for all selected students before generating the letter.")
    if len(selected) != 1:
        raise HTTPException(409, "Select students from one program per letter so it reaches the correct Department Head.")
    program = selected.pop()
    head = db.query(User).filter(User.role.in_((UserRole.COORDINATOR, UserRole.DEPARTMENT_HEAD)),
        User.is_active.is_(True), User.is_department_head.is_(True), User.department_program == program).first()
    dean = signing_dean(db)
    if not head:
        raise HTTPException(409, f"Ask Admin to set an active Department Head for {program}.")
    if not dean:
        raise HTTPException(409, "Ask Admin to set an active signing Dean in User Management.")

    dual = actor.id == head.id
    route = [("coordinator_department_head" if dual else "coordinator", actor)]
    if not dual:
        route.append(("department_head", head))
    route.append(("dean", dean))
    issued = now()
    letter = FacultyLetter(academic_year=term[0], semester=term[1], coordinator_id=actor.id,
        company_name=values["company_name"], data={
            "created_at": issued, "program": program, "department_head_id": head.id, "dean_id": dean.id,
            "company_id": applications[0].company_id,
            "values": {**values, "department_head": faculty_name(head), "dean": faculty_name(dean)},
            "roster": roster, "application_ids": [app.id for app in applications],
            "steps": [{"role": role, "user_id": user.id, "name": faculty_name(user)} for role, user in route],
            "signatures": {}, "dual": dual,
        })
    db.add(letter)
    db.flush()
    for app in applications:
        app.placement_letter = {"generated_at": issued, "generated_by": actor.id,
            "faculty_letter_id": letter.id, "signature_roles": [role for role, _ in route],
            "group_roster": len(applications) > 1, "signatures": {}}
    alert(db, letter, {actor.id, head.id, dean.id}, "Letter of Intent in progress",
          "A letter has been generated. Open Documents to Sign to follow its progress.", exclude_actor=False)
    return letter
