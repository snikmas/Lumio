"""Retain a bounded bookmark-removal receipt for explicit Undo."""

import sqlalchemy as sa
from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution', 'funding_preparation', 'deadline_notification_settings', "
    "'deadline_notification_disposition', 'manual_source_review'"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS}, 'bookmark_undo')")


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM workflow_records WHERE kind = 'bookmark_undo'")
    )
    if count:
        raise RuntimeError("Bookmark Undo records exist; refusing to discard restorable notes.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
