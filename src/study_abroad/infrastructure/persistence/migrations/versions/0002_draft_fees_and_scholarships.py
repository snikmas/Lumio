"""Add draft-owned cost and funding details without changing existing records."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("programme_targets", sa.Column("major", sa.String(), nullable=True))
    op.add_column(
        "application_drafts", sa.Column("fees", sa.JSON(), nullable=False, server_default="[]")
    )
    op.add_column(
        "application_drafts",
        sa.Column("scholarships", sa.JSON(), nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    op.drop_column("application_drafts", "scholarships")
    op.drop_column("application_drafts", "fees")
    op.drop_column("programme_targets", "major")
