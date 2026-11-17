"""Maintained public catalogue metadata, separate from applicant eligibility."""

from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field

from study_abroad.domain.models import DomainModel, FeeEstimate, NonEmptyText, Requirement

FundingState = Literal[
    "unknown", "information_available", "partial_tuition", "full_tuition", "tuition_and_living"
]


class CatalogueDetails(DomainModel):
    subject: NonEmptyText
    checked_at: AwareDatetime
    funding_state: FundingState = "unknown"
    funding_ids: list[UUID] = Field(default_factory=list)
    scope: Literal["programme", "university", "independent", "multi_university"]
    programme_ids: list[UUID] = Field(default_factory=list)
    costs: list[FeeEstimate] = Field(default_factory=list)
    requirements: list[Requirement] = Field(default_factory=list)
    application_method: NonEmptyText
    deadline: str | None = None
    coverage_note: NonEmptyText
    submission_supported: Literal[False] = False
