"""Keep notification settings and dispositions in the workspace database."""

import sqlalchemy as sa
from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution', 'funding_preparation'"
)
NOTIFICATION_KINDS = "'deadline_notification_settings', 'deadline_notification_disposition'"


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS}, {NOTIFICATION_KINDS})")


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text(f"SELECT count(*) FROM workflow_records WHERE kind IN ({NOTIFICATION_KINDS})")
    )
    if count:
        raise RuntimeError("Notification records exist; refusing to discard workspace settings.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
