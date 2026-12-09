"""Retain exact, local portal-preparation packages, approvals and human progress."""

import sqlalchemy as sa
from alembic import op

revision = "0019_portal_pilot"
down_revision = "0018"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution', 'funding_preparation', 'deadline_notification_settings', "
    "'deadline_notification_disposition', 'manual_source_review', 'bookmark_undo', "
    "'university_bookmark'"
)
PORTAL_KINDS = (
    "'portal_preparation', 'portal_package', 'portal_approval', 'portal_handoff', 'portal_action'"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS}, {PORTAL_KINDS})")


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text(f"SELECT count(*) FROM workflow_records WHERE kind IN ({PORTAL_KINDS})")
    )
    if count:
        raise RuntimeError("Portal preparation records exist; refusing to discard review history.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
