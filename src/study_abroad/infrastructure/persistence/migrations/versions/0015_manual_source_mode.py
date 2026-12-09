"""Preserve operator-entered source attribution beside retrieved evidence."""

import sqlalchemy as sa
from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def _change_modes(modes: str) -> None:
    # SQLite must rebuild a CHECK constraint. Preserve the referencing links in
    # the same transaction before rebuilding their parent, with FKs still on.
    op.execute(
        "CREATE TEMP TABLE manual_source_requirement_links AS "
        "SELECT requirement_id, evidence_id, draft_id, position FROM requirement_evidence"
    )
    op.drop_table("requirement_evidence")
    with op.batch_alter_table("source_evidence") as batch:
        batch.drop_constraint("source_mode", type_="check")
        batch.create_check_constraint("source_mode", f"mode IN ({modes})")
    op.create_table(
        "requirement_evidence",
        sa.Column("requirement_id", sa.Uuid(), nullable=False),
        sa.Column("evidence_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.CheckConstraint(
            "position >= 0", name=op.f("ck_requirement_evidence_nonnegative_position")
        ),
        sa.ForeignKeyConstraint(
            ["draft_id", "evidence_id"],
            ["source_evidence.draft_id", "source_evidence.evidence_id"],
            name=op.f("fk_requirement_evidence_draft_id_source_evidence"),
        ),
        sa.ForeignKeyConstraint(
            ["draft_id", "requirement_id"],
            ["requirements.draft_id", "requirements.requirement_id"],
            name=op.f("fk_requirement_evidence_draft_id_requirements"),
        ),
        sa.PrimaryKeyConstraint(
            "requirement_id", "evidence_id", name=op.f("pk_requirement_evidence")
        ),
        sa.UniqueConstraint(
            "requirement_id",
            "position",
            name=op.f("uq_requirement_evidence_requirement_id_position"),
        ),
    )
    op.execute(
        "INSERT INTO requirement_evidence (requirement_id, evidence_id, draft_id, position) "
        "SELECT requirement_id, evidence_id, draft_id, position "
        "FROM manual_source_requirement_links"
    )
    op.execute("DROP TABLE manual_source_requirement_links")


def upgrade() -> None:
    _change_modes("'fixture', 'live', 'manual'")


def downgrade() -> None:
    count = op.get_bind().scalar(
        sa.text("SELECT count(*) FROM source_evidence WHERE mode = 'manual'")
    )
    # Evolved saved applications hold their latest draft as JSON rather than
    # replacing immutable source rows. A downgrade must protect those too.
    current_count = op.get_bind().scalar(
        sa.text(
            "SELECT count(*) FROM applications, "
            "json_each(applications.current_draft, '$.evidence') "
            "WHERE json_extract(json_each.value, '$.mode') = 'manual'"
        )
    )
    if count or current_count:
        raise RuntimeError("Manual source evidence exists; refusing to discard applicant work.")
    _change_modes("'fixture', 'live'")
