"""Track reviewable overtime for new attendance records."""
import sqlalchemy as sa
from alembic import op

revision = 'ot71d2e914f0'
down_revision = 'cd48bc27bc90'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('daily_time_records', sa.Column('scheduled_end_at', sa.Time()))
    op.add_column('daily_time_records', sa.Column('overtime', sa.JSON()))


def downgrade():
    raise RuntimeError('Restore the pre-migration backup to roll back overtime without losing review records.')
