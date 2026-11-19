"""Keep local source-review provenance with its saved application."""

import sqlalchemy as sa
from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution', 'funding_preparation', 'deadline_notification_settings', "
    "'deadline_notification_disposition'"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint(
            "record_kind", f"kind IN ({OLD_KINDS}, 'manual_source_review')"
        )


def downgrade() -> None:
    if op.get_bind().scalar(
        sa.text("SELECT count(*) FROM workflow_records WHERE kind = 'manual_source_review'")
    ):
        raise RuntimeError("Manual source reviews exist; refusing to discard saved provenance.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
