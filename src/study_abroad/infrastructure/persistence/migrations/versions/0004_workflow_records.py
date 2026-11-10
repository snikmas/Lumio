"""Add versioned workflow snapshots without replacing existing application data."""

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "application_drafts",
        sa.Column("application_kind", sa.String(), nullable=False, server_default="admission"),
    )
    op.add_column(
        "application_drafts", sa.Column("scholarship_target_id", sa.Uuid(), nullable=True)
    )
    op.add_column(
        "requirements",
        sa.Column("fulfilment", sa.String(), nullable=False, server_default="unassessed"),
    )
    op.add_column("requirements", sa.Column("document_kind", sa.String(), nullable=True))
    op.add_column(
        "application_drafts",
        sa.Column("requirements_complete", sa.Boolean(), nullable=False, server_default="0"),
    )
    op.add_column("applications", sa.Column("current_draft", sa.JSON(), nullable=True))
    op.create_table(
        "workflow_records",
        sa.Column("kind", sa.String(), nullable=False),
        sa.Column("record_id", sa.Uuid(), nullable=False),
        sa.Column("application_id", sa.Uuid(), nullable=True),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "kind IN ('bookmark', 'document', 'preparation', 'package', 'approval', 'submission')",
            name="record_kind",
        ),
        sa.ForeignKeyConstraint(["application_id"], ["applications.application_id"]),
        sa.PrimaryKeyConstraint("kind", "record_id"),
    )
    op.create_index("ix_workflow_records_application_id", "workflow_records", ["application_id"])


def downgrade() -> None:
    op.drop_index("ix_workflow_records_application_id", table_name="workflow_records")
    op.drop_table("workflow_records")
    op.drop_column("applications", "current_draft")
    op.drop_column("application_drafts", "requirements_complete")
    op.drop_column("application_drafts", "scholarship_target_id")
    op.drop_column("application_drafts", "application_kind")
    op.drop_column("requirements", "document_kind")
    op.drop_column("requirements", "fulfilment")
