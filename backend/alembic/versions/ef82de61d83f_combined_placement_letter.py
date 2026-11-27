"""Track the combined paper letter for new placements."""
import sqlalchemy as sa
from alembic import op

revision = "ef82de61d83f"
down_revision = "de71cd50c72e"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("applications", sa.Column("placement_letter", sa.JSON(), nullable=True))
    op.add_column("direct_placements", sa.Column("combined_letter_required", sa.Boolean(), server_default=sa.false(), nullable=False))


def downgrade():
    op.drop_column("direct_placements", "combined_letter_required")
    op.drop_column("applications", "placement_letter")
