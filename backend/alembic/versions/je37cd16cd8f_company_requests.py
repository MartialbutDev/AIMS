"""Add student company requests."""
from alembic import op
import sqlalchemy as sa

revision = "je37cd16cd8f"
down_revision = "id26bc05bc7e"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "company_requests",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("student_id", sa.String(36), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("company_name", sa.String(255), nullable=False),
        sa.Column("company_key", sa.String(64), nullable=False),
        sa.Column("address", sa.String(500), nullable=False),
        sa.Column("contact_person", sa.String(100)),
        sa.Column("contact_email", sa.String(255)),
        sa.Column("contact_phone", sa.String(40)),
        sa.Column("reason", sa.String(500), nullable=False),
        sa.Column("academic_year", sa.String(9), nullable=False),
        sa.Column("semester", sa.String(1), nullable=False),
        sa.Column("status", sa.String(24), nullable=False),
        sa.Column("company_id", sa.String(36), sa.ForeignKey("companies.id", ondelete="SET NULL")),
        sa.Column("review_note", sa.String(500)),
        sa.Column("reviewed_by", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("notified_status", sa.String(24)),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.CheckConstraint("status IN ('under_review','awaiting_moa','linked','declined')", name="ck_company_request_status"),
    )
    op.create_index("ix_company_requests_student_id", "company_requests", ["student_id"])
    op.create_index("ix_company_request_term_status", "company_requests", ["academic_year", "semester", "status"])
    op.create_index("uq_company_request_open", "company_requests", ["student_id", "academic_year", "semester", "company_key"],
                    unique=True, postgresql_where=sa.text("status <> 'declined'"), sqlite_where=sa.text("status <> 'declined'"))


def downgrade():
    op.drop_table("company_requests")
