"""Typed catalogue, preparation and immutable review records."""

from datetime import UTC, date, datetime
from typing import Literal, Self
from uuid import UUID, uuid4

from pydantic import AwareDatetime, Field, model_validator

from study_abroad.domain.discovery import CatalogueDetails
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import (
    ApplicationDraft,
    ApplicationStatus,
    DomainModel,
    FeeEstimate,
    Money,
    NonEmptyText,
    ProgrammeTarget,
    Qualification,
    Requirement,
    ScholarshipOpportunity,
    SourceEvidence,
)
from study_abroad.domain.profile import ApplicationProfileSnapshot
from study_abroad.domain.public_link import PublicSourceLink


def utcnow() -> datetime:
    return datetime.now(UTC)


class SearchFilters(DomainModel):
    country: NonEmptyText | None = None
    subject: NonEmptyText | None = None
    qualification: Qualification | None = None
    intake: NonEmptyText | None = None
    budget: Money | None = None
    funding: Literal["required", "preferred", "not_sought", "undecided"] = "undecided"


class Opportunity(DomainModel):
    opportunity_id: UUID
    # Independent public awards have a provider, not a synthetic university.
    university_id: UUID | None
    kind: Literal["programme", "scholarship"]
    name: NonEmptyText
    name_en: NonEmptyText | None = None
    name_zh: NonEmptyText | None = None
    # Binds persisted labels to the exact original, source URL and opportunity ID.
    name_translation_reference: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    target: ProgrammeTarget
    fees: list[FeeEstimate]
    scholarship: ScholarshipOpportunity | None = None
    evidence: list[SourceEvidence]
    unknowns: list[str]
    mode: Literal["fixture", "maintained"] = "fixture"
    # Additive bookmark JSON fields; old fixture snapshots retain their defaults.
    catalogue: CatalogueDetails | None = None
    bookmark_note: str = Field(default="", max_length=5000)
    bookmark_saved_at: AwareDatetime | None = None
    bookmark_revision: int = Field(default=0, ge=0)
    bookmark_watched: bool = False


class UniversityBookmark(DomainModel):
    university_id: UUID
    saved_at: datetime


class BookmarkRemoval(DomainModel):
    snapshot: Opportunity
    undo_id: UUID
    expires_at: AwareDatetime


class University(DomainModel):
    university_id: UUID
    name: NonEmptyText
    country: str | None
    programme_ids: list[UUID]
    evidence: list[SourceEvidence]
    unknowns: list[str]


class RequirementsView(DomainModel):
    opportunity_id: UUID
    intake: str | None
    requirements: list[Requirement]
    evidence: list[SourceEvidence]
    complete: bool = False
    unknowns: list[str]


class Comparison(DomainModel):
    opportunities: list[Opportunity]
    notes: list[str]


class Document(DomainModel):
    uploaded_at: AwareDatetime | None = Field(default=None, exclude_if=lambda value: value is None)
    document_id: UUID = Field(default_factory=uuid4)
    version: int = Field(default=1, ge=1, strict=True)
    filename: NonEmptyText
    relative_path: NonEmptyText
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    size: int = Field(gt=0, le=20 * 1024 * 1024)
    kind: Literal["transcript", "language_test", "identity", "statement", "cv", "other"]
    mode: Literal["fixture", "local"]
    display_name: NonEmptyText | None = Field(default=None, max_length=200)
    metadata_version: int = Field(default=1, ge=1, strict=True)
    draft_id: UUID | None = None
    draft_version: int | None = Field(default=None, ge=1, strict=True)
    format: Literal["docx", "pdf", "txt"] | None = None
    renderer_edition: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9._-]{0,63}$")

    @model_validator(mode="after")
    def linked_export(self) -> Self:
        fields = (self.draft_id, self.draft_version, self.format, self.renderer_edition)
        if any(value is not None for value in fields) and (
            None in fields or self.version != 1 or self.kind != "statement" or self.mode != "local"
        ):
            raise ValueError("A generated document needs its saved revision, format and renderer.")
        return self


class FactConfirmation(DomainModel):
    key: NonEmptyText
    value: NonEmptyText
    applicant_confirmed: Literal[True]
    document_id: UUID | None = None
    replace_existing: bool = False


