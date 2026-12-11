"""Retain atomic saved-preparation receipts and uncertain refresh intents."""

import sqlalchemy as sa
from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "saved_preparation_actions",
        sa.Column("action_key", sa.String(), primary_key=True),
        sa.Column(
            "application_id",
            sa.Uuid(),
            sa.ForeignKey("applications.application_id"),
            nullable=False,
        ),
        sa.Column("operation", sa.String(), nullable=False),
        sa.Column("completed", sa.Boolean(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_index(
        "ix_saved_preparation_actions_application_id",
        "saved_preparation_actions",
        ["application_id"],
    )


def downgrade() -> None:
    op.drop_table("saved_preparation_actions")
