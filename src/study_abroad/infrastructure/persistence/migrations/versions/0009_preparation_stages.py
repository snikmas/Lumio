"""Preserve intermediate preparation results without creating applications."""

import sqlalchemy as sa
from alembic import context, op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "preparation_stages",
        sa.Column("artifact_id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workflow_id",
            sa.Uuid(),
            sa.ForeignKey("preparation_workflows.workflow_id"),
            nullable=False,
        ),
        sa.Column("generation", sa.Integer(), nullable=False),
        sa.Column("stage", sa.String(40), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.UniqueConstraint("workflow_id", "generation", "stage"),
    )


def downgrade() -> None:
    if context.is_offline_mode():
        raise RuntimeError("Migration 0009 requires online access to protect preparation work.")
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM preparation_stages")):
        raise RuntimeError("Preparation stages exist; downgrade would discard preserved work.")
    op.drop_table("preparation_stages")
