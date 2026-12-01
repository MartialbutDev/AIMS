"""Add Orientation Certificate to internship document categories."""

from alembic import op

revision = "pl04de83de56"
down_revision = "pk93cd72cd45"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == "postgresql":
        op.execute("ALTER TYPE documenttype ADD VALUE IF NOT EXISTS 'ORIENTATION'")


def downgrade():
    # Keep the enum value so existing orientation documents remain in storage.
    pass
