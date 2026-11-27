"""Store university bookmarks alongside existing workflow records."""

import sqlalchemy as sa
from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution', 'funding_preparation', 'deadline_notification_settings', "
    "'deadline_notification_disposition', 'manual_source_review', 'bookmark_undo'"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint(
            "record_kind", f"kind IN ({OLD_KINDS}, 'university_bookmark')"
        )


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM workflow_records WHERE kind = 'university_bookmark'")
    )
    if count:
        raise RuntimeError("University bookmarks exist. Remove them before downgrading.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
