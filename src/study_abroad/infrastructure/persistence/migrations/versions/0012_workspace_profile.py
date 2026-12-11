"""One confirmed applicant profile per local workspace."""

import sqlalchemy as sa
from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "workspace_profile",
        sa.Column("profile_id", sa.Integer(), primary_key=True),
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.CheckConstraint("profile_id = 1", name="ck_workspace_profile_singleton_profile"),
    )


def downgrade() -> None:
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM workspace_profile")):
        raise RuntimeError("A confirmed profile exists; refusing to discard applicant work.")
    op.drop_table("workspace_profile")
