"""Applicant-confirmed manual profile; documents remain shared originals."""

from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, StringConstraints

from study_abroad.domain.models import DomainModel, Qualification

ProfileText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class ProfileBudget(DomainModel):
    amount: Decimal = Field(gt=0, le=1_000_000_000, max_digits=14, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    period: Literal["year", "month", "total"]


class ProfileFields(DomainModel):
    education: ProfileText = ""
    background: ProfileText = ""
    degree_goal: Qualification | None = None
    subject_goal: ShortText = ""
    destinations: list[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    ] = Field(default_factory=list, max_length=20)
    intake_goal: ShortText = ""
    study_preferences: ProfileText = ""
    budget: ProfileBudget | None = None


class ProfileDocument(DomainModel):
    document_id: UUID
    document_version: int = Field(ge=1, strict=True)


class ManualProfile(DomainModel):
    version: int = Field(default=0, ge=0, strict=True)
    fields: ProfileFields = Field(default_factory=ProfileFields)
    documents: list[ProfileDocument] = Field(default_factory=list)
    confirmed_at: AwareDatetime | None = None


class ApplicationProfileSnapshot(DomainModel):
    profile_version: int = Field(ge=1, strict=True)
    fields: ProfileFields
    documents: list[ProfileDocument]
    applied_at: AwareDatetime
