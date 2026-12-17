"""SQLAlchemy mappings for draft-owned preparation records."""

from datetime import UTC, datetime
from enum import Enum as PythonEnum
from enum import StrEnum
from typing import Literal
from uuid import UUID

from pydantic import JsonValue
from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    MetaData,
    String,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.engine import Dialect
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import (
    ActionOwner,
    EvidenceState,
    PreparationState,
    Qualification,
    SourceMode,
)


class UTCDateTime(TypeDecorator[datetime]):
    """Store aware timestamps in UTC and restore UTC after SQLite drops tzinfo."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        if value is None:
            return None
        if value.utcoffset() is None:
            raise ValueError("Timezone-aware datetime required")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Dialect) -> datetime | None:
        return value.replace(tzinfo=UTC) if value is not None else None


def enum_column(enum_type: type[StrEnum], name: str) -> Enum:
    def values(items: type[PythonEnum]) -> list[str]:
        return [str(item.value) for item in items]

    return Enum(
        enum_type,
        name=name,
        native_enum=False,
        create_constraint=True,
        validate_strings=True,
        values_callable=values,
    )


class Base(DeclarativeBase):
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_name)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class ApplicationDraftRow(Base):
    __tablename__ = "application_drafts"

    draft_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, nullable=False)
    preparation_state: Mapped[PreparationState] = mapped_column(
        enum_column(PreparationState, "preparation_state")
    )
    # Draft-owned value objects are validated by the domain mapping seam.
    # JSON keeps this bounded preview data together without a shared catalogue.
    fees: Mapped[list[JsonObject]] = mapped_column(JSON, default=list, server_default="[]")
    scholarships: Mapped[list[JsonObject]] = mapped_column(JSON, default=list, server_default="[]")
    source_gaps: Mapped[list[str]] = mapped_column(JSON, default=list, server_default="[]")
    requirements_complete: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    application_kind: Mapped[Literal["admission", "scholarship"]] = mapped_column(
        String, default="admission", server_default="admission"
    )
    scholarship_target_id: Mapped[UUID | None] = mapped_column(Uuid, nullable=True)
    target: Mapped["ProgrammeTargetRow"] = relationship(
        cascade="all, delete-orphan", lazy="selectin"
    )
    next_action: Mapped["NextActionRow"] = relationship(
        cascade="all, delete-orphan", lazy="selectin"
    )
    requirements: Mapped[list["RequirementRow"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="RequirementRow.position"
    )
    evidence: Mapped[list["SourceEvidenceRow"]] = relationship(
        cascade="all, delete-orphan", lazy="selectin", order_by="SourceEvidenceRow.position"
    )


class ApplicationRow(Base):
    __tablename__ = "applications"
    __table_args__ = (
        CheckConstraint("version >= 1", name="positive_version"),
        CheckConstraint("updated_at >= created_at", name="ordered_timestamps"),
    )

    application_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    version: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(UTCDateTime)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime)
    draft_id: Mapped[UUID] = mapped_column(ForeignKey("application_drafts.draft_id"), unique=True)
    draft: Mapped[ApplicationDraftRow] = relationship(lazy="selectin")
    current_draft: Mapped[JsonObject | None] = mapped_column(JSON, nullable=True)


class SavedPreparationActionRow(Base):
    __tablename__ = "saved_preparation_actions"

    action_key: Mapped[str] = mapped_column(String, primary_key=True)
    application_id: Mapped[UUID] = mapped_column(
        ForeignKey("applications.application_id"), index=True
    )
    operation: Mapped[str] = mapped_column(String)
    completed: Mapped[bool]
    payload: Mapped[JsonObject] = mapped_column(JSON)


class SourceBookmarkRow(Base):
    __tablename__ = "source_bookmarks"

    bookmark_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    source_id: Mapped[str] = mapped_column(String(64), unique=True)
    saved_at: Mapped[datetime] = mapped_column(UTCDateTime)
    snapshot: Mapped[JsonObject] = mapped_column(JSON)
    revision: Mapped[int]
    note: Mapped[str]


class FundingComparisonRow(Base):
    __tablename__ = "funding_comparisons"

    comparison_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    saved_at: Mapped[datetime] = mapped_column(UTCDateTime)
    snapshot: Mapped[JsonObject] = mapped_column(JSON)


class WorkflowRecordRow(Base):
    __tablename__ = "workflow_records"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('bookmark', 'document', 'preparation', 'package', 'approval', "
            "'submission', 'target_resolution', 'funding_preparation', "
            "'deadline_notification_settings', 'deadline_notification_disposition', "
            "'manual_source_review', 'bookmark_undo', 'university_bookmark', "
            "'portal_preparation', 'portal_package', 'portal_approval', "
            "'portal_handoff', 'portal_action')",
            name="record_kind",
        ),
    )

    kind: Mapped[str] = mapped_column(String, primary_key=True)
    record_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    application_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("applications.application_id"), nullable=True, index=True
    )
    payload: Mapped[JsonObject] = mapped_column(JSON)


class WorkspaceProfileRow(Base):
    __tablename__ = "workspace_profile"
    __table_args__ = (CheckConstraint("profile_id = 1", name="singleton_profile"),)

    profile_id: Mapped[int] = mapped_column(primary_key=True)
    payload: Mapped[JsonObject] = mapped_column(JSON)


class ProgrammeTargetRow(Base):
    __tablename__ = "programme_targets"

    target_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(ForeignKey("application_drafts.draft_id"), unique=True)
    institution: Mapped[str | None] = mapped_column(String)
    programme: Mapped[str | None] = mapped_column(String)
    major: Mapped[str | None] = mapped_column(String)
    qualification: Mapped[Qualification | None] = mapped_column(
        enum_column(Qualification, "qualification")
    )
    intake: Mapped[str | None] = mapped_column(String)
    candidate_url: Mapped[str] = mapped_column(String)
    country: Mapped[str | None] = mapped_column(String)
    campus: Mapped[str | None] = mapped_column(String)
    study_mode: Mapped[str | None] = mapped_column(String)
    official_programme_id: Mapped[str | None] = mapped_column(String)


class SourceEvidenceRow(Base):
    __tablename__ = "source_evidence"
    __table_args__ = (
        UniqueConstraint("draft_id", "evidence_id"),
        UniqueConstraint("draft_id", "position"),
        CheckConstraint("position >= 0", name="nonnegative_position"),
    )

    evidence_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(ForeignKey("application_drafts.draft_id"))
    position: Mapped[int]
    url: Mapped[str] = mapped_column(String)
    excerpt: Mapped[str] = mapped_column(String)
    checked_at: Mapped[datetime] = mapped_column(UTCDateTime)
    applicable_scope: Mapped[str] = mapped_column(String)
    source_version: Mapped[str] = mapped_column(String)
    mode: Mapped[SourceMode] = mapped_column(enum_column(SourceMode, "source_mode"))


class RequirementRow(Base):
    __tablename__ = "requirements"
    __table_args__ = (
        UniqueConstraint("draft_id", "requirement_id"),
        UniqueConstraint("draft_id", "position"),
        CheckConstraint("position >= 0", name="nonnegative_position"),
    )

    requirement_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(ForeignKey("application_drafts.draft_id"))
    position: Mapped[int]
    text: Mapped[str] = mapped_column(String)
    applicable_scope: Mapped[str] = mapped_column(String)
    evidence_state: Mapped[EvidenceState] = mapped_column(
        enum_column(EvidenceState, "evidence_state")
    )
    fulfilment: Mapped[Literal["unassessed", "fact", "document", "human"]] = mapped_column(
        String, default="unassessed", server_default="unassessed"
    )
    document_kind: Mapped[
        Literal["transcript", "language_test", "identity", "statement", "cv", "other"] | None
    ] = mapped_column(String, nullable=True)
    evidence_links: Mapped[list["RequirementEvidenceRow"]] = relationship(
        cascade="all, delete-orphan",
        lazy="selectin",
        foreign_keys="[RequirementEvidenceRow.draft_id, RequirementEvidenceRow.requirement_id]",
        order_by="RequirementEvidenceRow.position",
    )


class RequirementEvidenceRow(Base):
    __tablename__ = "requirement_evidence"
    __table_args__ = (
        ForeignKeyConstraint(
            ["draft_id", "requirement_id"], ["requirements.draft_id", "requirements.requirement_id"]
        ),
        ForeignKeyConstraint(
            ["draft_id", "evidence_id"], ["source_evidence.draft_id", "source_evidence.evidence_id"]
        ),
        UniqueConstraint("requirement_id", "position"),
        CheckConstraint("position >= 0", name="nonnegative_position"),
    )

    requirement_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    evidence_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(Uuid)
    position: Mapped[int]
    # The requirement relationship supplies draft_id. This relationship supplies
    # evidence_id; the composite database FK enforces that both share a draft.
    evidence: Mapped[SourceEvidenceRow] = relationship(
        primaryjoin="SourceEvidenceRow.evidence_id == RequirementEvidenceRow.evidence_id",
        foreign_keys=[evidence_id],
    )


class NextActionRow(Base):
    __tablename__ = "next_actions"

    action_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    draft_id: Mapped[UUID] = mapped_column(ForeignKey("application_drafts.draft_id"), unique=True)
    description: Mapped[str] = mapped_column(String)
    owner: Mapped[ActionOwner] = mapped_column(enum_column(ActionOwner, "action_owner"))
    reason: Mapped[str] = mapped_column(String)
    blocker: Mapped[str | None] = mapped_column(String)


class PreparationWorkflowRow(Base):
    __tablename__ = "preparation_workflows"
    workflow_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    chat_id: Mapped[UUID] = mapped_column(Uuid, index=True)
    revision: Mapped[int]
    payload: Mapped[JsonObject] = mapped_column(JSON)


class PreparationArtifactRow(Base):
    __tablename__ = "preparation_artifacts"
    artifact_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    workflow_id: Mapped[UUID] = mapped_column(ForeignKey("preparation_workflows.workflow_id"))
    payload: Mapped[JsonObject] = mapped_column(JSON)


class PreparationBindingRow(Base):
    __tablename__ = "preparation_bindings"
    chat_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    workflow_id: Mapped[UUID] = mapped_column(ForeignKey("preparation_workflows.workflow_id"))
    revision: Mapped[int]


class PreparationActionRow(Base):
    __tablename__ = "preparation_actions"
    chat_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    action_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    workflow_id: Mapped[UUID] = mapped_column(ForeignKey("preparation_workflows.workflow_id"))
    fingerprint: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))


class PreparationStageRow(Base):
    __tablename__ = "preparation_stages"
    __table_args__ = (UniqueConstraint("workflow_id", "generation", "stage"),)
    artifact_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    workflow_id: Mapped[UUID] = mapped_column(ForeignKey("preparation_workflows.workflow_id"))
    generation: Mapped[int]
    stage: Mapped[str] = mapped_column(String(40))
    payload: Mapped[JsonObject] = mapped_column(JSON)


class ResearchJobRow(Base):
    __tablename__ = "research_jobs"
    __table_args__ = (
        Index(
            "ix_research_jobs_active_workflow",
            "workflow_id",
            unique=True,
            sqlite_where=text("state IN ('queued','running')"),
        ),
    )
    job_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    chat_id: Mapped[UUID] = mapped_column(Uuid, index=True)
    workflow_id: Mapped[UUID] = mapped_column(ForeignKey("preparation_workflows.workflow_id"))
    state: Mapped[str] = mapped_column(String(32), index=True)
    payload: Mapped[JsonObject] = mapped_column(JSON)


class ResearchJobActionRow(Base):
    __tablename__ = "research_job_actions"
    chat_id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    action_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    fingerprint: Mapped[str] = mapped_column(String(64))
    job_id: Mapped[UUID] = mapped_column(ForeignKey("research_jobs.job_id"))


class GmailPilotRow(Base):
    __tablename__ = "gmail_pilot"

    key: Mapped[str] = mapped_column(String(200), primary_key=True)
    payload: Mapped[JsonValue] = mapped_column(JSON, nullable=False)
