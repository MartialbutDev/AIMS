"""Share Career Center contract templates and select them per placement."""
from alembic import op
import sqlalchemy as sa

revision = 'ct37ab16ab89'
down_revision = 'rm26fa05fa78'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('document_template_series',
                  sa.Column('is_official_contract', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        'placement_contract_templates',
        sa.Column('deployment_id', sa.String(36), sa.ForeignKey('internship_deployments.id', ondelete='CASCADE'), primary_key=True),
        sa.Column('series_id', sa.String(36), sa.ForeignKey('document_template_series.id'), nullable=False),
    )


def downgrade():
    official = sa.table('document_template_series', sa.column('is_official_contract', sa.Boolean()))
    if op.get_bind().execute(sa.select(sa.literal(1)).select_from(official)
                             .where(official.c.is_official_contract.is_(True)).limit(1)).scalar():
        raise RuntimeError('Official contract templates exist. Preserve template and placement history before downgrading.')
    op.drop_table('placement_contract_templates')
    op.drop_column('document_template_series', 'is_official_contract')
