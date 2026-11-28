"""Read-only internship oversight scoped to the Department Head's program."""
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.orm import Session

from app.core.assignment_access import get_current_academic_term
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.coordinator_assignment import CoordinatorStudentAssignment as Assignment
from app.models.user import User, UserRole
from app.services import academic_requirements as academics, dean_analytics_service as analytics

router = APIRouter(prefix="/department-overview", tags=["Department overview"])


@router.get("")
def overview(response: Response, academic_year: str | None = None, semester: str | None = None,
             page: int = Query(1, ge=1), db: Session = Depends(get_db), actor: User = Depends(get_current_user)):
    program = next((item for item in academics.PROGRAM_CATALOG if item["code"] == actor.department_program), None)
    if actor.role not in (UserRole.COORDINATOR, UserRole.DEPARTMENT_HEAD) or not actor.is_active or not actor.is_department_head or not program:
        raise HTTPException(403, "An active Department Head with an assigned program is required.")
    response.headers["Cache-Control"] = "private, no-store"
    current = get_current_academic_term(db)
    year, period = current if academic_year is None and semester is None else analytics.resolve_term(academic_year, semester)
    assignments = db.query(Assignment).filter_by(academic_year=year, semester=period).all()
    codes = academics.student_programs(db, (year, period), assignments)
    members = {sid for sid, code in codes.items() if code == program["code"]}
    coordinator_ids = {user_id for (user_id,) in db.query(User.id).filter(
        User.role == UserRole.COORDINATOR, User.department_program == program["code"],
    )}
    program_assignments = [row for row in assignments if row.student_id in members]
    scoped = [row for row in program_assignments if row.coordinator_id in coordinator_ids]
    review_students = {row.student_id for row in program_assignments if row.coordinator_id not in coordinator_ids}
    data = analytics.snapshot(db, actor, year, period, assignments=scoped, additional_student_ids=members)
    attention = [row for row in data["_details"] if row["issues"]]
    page_size = 25
    rows = attention[(page - 1) * page_size:page * page_size]
    terms = {current, (year, period)}
    terms.update((row["academic_year"], row["semester"]) for row in academics.load(db))
    return {
        "program": {"code": program["code"], "name": program["name"]},
        "academic_year": year, "semester": period,
        "terms": [{"academic_year": ay, "semester": sem} for ay, sem in sorted(terms, reverse=True)],
        "overview": data["overview"], "stages": data["stages"],
        "coordinators": [{key: row[key] for key in (
            "coordinator_id", "coordinator_name", "assigned_students", "awaiting_placement",
            "awaiting_deployment", "active_interns", "approved_completion", "total_reviews",
        )} for row in data["workloads"]],
        "attention": [{"name": row["student_name"], "id": row["student_id"], "stage": row["stage"],
                       "coordinator": row["coordinator_name"] or (
                           "Assignment needs review" if row["student_id"] in review_students else "Unassigned"
                       ),
                       "issues": [analytics.CATEGORIES[key] for key in row["issues"]]} for row in rows],
        "attention_total": len(attention), "page_size": page_size,
    }
