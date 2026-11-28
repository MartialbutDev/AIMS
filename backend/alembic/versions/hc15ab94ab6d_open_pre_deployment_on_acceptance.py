"""Open pre-deployment for current-term applications already accepted by a company."""

from alembic import op
import sqlalchemy as sa

from app.core.config import settings

revision = "hc15ab94ab6d"
down_revision = "gb04fa83fa5c"
branch_labels = None
depends_on = None


def upgrade():
    postgres = op.get_context().dialect.name == "postgresql"
    deployment_id = "CAST(gen_random_uuid() AS varchar(36))" if postgres else "lower(hex(randomblob(16)))"
    status = "CAST('PRE_DEPLOYMENT' AS deploymentstatus)" if postgres else "'PRE_DEPLOYMENT'"
    op.execute(sa.text(f"""
        INSERT INTO internship_deployments
            (id, application_id, student_id, company_id, academic_year, semester, status)
        SELECT {deployment_id}, a.id, a.student_id, a.company_id, a.academic_year, a.semester, {status}
        FROM applications AS a
        WHERE a.status = 'ACCEPTED'
          AND ltrim(CAST(a.acceptance_letter AS text)) LIKE '{{%'
          AND a.academic_year = COALESCE(
              (SELECT academic_year FROM academic_requirements WHERE is_active), :year)
          AND a.semester = COALESCE(
              (SELECT semester FROM academic_requirements WHERE is_active), :semester)
          AND NOT EXISTS (
              SELECT 1 FROM internship_deployments AS d
              WHERE d.application_id = a.id
                 OR (d.student_id = a.student_id AND (
                      d.status = 'DEPLOYED'
                      OR (d.academic_year = a.academic_year AND d.semester = a.semester
                          AND d.status IN ('PRE_DEPLOYMENT', 'COMPLETED'))
                 ))
          )
          AND NOT EXISTS (
              SELECT 1 FROM applications AS other
              WHERE other.id <> a.id AND other.student_id = a.student_id
                AND other.academic_year = a.academic_year AND other.semester = a.semester
                AND other.status = 'ACCEPTED'
          )
    """).bindparams(year=settings.CURRENT_ACADEMIC_YEAR, semester=str(settings.CURRENT_SEMESTER)))


def downgrade():
    # Keep legitimate placement records. They may have been reviewed or confirmed after upgrade.
    pass
