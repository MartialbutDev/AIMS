"""Keep the coordinator-reported program on the term assignment."""
from alembic import op
import sqlalchemy as sa

revision = "de71cd50c72e"
down_revision = "cd60bc4fb61d"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("coordinator_student_assignments", sa.Column("roster_program", sa.String(100), nullable=True))


def downgrade():
    op.drop_column("coordinator_student_assignments", "roster_program")
