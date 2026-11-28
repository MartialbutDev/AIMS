"""Add term signer assignments and faculty letter history."""
import sqlalchemy as sa
from alembic import op

revision = "kf48de27de90"
down_revision = "je37cd16cd8f"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("academic_signers",
        sa.Column("academic_year", sa.String(9), primary_key=True),
        sa.Column("semester", sa.String(1), primary_key=True),
        sa.Column("department_head_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("dean_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
    )
    op.create_table("faculty_letters",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("academic_year", sa.String(9), nullable=False),
        sa.Column("semester", sa.String(1), nullable=False),
        sa.Column("coordinator_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("company_name", sa.String(255), nullable=False),
        sa.Column("data", sa.JSON(), nullable=False),
    )
    op.create_index("ix_faculty_letters_coordinator_id", "faculty_letters", ["coordinator_id"])


def downgrade():
    op.drop_table("faculty_letters")
    op.drop_table("academic_signers")
