"""Add names and working status to company holidays."""
import sqlalchemy as sa
from alembic import op

revision = "hl92f6b10cd3"
down_revision = "ot71d2e914f0"
branch_labels = None
depends_on = None


def upgrade():
    table = "company_attendance_holidays"
    op.add_column(table, sa.Column("name", sa.String(120), nullable=False, server_default="Holiday"))
    op.add_column(table, sa.Column("is_working", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column(table, sa.Column("national_kind", sa.String(24), nullable=True))


def downgrade():
    table = "company_attendance_holidays"
    for column in ("national_kind", "is_working", "name"):
        op.drop_column(table, column)
