"""Deduplicate scheduled company MOA alerts."""

from alembic import op
import sqlalchemy as sa

revision = 'qm15ef94ef67'
down_revision = 'pl04de83de56'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'company_moa_alert_receipts',
        sa.Column('company_id', sa.String(36), sa.ForeignKey('companies.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('expires_at', sa.Date(), primary_key=True),
        sa.Column('stage', sa.String(12), primary_key=True),
    )


def downgrade():
    op.drop_table('company_moa_alert_receipts')