class ConfirmedFact(DomainModel):
    key: NonEmptyText
    value: NonEmptyText
    version: int = Field(ge=1)
    confirmed_at: AwareDatetime
    document_id: UUID | None = None


class RequirementConfirmation(DomainModel):
    requirement_id: UUID
    fact_keys: list[NonEmptyText] = Field(default_factory=list)
    document_ids: list[UUID] = Field(default_factory=list)
    applicant_confirmed_suitable: Literal[True]

    @model_validator(mode="after")
    def needs_support(self) -> Self:
        if not self.fact_keys and not self.document_ids:
            raise ValueError("A requirement confirmation needs facts or document references")
        return self


class Confirmations(DomainModel):
    facts: list[FactConfirmation] = Field(default_factory=list)
    requirements: list[RequirementConfirmation] = Field(default_factory=list)

    @model_validator(mode="after")
    def unique_keys(self) -> Self:
        if len({f.key for f in self.facts}) != len(self.facts):
            raise ValueError("Fact keys must be unique within a confirmation")
        if len({r.requirement_id for r in self.requirements}) != len(self.requirements):
            raise ValueError("Requirement confirmations must be unique")
        return self


class AdministrativeAnswer(DomainModel):
    field: NonEmptyText
    value: NonEmptyText
    fact_key: NonEmptyText
    fact_version: int = Field(ge=1)


class RecordedLifecycleText(DomainModel):
    text: NonEmptyText
    recorded_at: AwareDatetime


AwardPhase = Literal["unknown", "inactive", "applying", "accepting", "holding"]


InterimKind = Literal["waitlist", "interview", "conditional_offer"]


class InterimEvent(DomainModel):
    event_id: UUID
    kind: InterimKind
    note: NonEmptyText | None = None
    recorded_at: AwareDatetime
    follow_up_at: date | None = None
    followed_up_at: AwareDatetime | None = None


class ApplicationLifecycle(DomainModel):
    interim_events: list[InterimEvent] = Field(default_factory=list)
    applicant_reported_at: AwareDatetime | None = None
    submission_unknown_at: AwareDatetime | None = None
    award_phase: AwardPhase = "unknown"
    award_phase_recorded_at: AwareDatetime | None = None
    institution_receipt: RecordedLifecycleText | None = None
    follow_up_at: date | None = None
    result: RecordedLifecycleText | None = None
    document_request: RecordedLifecycleText | None = None


class JourneySubmission(DomainModel):
    state: Literal[
        "simulated_success",
        "failed",
        "outcome_unknown",
        "human_handoff",
        "applicant_reported",
        "institution_acknowledged",
    ]
    provenance: Literal["fixture", "applicant_report", "institution_receipt_entered_by_applicant"]
    receipt: str | None = None
    recorded_at: AwareDatetime


class ApplicationJourneyStatus(DomainModel):
    interim_events: list[InterimEvent] = Field(default_factory=list)
    general_follow_up_at: date | None = None
    stage: Literal["choose", "prepare", "submit", "waiting", "result"]
    closed: bool
    applicant_reported: bool
    submission: JourneySubmission | None
    follow_up_at: date | None
    result: RecordedLifecycleText | None
    document_request: RecordedLifecycleText | None = None
    award_phase: AwardPhase = "unknown"
    award_phase_recorded_at: AwareDatetime | None = None


class PreparationRecord(DomainModel):
    application_id: UUID
    document_ids: list[UUID] = Field(default_factory=list)
    facts: dict[str, ConfirmedFact] = Field(default_factory=dict)
    confirmations: dict[str, RequirementConfirmation] = Field(default_factory=dict)
    answers: list[AdministrativeAnswer] = Field(default_factory=list)
    conflicts: dict[str, list[str]] = Field(default_factory=dict)
    reviewed_funding_rule_tokens: list[str] = Field(default_factory=list)
    history: list[JsonObject] = Field(default_factory=list)
    profile_snapshot: ApplicationProfileSnapshot | None = None
    # Additive JSON fields: pre-existing workflow records use these defaults.
    paused: bool = False
    pause_reason: NonEmptyText | None = None
    preparation_started: bool = False
    last_refresh_attempt_at: AwareDatetime | None = None
    last_refresh_succeeded_at: AwareDatetime | None = None
    refresh_error: NonEmptyText | None = None
    deadline: AwareDatetime | None = None
    deadline_timezone: NonEmptyText | None = None
    deadline_evidence_id: UUID | None = None
    deadline_link: PublicSourceLink | None = None
    deadline_recorded_only: bool = False
    deadline_needs_review: bool = False
    archived: bool = False
    lifecycle: ApplicationLifecycle = Field(default_factory=ApplicationLifecycle)

    @property
    def confirmed_deadline(self) -> datetime | None:
        if self.deadline_recorded_only or self.deadline_link or self.deadline_needs_review:
            return None
        return self.deadline


