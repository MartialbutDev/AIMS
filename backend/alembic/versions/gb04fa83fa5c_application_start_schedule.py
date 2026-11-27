"""Record the company-confirmed start date separately from deployment."""
from alembic import op
import sqlalchemy as sa

revision = "gb04fa83fa5c"
down_revision = "fa93ef72e94a"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("applications", sa.Column("start_schedule", sa.JSON(), nullable=True))


def downgrade():
    op.drop_column("applications", "start_schedule")
