"""Keep private directory bookmarks separate from trackable opportunities."""

import sqlalchemy as sa
from alembic import op

revision = "0022_source_bookmarks"
down_revision = "0021_funding_comparisons"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "source_bookmarks",
        sa.Column("bookmark_id", sa.Uuid(), primary_key=True),
        sa.Column("source_id", sa.String(64), nullable=False, unique=True),
        sa.Column("saved_at", sa.DateTime(), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("note", sa.String(), nullable=False),
    )


def downgrade() -> None:
    bookmarks = sa.table("source_bookmarks", sa.column("bookmark_id"))
    if op.get_bind().scalar(sa.select(sa.func.count()).select_from(bookmarks)):
        raise RuntimeError("Saved source bookmarks exist. Refusing to discard them.")
    op.drop_table("source_bookmarks")
