"""Allow persistent target choices while preserving existing workflow payloads."""

import sqlalchemy as sa
from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

OLD_KINDS = "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission'"


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS}, 'target_resolution')")


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM workflow_records WHERE kind = 'target_resolution'")
    )
    if count:
        raise RuntimeError("Target choices exist; downgrade would discard them and is refused.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
