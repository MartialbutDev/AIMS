"""Allow server-managed mobile sessions with no automatic expiry."""

from datetime import datetime, timezone

from alembic import op
import sqlalchemy as sa

revision = "cd60bc4fb61d"
down_revision = "bc59ab3ea50c"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("auth_sessions") as batch:
        batch.alter_column("expires_at", existing_type=sa.DateTime(), nullable=True)


def downgrade():
    end = datetime.now(timezone.utc).replace(tzinfo=None)
    sessions = sa.table("auth_sessions", sa.column("expires_at", sa.DateTime()))
    op.execute(sessions.update().where(sessions.c.expires_at.is_(None)).values(expires_at=end))
    with op.batch_alter_table("auth_sessions") as batch:
        batch.alter_column("expires_at", existing_type=sa.DateTime(), nullable=False)
