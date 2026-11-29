"""Add company supervisor invitations and access history."""
from alembic import op
import sqlalchemy as sa

revision = "oj82bc61bc34"
down_revision = "ni71ab50ab23"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "company_supervisor_invitations",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("company_id", sa.String(36), sa.ForeignKey("companies.id"), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("first_name", sa.String(100), nullable=False),
        sa.Column("last_name", sa.String(100), nullable=False),
        sa.Column("token_digest", sa.String(64), unique=True),
        sa.Column("issued_at", sa.DateTime(), nullable=False),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("company_id", "email", name="uq_company_supervisor_invite_email"),
    )
    op.create_table(
        "company_supervisor_access_events",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("company_id", sa.String(36), sa.ForeignKey("companies.id"), nullable=False),
        sa.Column("actor_id", sa.String(36), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("actor_name", sa.String(302), nullable=False),
        sa.Column("action", sa.String(25), nullable=False),
        sa.Column("subject_email", sa.String(255), nullable=False),
        sa.Column("occurred_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_company_supervisor_access_events_company",
        "company_supervisor_access_events", ["company_id", "occurred_at"])


def downgrade():
    op.drop_table("company_supervisor_access_events")
    op.drop_table("company_supervisor_invitations")
