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
    StringConstraints,
    model_validator,
)

NonEmptyText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class Qualification(StrEnum):
    BACHELOR = "bachelor"
    MASTER = "master"
    PHD = "phd"


class SourceMode(StrEnum):
    FIXTURE = "fixture"
    LIVE = "live"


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

    @model_validator(mode="after")
    def validate_evidence_ids(self) -> Self:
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
    period: Literal["academic_year", "once", "programme"]

    @model_validator(mode="after")
    def validate_benefit_amount(self) -> Self:
        if self.money is not None and self.tuition_percent is not None:
            raise ValueError("A benefit cannot have both money and a tuition percentage")
        return self


class ScholarshipOpportunity(SourcedDetail):
    """Candidate funding terms, never an award or a funding application."""

    scholarship_id: UUID = Field(default_factory=uuid4)
    name: NonEmptyText
    qualification: Qualification
    benefits: list[ScholarshipBenefit] = Field(min_length=1)
    conditions: list[NonEmptyText] = Field(min_length=1)
    application_method: NonEmptyText
    consideration_state: Literal["unassessed", "needs_review", "not_applicable"]
    note: NonEmptyText


class ApplicationDraft(DomainModel):
    draft_id: UUID = Field(default_factory=uuid4)
    created_at: AwareDatetime = Field(default_factory=lambda: datetime.now(UTC))
    target: ProgrammeTarget
    requirements: list[Requirement] = Field(default_factory=list)
    evidence: list[SourceEvidence] = Field(default_factory=list)
    fees: list[FeeEstimate] = Field(default_factory=list)
    scholarships: list[ScholarshipOpportunity] = Field(default_factory=list)
    preparation_state: PreparationState
    next_action: NextAction

    @model_validator(mode="after")
    def validate_preparation(self) -> Self:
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
        return self
