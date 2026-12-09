"""Store the skills an internship company is looking for."""

from alembic import op
import sqlalchemy as sa

revision = "ks84ab62de10"
down_revision = "cp62ab902def"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("companies", sa.Column("skills_wanted", sa.JSON(), nullable=True))


def downgrade():
    op.drop_column("companies", "skills_wanted")
