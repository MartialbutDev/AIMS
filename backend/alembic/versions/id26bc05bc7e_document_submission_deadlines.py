"""Add document submission deadlines and reminder receipts."""
from alembic import op
import sqlalchemy as sa

revision = "id26bc05bc7e"
down_revision = "hc15ab94ab6d"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "document_deadlines",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("coordinator_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("student_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE")),
        sa.Column("academic_year", sa.String(9), nullable=False),
        sa.Column("semester", sa.String(1), nullable=False),
        sa.Column("document_type", sa.String(32), nullable=False),
        sa.Column("due_date", sa.Date(), nullable=False),
    )
    scope = ["coordinator_id", "academic_year", "semester", "document_type"]
    for suffix, columns, condition in (
        ("group", scope, "student_id IS NULL"),
        ("student", scope + ["student_id"], "student_id IS NOT NULL"),
    ):
        op.create_index(f"uq_document_deadline_{suffix}", "document_deadlines", columns, unique=True,
                        postgresql_where=sa.text(condition), sqlite_where=sa.text(condition))
    op.create_table(
        "document_deadline_receipts",
        sa.Column("deadline_id", sa.String(36), sa.ForeignKey("document_deadlines.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("student_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("due_date", sa.Date(), primary_key=True),
        sa.Column("period", sa.Date(), primary_key=True),
    )


def downgrade():
    op.drop_table("document_deadline_receipts")
    op.drop_table("document_deadlines")