class TargetMatch(DomainModel):
    application_id: UUID
    target: ProgrammeTarget
    match: Literal["exact", "possible"]


class TargetResolution(DomainModel):
    resolution_id: UUID = Field(default_factory=uuid4)
    created_at: AwareDatetime
    actor: NonEmptyText = "local-applicant"
    draft: ApplicationDraft
    originating_application_id: UUID | None = None
    matches: list[TargetMatch] = Field(default_factory=list)
    state: Literal["pending", "resolved"] = "pending"
    question: NonEmptyText
    choice: Literal["create", "resume", "correct_provisional", "different_target"] | None = None
    application_id: UUID | None = None


class TargetClarifications(DomainModel):
    application_id: UUID
    missing_fields: list[str]
    questions: list[str]
    pending_choices: list[TargetResolution]


class WorkflowStatus(ApplicationStatus):
    journey: ApplicationJourneyStatus | None = None
    paused: bool = False
    pause_reason: str | None = None
    sources: list[SourceEvidence] = Field(default_factory=list)
    changes: list[JsonObject] = Field(default_factory=list)
    pending_target_choices: list[TargetResolution] = Field(default_factory=list)
    last_refresh_attempt_at: AwareDatetime | None = None
    last_refresh_succeeded_at: AwareDatetime | None = None
    refresh_error: str | None = None
    deadline: AwareDatetime | None = None


class Readiness(DomainModel):
    application_id: UUID
    application_version: int
    ready_for_review: bool
    ready_for_live_submission: Literal[False] = False
    blockers: list[str]
    unknowns: list[str]
    verification: Literal["applicant_confirmed", "unassessed"]


class ReviewPackage(DomainModel):
    package_id: UUID = Field(default_factory=uuid4)
    package_version: int = Field(ge=1)
    application_id: UUID
    application_version: int
    created_at: AwareDatetime
    destination: NonEmptyText
    route: Literal["fixture", "human_handoff"]
    draft: ApplicationDraft
    documents: list[Document]
    facts: list[ConfirmedFact]
    answers: list[AdministrativeAnswer]
    readiness: Readiness
    human_steps: list[str]
    deadline: AwareDatetime | None = None
    digest: str = Field(default="", pattern=r"^(|[a-f0-9]{64})$")


class Approval(DomainModel):
    approval_id: UUID = Field(default_factory=uuid4)
    package_id: UUID
    package_version: int
    package_digest: NonEmptyText
    application_version: int
    actor: NonEmptyText
    created_at: AwareDatetime
    expires_at: AwareDatetime
    consumed_at: AwareDatetime | None = None
    revoked_at: AwareDatetime | None = None


class Submission(DomainModel):
    submission_id: UUID = Field(default_factory=uuid4)
    # Application-specific dispatch order. Legacy records without it read as 0
    # until the additive migration backfills their insertion order.
    attempt: int = Field(default=0, ge=0)
    application_id: UUID
    package_id: UUID
    application_version: int
    approval_id: UUID
    created_at: AwareDatetime
    state: Literal["dispatching", "simulated_success", "failed", "outcome_unknown", "human_handoff"]
    mode: Literal["fixture"] = "fixture"
    receipt: str | None = None
    detail: NonEmptyText


class SubmissionHandoff(DomainModel):
    application_id: UUID
    destination: NonEmptyText
    documents: list[Document]
    answers: list[AdministrativeAnswer]
    steps: list[str]
    return_instructions: NonEmptyText
    verified_submitted: Literal[False] = False


class SubmissionStatus(DomainModel):
    application_id: UUID
    submissions: list[Submission]
    state: Literal[
        "not_submitted",
        "simulated_success",
        "failed",
        "outcome_unknown",
        "human_handoff",
        "applicant_reported",
        "institution_acknowledged",
    ]
    verified_live_submission: Literal[False] = False
