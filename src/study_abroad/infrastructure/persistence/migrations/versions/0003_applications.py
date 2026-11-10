"""Add durable application identities without replacing existing draft storage."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "applications",
        sa.Column("application_id", sa.Uuid(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.CheckConstraint("version >= 1", name="positive_version"),
        sa.CheckConstraint("updated_at >= created_at", name="ordered_timestamps"),
        sa.ForeignKeyConstraint(["draft_id"], ["application_drafts.draft_id"]),
        sa.PrimaryKeyConstraint("application_id"),
        sa.UniqueConstraint("draft_id"),
    )


def downgrade() -> None:
    op.drop_table("applications")
