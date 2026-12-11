"""Durable Gmail approvals, attempts and authorized-thread evidence; no credentials."""

import sqlalchemy as sa
from alembic import op

revision = "0020_gmail_pilot"
down_revision = "0019_portal_pilot"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "gmail_pilot",
        sa.Column("key", sa.String(200), primary_key=True),
        sa.Column("payload", sa.JSON(), nullable=False),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM gmail_pilot")):
        raise RuntimeError("Gmail evidence exists; retain it before downgrading.")
    op.drop_table("gmail_pilot")
