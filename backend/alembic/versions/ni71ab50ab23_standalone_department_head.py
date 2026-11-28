"""Add the standalone Department Head account role."""
import sqlalchemy as sa
from alembic import op

revision = "ni71ab50ab23"
down_revision = "mh60fa49fa12"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TYPE userrole ADD VALUE IF NOT EXISTS 'DEPARTMENT_HEAD'")


def downgrade():
    if not op.get_context().as_sql:
        role = "CAST(role AS TEXT)" if op.get_context().dialect.name == "postgresql" else "role"
        count = op.get_bind().scalar(sa.text(f"SELECT count(*) FROM users WHERE {role} = 'DEPARTMENT_HEAD'"))
        if count:
            raise RuntimeError("Resolve standalone Department Head accounts before downgrading.")
    # PostgreSQL cannot remove an enum label without rebuilding its type.
    # Unused labels are compatible with the previous release.
