"""Save the official contract template chosen by each coordinator."""
from alembic import op
import sqlalchemy as sa

revision = 'cd48bc27bc90'
down_revision = 'ct37ab16ab89'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'coordinator_contract_defaults',
        sa.Column('coordinator_id', sa.String(36), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('series_id', sa.String(36), sa.ForeignKey('document_template_series.id'), nullable=False),
    )


def downgrade():
    op.drop_table('coordinator_contract_defaults')
