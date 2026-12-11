"""Preserve unsaved preparation tasks independently of applications and chats."""

import sqlalchemy as sa
from alembic import context, op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "preparation_workflows",
        sa.Column("workflow_id", sa.Uuid(), primary_key=True),
        sa.Column("chat_id", sa.Uuid(), nullable=False),
        sa.Column("revision", sa.Integer(), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_index("ix_preparation_workflows_chat_id", "preparation_workflows", ["chat_id"])
    op.create_table(
        "preparation_artifacts",
        sa.Column("artifact_id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workflow_id",
            sa.Uuid(),
            sa.ForeignKey("preparation_workflows.workflow_id"),
            nullable=False,
        ),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_table(
        "preparation_bindings",
        sa.Column("chat_id", sa.Uuid(), primary_key=True),
        sa.Column(
            "workflow_id",
            sa.Uuid(),
            sa.ForeignKey("preparation_workflows.workflow_id"),
            nullable=False,
        ),
        sa.Column("revision", sa.Integer(), nullable=False),
    )
    op.create_table(
        "preparation_actions",
        sa.Column("chat_id", sa.Uuid(), primary_key=True),
        sa.Column("action_id", sa.String(128), primary_key=True),
        sa.Column(
            "workflow_id",
            sa.Uuid(),
            sa.ForeignKey("preparation_workflows.workflow_id"),
            nullable=False,
        ),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
    )


def downgrade() -> None:
    if context.is_offline_mode():
        raise RuntimeError("Migration 0008 requires online access to protect preparation tasks.")
    tables = (
        "preparation_actions",
        "preparation_bindings",
        "preparation_artifacts",
        "preparation_workflows",
    )
    connection = op.get_bind()
    for name in tables:
        table = sa.table(name)
        if connection.scalar(sa.select(sa.func.count()).select_from(table)):
            raise RuntimeError(
                "Preparation data exists; downgrade would discard unsaved work and is refused."
            )
    for name in tables:
        op.drop_table(name)
