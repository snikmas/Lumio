"""Allow standalone funding preparation in the workspace workflow store."""

import sqlalchemy as sa
from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

OLD_KINDS = (
    "'bookmark', 'document', 'preparation', 'package', 'approval', 'submission', "
    "'target_resolution'"
)


def upgrade() -> None:
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint(
            "record_kind", f"kind IN ({OLD_KINDS}, 'funding_preparation')"
        )


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM workflow_records WHERE kind = 'funding_preparation'")
    )
    if count:
        raise RuntimeError("Funding preparation records exist; refusing to discard applicant work.")
    with op.batch_alter_table("workflow_records") as batch:
        batch.drop_constraint("record_kind", type_="check")
        batch.create_check_constraint("record_kind", f"kind IN ({OLD_KINDS})")
