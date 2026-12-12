"""Validated preparation data, independent of storage and agent frameworks.

These initial models can gain, lose, or change fields as behavior develops.
Changes to persisted fields require an Alembic migration and compatibility review.
An allocated UUID identifies an object; it does not prove that it has been saved.
"""

from datetime import UTC, datetime
from decimal import Decimal
from enum import StrEnum
from typing import Annotated, Literal, Self
from uuid import UUID, uuid4

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    SerializerFunctionWrapHandler,
    StringConstraints,
    model_serializer,
    model_validator,
)

from study_abroad.domain.json_data import ModelData

NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Qualification(StrEnum):
    BACHELOR = "bachelor"
    MASTER = "master"
    PHD = "phd"


class SourceMode(StrEnum):
    FIXTURE = "fixture"
    LIVE = "live"
    # Operator-entered source text; the review record carries any human signoff.
    MANUAL = "manual"


class EvidenceState(StrEnum):
    SUPPORTED = "supported"
    UNCERTAIN = "uncertain"
    CONFLICTING = "conflicting"
    UNAVAILABLE = "unavailable"


class ActionOwner(StrEnum):
    APPLICANT = "applicant"
    AGENT = "agent"
    THIRD_PARTY = "third_party"


class PreparationState(StrEnum):
    NEEDS_TARGET_CLARIFICATION = "needs_target_clarification"
    NEEDS_EVIDENCE_REVIEW = "needs_evidence_review"
    INITIAL_REQUIREMENTS_AVAILABLE = "initial_requirements_available"


class DomainModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class ProgrammeTarget(DomainModel):
    target_id: UUID = Field(default_factory=uuid4)
    institution: NonEmptyText | None = None
    programme: NonEmptyText | None = None
    major: NonEmptyText | None = None
    qualification: Qualification | None = None
    intake: NonEmptyText | None = None
    candidate_url: HttpUrl
    country: NonEmptyText | None = None
    campus: NonEmptyText | None = None
    study_mode: NonEmptyText | None = None
    official_programme_id: NonEmptyText | None = None

    @property
    def has_core_identity(self) -> bool:
        """Core fields are present; route-specific ambiguity may still need review."""
        return all((self.institution, self.programme, self.qualification, self.intake))


class SourceEvidence(DomainModel):
    evidence_id: UUID = Field(default_factory=uuid4)
    url: HttpUrl
    excerpt: NonEmptyText
    checked_at: AwareDatetime
    applicable_scope: NonEmptyText
    source_version: NonEmptyText
    mode: SourceMode


class Requirement(DomainModel):
    requirement_id: UUID = Field(default_factory=uuid4)
    text: NonEmptyText
    evidence_ids: list[UUID] = Field(default_factory=list)
    applicable_scope: NonEmptyText
    evidence_state: EvidenceState
    fulfilment: Literal["unassessed", "fact", "document", "human"] = "unassessed"
    document_kind: (
        Literal["transcript", "language_test", "identity", "statement", "cv", "other"] | None
    ) = None

    @model_validator(mode="after")
    def validate_evidence_ids(self) -> Self:
        if self.fulfilment == "document" and self.document_kind is None:
            raise ValueError("A document requirement needs a sourced document kind")
        if len(self.evidence_ids) != len(set(self.evidence_ids)):
            raise ValueError("Requirement evidence references must be unique")
        if self.evidence_state == EvidenceState.SUPPORTED and not self.evidence_ids:
            raise ValueError("A supported requirement needs supporting evidence")
        return self


class NextAction(DomainModel):
    action_id: UUID = Field(default_factory=uuid4)
    description: NonEmptyText
    owner: ActionOwner
    reason: NonEmptyText
    blocker: NonEmptyText | None = None


class Money(DomainModel):
    """Original source money; converted display estimates belong elsewhere."""

    amount: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    currency: Annotated[str, StringConstraints(pattern=r"^[A-Z]{3}$")]


class SourcedDetail(DomainModel):
    applicable_scope: NonEmptyText
    evidence_ids: list[UUID] = Field(default_factory=list)
    evidence_state: EvidenceState

    @model_validator(mode="after")
    def validate_support(self) -> Self:
        if len(self.evidence_ids) != len(set(self.evidence_ids)):
            raise ValueError("Evidence references must be unique")
        if self.evidence_state == EvidenceState.SUPPORTED and not self.evidence_ids:
            raise ValueError("A supported detail needs supporting evidence")
        return self


class FeeEstimate(SourcedDetail):
    """One scoped fee, including an explicit unknown or historical estimate."""

    fee_id: UUID = Field(default_factory=uuid4)
    description: NonEmptyText
    money: Money
    period: Literal["academic_year", "semester", "subject", "once"]
    academic_year: NonEmptyText | None = None
    student_category: NonEmptyText
    fee_category: NonEmptyText | None = None
    note: NonEmptyText

    @model_validator(mode="after")
    def validate_known_fee(self) -> Self:
        if self.money.amount is None and self.evidence_state == EvidenceState.SUPPORTED:
            raise ValueError("An unknown fee cannot be supported")
        return self


class ScholarshipBenefit(DomainModel):
    description: NonEmptyText
    money: Money | None = None
    tuition_percent: Decimal | None = Field(default=None, gt=0, le=100, allow_inf_nan=False)
    period: Literal["academic_year", "once", "programme"] | None

    @model_validator(mode="after")
    def validate_benefit_amount(self) -> Self:
        if self.money is not None and self.tuition_percent is not None:
            raise ValueError("A benefit cannot have both money and a tuition percentage")
        return self


