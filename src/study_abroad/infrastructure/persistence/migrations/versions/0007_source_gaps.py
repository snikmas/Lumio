"""Keep specific research gaps with saved application drafts."""

import sqlalchemy as sa
from alembic import context, op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "application_drafts",
        sa.Column("source_gaps", sa.JSON(), nullable=False, server_default="[]"),
    )


def _has_metadata(value: object) -> bool:
    if isinstance(value, dict):
        return "source_gaps" in value or any(_has_metadata(item) for item in value.values())
    return isinstance(value, list) and any(_has_metadata(item) for item in value)


def downgrade() -> None:
    if context.is_offline_mode():
        raise RuntimeError("Migration 0007 requires online access to protect source-gap metadata.")
    connection = op.get_bind()
    drafts = sa.table("application_drafts", sa.column("source_gaps", sa.JSON))
    if any(connection.scalars(sa.select(drafts.c.source_gaps))):
        raise RuntimeError("Source gaps exist; downgrade would discard them and is refused.")
    # Nested drafts also occur in current snapshots, choices and immutable packages.
    # Even an empty added field is incompatible with the older strict domain model.
    for table_name, column_name in (
        ("applications", "current_draft"),
        ("workflow_records", "payload"),
    ):
        table = sa.table(table_name, sa.column(column_name, sa.JSON))
        if any(
            _has_metadata(value) for value in connection.scalars(sa.select(table.c[column_name]))
        ):
            raise RuntimeError(
                "Source-gap metadata exists; downgrade would discard it and is refused."
            )
    op.drop_column("application_drafts", "source_gaps")
