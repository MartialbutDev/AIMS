"""Store the official school name."""

from alembic import op

revision = "pk93cd72cd45"
down_revision = "oj82bc61bc34"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        "CREATE TABLE IF NOT EXISTS institution_settings "
        "(id INTEGER PRIMARY KEY, school_name VARCHAR(250) NOT NULL)"
    )


def downgrade():
    op.drop_table("institution_settings")
