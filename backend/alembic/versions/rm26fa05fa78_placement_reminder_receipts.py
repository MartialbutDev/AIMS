"""Keep placement reminders idempotent even after inbox deletion."""
from alembic import op
import sqlalchemy as sa

revision = 'rm26fa05fa78'
down_revision = 'qm15ef94ef67'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'placement_reminder_receipts',
        sa.Column('kind', sa.String(32), primary_key=True),
        sa.Column('record_id', sa.String(36), primary_key=True),
        sa.Column('step_id', sa.String(80), primary_key=True),
    )


def downgrade():
    op.drop_table('placement_reminder_receipts')
