"""Store faculty signing roles with user accounts."""
import sqlalchemy as sa
from alembic import op

revision = "lg59ef38ef01"
down_revision = "kf48de27de90"
branch_labels = None
depends_on = None


def upgrade():
    for column, index in (("is_department_head", "uq_active_department_head"),
                          ("is_signing_dean", "uq_active_signing_dean")):
        op.add_column("users", sa.Column(column, sa.Boolean(), nullable=False, server_default=sa.false()))
        predicate = sa.text(f"is_active AND {column}")
        op.create_index(index, "users", [column], unique=True,
                        postgresql_where=predicate, sqlite_where=predicate)


def downgrade():
    for column, index in (("is_signing_dean", "uq_active_signing_dean"),
                          ("is_department_head", "uq_active_department_head")):
        op.drop_index(index, table_name="users")
        op.drop_column("users", column)
