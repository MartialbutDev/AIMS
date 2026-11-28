"""Scope Department Head accounts by academic program."""
import sqlalchemy as sa
from alembic import op

revision = "mh60fa49fa12"
down_revision = "lg59ef38ef01"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("department_program", sa.String(5), nullable=True))
    op.drop_index("uq_active_department_head", table_name="users")
    predicate = sa.text("is_active AND is_department_head AND department_program IS NOT NULL")
    op.create_index("uq_active_department_head_program", "users", ["department_program"],
                    unique=True, postgresql_where=predicate, sqlite_where=predicate)


def downgrade():
    # An older release supports only one active head. Preserve accounts if that limit would be exceeded.
    if not op.get_context().as_sql:
        count = op.get_bind().scalar(sa.text("SELECT count(*) FROM users WHERE is_active AND is_department_head"))
        if count > 1:
            raise RuntimeError("Resolve multiple active Department Heads before downgrading.")
    op.drop_index("uq_active_department_head_program", table_name="users")
    op.drop_column("users", "department_program")
    predicate = sa.text("is_active AND is_department_head")
    op.create_index("uq_active_department_head", "users", ["is_department_head"],
                    unique=True, postgresql_where=predicate, sqlite_where=predicate)
