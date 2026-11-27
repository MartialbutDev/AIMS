"""Record company acceptance evidence separately from the decision."""
from alembic import op
import sqlalchemy as sa

revision = "fa93ef72e94a"
down_revision = "ef82de61d83f"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("applications", sa.Column("acceptance_letter", sa.JSON(), nullable=True))


def downgrade():
    op.drop_column("applications", "acceptance_letter")
