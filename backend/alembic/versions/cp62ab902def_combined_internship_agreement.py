"""Add one document type for the contract and its internship plan annex."""
from alembic import op

revision = "cp62ab902def"
down_revision = "hl92f6b10cd3"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TYPE documenttype ADD VALUE IF NOT EXISTS 'INTERNSHIP_PLAN_CONTRACT'")


def downgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("UPDATE documents SET type = 'INTERNSHIP_CONTRACT' WHERE type = 'INTERNSHIP_PLAN_CONTRACT'")
