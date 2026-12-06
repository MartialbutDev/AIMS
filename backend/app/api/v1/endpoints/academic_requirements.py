from fastapi import APIRouter, Depends, HTTPException
from app.core.database import get_db
from app.core.security import get_current_user
from app.models.user import UserRole
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from app.models.academic_requirement import AcademicRequirementEvent, InstitutionSetting
from app.schemas.academic_requirement import AcademicRequirementInput
from app.services import academic_requirements as service

router=APIRouter(prefix='/academic-requirements',tags=['Academic requirements'])


def admin(user=Depends(get_current_user)):
    if user.role!=UserRole.ADMIN or not user.is_active:
        raise HTTPException(403,'Only an active administrator can manage academic requirements')
    return user


DEFAULT_SCHOOL_NAME = "University of Science and Technology of Southern Philippines"


class SchoolNameInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    school_name: str = Field(min_length=1, max_length=250)


@router.get("/school")
def read_school(db=Depends(get_db), user=Depends(get_current_user)):
    row = db.get(InstitutionSetting, 1)
    return {"school_name": row.school_name if row else DEFAULT_SCHOOL_NAME}


@router.put("/school")
def save_school(body: SchoolNameInput, db=Depends(get_db), user=Depends(admin)):
    db.execute(text("INSERT INTO institution_settings (id, school_name) VALUES (1, :name) "
                    "ON CONFLICT (id) DO UPDATE SET school_name = excluded.school_name"),
               {"name": body.school_name})
    db.commit()
    return {"school_name": body.school_name}


@router.get('/current')
def current(db=Depends(get_db), user=Depends(get_current_user)):
    current_rule = service.rules(db)
    programs = current_rule.get('program_requirements')
    if programs is None:
        return current_rule
    return {**current_rule, 'program_requirements': [
        {key: value for key, value in program.items() if not key.startswith('demo_')}
        for program in programs
    ]}


@router.get('')
def listing(db=Depends(get_db), user=Depends(admin)):
    rows=service.load(db)
    for row in rows:
        row['locked']=service.in_use(db,row['academic_year'],row['semester'])
    current=service.rules(db)
    current['locked']=service.in_use(db,current['academic_year'],current['semester'])
    return {'items':sorted(rows,key=lambda r:(r['academic_year'],r['semester']),reverse=True),
            'current':current,'ready':service.available(db)}


@router.put('')
def update(body:AcademicRequirementInput, db=Depends(get_db), user=Depends(admin)):
    return service.save(db,user,body)


@router.get('/history')
def history(db=Depends(get_db), user=Depends(admin)):
    if not service.available(db): return []
    return [{'id':e.id,'actor_name':e.actor_name,'reason':e.reason,'before':e.before,'after':e.after,
             'created_at':e.created_at.isoformat()} for e in db.query(AcademicRequirementEvent).order_by(
                 AcademicRequirementEvent.created_at.desc()).limit(100)]
