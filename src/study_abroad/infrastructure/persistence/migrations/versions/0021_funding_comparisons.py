"""Store explicitly saved funding comparisons alongside application data."""

import sqlalchemy as sa
from alembic import op

revision = "0021_funding_comparisons"
down_revision = "0020_gmail_pilot"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "funding_comparisons",
        sa.Column("comparison_id", sa.String(64), primary_key=True),
        sa.Column("saved_at", sa.DateTime(), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    comparisons = sa.table("funding_comparisons", sa.column("comparison_id"))
    if op.get_bind().scalar(sa.select(sa.func.count()).select_from(comparisons)):
        raise RuntimeError("Saved funding comparisons exist. Refusing to discard them.")
    op.drop_table("funding_comparisons")
