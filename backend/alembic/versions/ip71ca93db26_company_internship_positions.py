"""Store the internship positions companies publish for student applications."""

from alembic import op
import sqlalchemy as sa

revision = "ip71ca93db26"
down_revision = "ks84ab62de10"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("companies", sa.Column("internship_positions", sa.JSON(), nullable=True))


def downgrade():
    op.drop_column("companies", "internship_positions")
