"""initial preparation drafts."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "application_drafts",
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column(
            "preparation_state",
            sa.Enum(
                "needs_target_clarification",
                "needs_evidence_review",
                "initial_requirements_available",
                name="preparation_state",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("draft_id", name=op.f("pk_application_drafts")),
    )
    op.create_table(
        "next_actions",
        sa.Column("action_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("description", sa.String(), nullable=False),
        sa.Column(
            "owner",
            sa.Enum(
                "applicant",
                "agent",
                "third_party",
                name="action_owner",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.Column("reason", sa.String(), nullable=False),
        sa.Column("blocker", sa.String(), nullable=True),
        sa.ForeignKeyConstraint(
            ["draft_id"],
            ["application_drafts.draft_id"],
            name=op.f("fk_next_actions_draft_id_application_drafts"),
        ),
        sa.PrimaryKeyConstraint("action_id", name=op.f("pk_next_actions")),
        sa.UniqueConstraint("draft_id", name=op.f("uq_next_actions_draft_id")),
    )
    op.create_table(
        "programme_targets",
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("institution", sa.String(), nullable=True),
        sa.Column("programme", sa.String(), nullable=True),
        sa.Column(
            "qualification",
            sa.Enum(
                "bachelor",
                "master",
                "phd",
                name="qualification",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=True,
        ),
        sa.Column("intake", sa.String(), nullable=True),
        sa.Column("candidate_url", sa.String(), nullable=False),
        sa.Column("country", sa.String(), nullable=True),
        sa.Column("campus", sa.String(), nullable=True),
        sa.Column("study_mode", sa.String(), nullable=True),
        sa.Column("official_programme_id", sa.String(), nullable=True),
        sa.ForeignKeyConstraint(
            ["draft_id"],
            ["application_drafts.draft_id"],
            name=op.f("fk_programme_targets_draft_id_application_drafts"),
        ),
        sa.PrimaryKeyConstraint("target_id", name=op.f("pk_programme_targets")),
        sa.UniqueConstraint("draft_id", name=op.f("uq_programme_targets_draft_id")),
    )
    op.create_table(
        "requirements",
        sa.Column("requirement_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("text", sa.String(), nullable=False),
        sa.Column("applicable_scope", sa.String(), nullable=False),
        sa.Column(
            "evidence_state",
            sa.Enum(
                "supported",
                "uncertain",
                "conflicting",
                "unavailable",
                name="evidence_state",
                native_enum=False,
                create_constraint=True,
            ),
            nullable=False,
        ),
        sa.CheckConstraint("position >= 0", name=op.f("ck_requirements_nonnegative_position")),
        sa.ForeignKeyConstraint(
            ["draft_id"],
            ["application_drafts.draft_id"],
            name=op.f("fk_requirements_draft_id_application_drafts"),
        ),
        sa.PrimaryKeyConstraint("requirement_id", name=op.f("pk_requirements")),
        sa.UniqueConstraint("draft_id", "position", name=op.f("uq_requirements_draft_id_position")),
        sa.UniqueConstraint(
            "draft_id", "requirement_id", name=op.f("uq_requirements_draft_id_requirement_id")
        ),
    )
    op.create_table(
        "source_evidence",
        sa.Column("evidence_id", sa.Uuid(), nullable=False),
        sa.Column("draft_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("url", sa.String(), nullable=False),
        sa.Column("excerpt", sa.String(), nullable=False),
        sa.Column("checked_at", sa.DateTime(), nullable=False),
        sa.Column("applicable_scope", sa.String(), nullable=False),
        sa.Column("source_version", sa.String(), nullable=False),
        sa.Column(
            "mode",
            sa.Enum(
                "fixture", "live", name="source_mode", native_enum=False, create_constraint=True
            ),
            nullable=False,
        ),
        sa.CheckConstraint("position >= 0", name=op.f("ck_source_evidence_nonnegative_position")),
        sa.ForeignKeyConstraint(
            ["draft_id"],
            ["application_drafts.draft_id"],
            name=op.f("fk_source_evidence_draft_id_application_drafts"),
        ),
        sa.PrimaryKeyConstraint("evidence_id", name=op.f("pk_source_evidence")),
        sa.UniqueConstraint(
            "draft_id", "evidence_id", name=op.f("uq_source_evidence_draft_id_evidence_id")
        ),
        sa.UniqueConstraint(
            "draft_id", "position", name=op.f("uq_source_evidence_draft_id_position")
        ),
    )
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


def downgrade() -> None:
    op.drop_table("requirement_evidence")
    op.drop_table("source_evidence")
    op.drop_table("requirements")
    op.drop_table("programme_targets")
    op.drop_table("next_actions")
    op.drop_table("application_drafts")
