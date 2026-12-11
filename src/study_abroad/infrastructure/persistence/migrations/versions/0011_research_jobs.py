"""Durable local research jobs and replay identities."""

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "research_jobs",
        sa.Column("job_id", sa.Uuid(), primary_key=True),
        sa.Column("chat_id", sa.Uuid(), nullable=False),
        sa.Column(
            "workflow_id",
            sa.Uuid(),
            sa.ForeignKey("preparation_workflows.workflow_id"),
            nullable=False,
        ),
        sa.Column("state", sa.String(32), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_index("ix_research_jobs_chat_id", "research_jobs", ["chat_id"])
    op.create_index("ix_research_jobs_state", "research_jobs", ["state"])
    op.create_index(
        "ix_research_jobs_active_workflow",
        "research_jobs",
        ["workflow_id"],
        unique=True,
        sqlite_where=sa.text("state IN ('queued','running')"),
    )
    op.create_table(
        "research_job_actions",
        sa.Column("chat_id", sa.Uuid(), primary_key=True),
        sa.Column("action_id", sa.String(128), primary_key=True),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("job_id", sa.Uuid(), sa.ForeignKey("research_jobs.job_id"), nullable=False),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM research_jobs")):
        raise RuntimeError("Research jobs exist; refusing to discard durable work.")
    op.drop_table("research_job_actions")
    op.drop_table("research_jobs")