class FundingRestriction(DomainModel):
    """An explicit official rule; its phase cannot be inferred from prose."""

    award_key: NonEmptyText
    intake: NonEmptyText
    applicant_category: NonEmptyText
    action: Literal["applying", "accepting", "holding"]
    scope: Literal["single_university", "all_awards"]
    text: NonEmptyText
    evidence_ids: list[UUID] = Field(min_length=1)


class FundingDependency(DomainModel):
    consideration: Literal["automatic", "separate_application", "unknown"] = "unknown"
    portal_url: HttpUrl | None = None
    account: NonEmptyText | None = None
    required_application_number: NonEmptyText | None = None
    prerequisite: NonEmptyText | None = None
    deadline_text: NonEmptyText | None = None
    evidence_ids: list[UUID] = Field(min_length=1)


class ScholarshipOpportunity(SourcedDetail):
    """Candidate funding terms, never an award or a funding application."""

    scholarship_id: UUID = Field(default_factory=uuid4)
    name: NonEmptyText
    # Scheme summaries may cover several degree levels; do not invent a single one.
    qualification: Qualification | None
    benefits: list[ScholarshipBenefit] = Field(min_length=1)
    conditions: list[NonEmptyText] = Field(min_length=1)
    application_method: NonEmptyText
    application_url: HttpUrl | None = None
    award_key: NonEmptyText | None = None
    applicant_category: NonEmptyText | None = None
    funding_restrictions: list[FundingRestriction] = Field(default_factory=list)
    dependency: FundingDependency | None = None
    consideration_state: Literal["unassessed", "needs_review", "not_applicable", "applicable"]
    note: NonEmptyText

    @model_serializer(mode="wrap")
    def funding_compatibility_fields(self, handler: SerializerFunctionWrapHandler) -> ModelData:
        fields: ModelData = handler(self)
        for key in ("award_key", "applicant_category", "dependency", "funding_restrictions"):
            if fields.get(key) in (None, []):
                fields.pop(key, None)
        return fields


class ApplicationDraft(DomainModel):
    draft_id: UUID = Field(default_factory=uuid4)
    created_at: AwareDatetime = Field(default_factory=lambda: datetime.now(UTC))
    target: ProgrammeTarget
    requirements: list[Requirement] = Field(default_factory=list)
    evidence: list[SourceEvidence] = Field(default_factory=list)
    source_gaps: list[NonEmptyText] = Field(default_factory=list)
    fees: list[FeeEstimate] = Field(default_factory=list)
    scholarships: list[ScholarshipOpportunity] = Field(default_factory=list)
    requirements_complete: bool = False
    application_kind: Literal["admission", "scholarship"] = "admission"
    scholarship_target_id: UUID | None = None
    preparation_state: PreparationState
    next_action: NextAction

    @model_validator(mode="after")
    def validate_preparation(self) -> Self:
        if self.application_kind == "scholarship":
            if self.scholarship_target_id not in {s.scholarship_id for s in self.scholarships}:
                raise ValueError("A scholarship application needs its selected award record")
        elif self.scholarship_target_id is not None:
            raise ValueError("An admission draft cannot select a scholarship application target")
        evidence_ids = [item.evidence_id for item in self.evidence]
        requirement_ids = [item.requirement_id for item in self.requirements]
        if len(evidence_ids) != len(set(evidence_ids)):
            raise ValueError("Draft evidence IDs must be unique")
        if len(requirement_ids) != len(set(requirement_ids)):
            raise ValueError("Draft requirement IDs must be unique")
        known_evidence = set(evidence_ids)
        for requirement in self.requirements:
            if not set(requirement.evidence_ids) <= known_evidence:
                raise ValueError("Requirement references evidence outside this draft")
        for label, details in (("Fee", self.fees), ("Scholarship", self.scholarships)):
            ids = [
                item.fee_id if isinstance(item, FeeEstimate) else item.scholarship_id
                for item in details
            ]
            if len(ids) != len(set(ids)):
                raise ValueError(f"{label} IDs must be unique")
            for detail in details:
                if not set(detail.evidence_ids) <= known_evidence:
                    raise ValueError(f"{label} references evidence outside this draft")
        if self.preparation_state == PreparationState.INITIAL_REQUIREMENTS_AVAILABLE:
            if not self.target.has_core_identity:
                raise ValueError("Incomplete target identity requires clarification")
            if not self.requirements or any(
                item.evidence_state != EvidenceState.SUPPORTED for item in self.requirements
            ):
                raise ValueError("Initial requirements need supported evidence")
        for award in self.scholarships:
            references = [key for rule in award.funding_restrictions for key in rule.evidence_ids]
            if award.dependency:
                references.extend(award.dependency.evidence_ids)
            if not set(references) <= known_evidence:
                raise ValueError("Funding rules and dependencies require evidence in this draft")
        return self


class Application(DomainModel):
    """Durable preparation record, distinct from a draft or submission package."""

    application_id: UUID = Field(default_factory=uuid4)
    version: int = Field(default=1, ge=1, strict=True)
    created_at: AwareDatetime = Field(default_factory=lambda: datetime.now(UTC))
    updated_at: AwareDatetime = Field(default_factory=lambda: datetime.now(UTC))
    draft: ApplicationDraft

    @model_validator(mode="after")
    def validate_timestamps(self) -> Self:
        if self.updated_at < self.created_at:
            raise ValueError("Application update time cannot precede creation")
        return self


class ApplicationStatus(DomainModel):
    """Derived view of a saved record, not an applicant-readiness assessment."""

    application_id: UUID
    version: int
    target: ProgrammeTarget
    preparation_state: PreparationState
    progress: NonEmptyText
    blockers: list[NonEmptyText]
    unknowns: list[NonEmptyText]
    next_action: NextAction
    source_modes: list[SourceMode]
