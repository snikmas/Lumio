"""Applicant-confirmed manual profile; documents remain shared originals."""

from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AwareDatetime,
    Field,
    StringConstraints,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)

from study_abroad.domain.models import DomainModel, Qualification

ProfileText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
DestinationText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
IntakeYear = Annotated[int, Field(strict=True, ge=1900, le=2199)]
MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)

STRUCTURED_FIELDS = frozenset(
    {"school", "prior_major", "intended_subject", "destination_choices", "intake_choice"}
)


class ProfileSelection(DomainModel):
    kind: Literal["reference", "custom"]
    entity_id: Label | None = None
    label: Label

    @model_validator(mode="after")
    def selection_shape(self):
        if (self.kind == "reference") != (self.entity_id is not None):
            raise ValueError("Only a reference selection requires an entity ID.")
        return self


class DestinationChoice(DomainModel):
    code: DestinationText
    label: DestinationText


class IntakeChoice(DomainModel):
    kind: Literal["undecided", "year", "term", "month", "academic_year"]
    year: IntakeYear | None = None
    term: Literal["spring", "summer", "autumn", "winter"] | None = None
    month: int | None = Field(default=None, strict=True, ge=1, le=12)
    end_year: IntakeYear | None = None

    @model_validator(mode="after")
    def intake_shape(self):
        required = {
            "undecided": set(),
            "year": {"year"},
            "term": {"year", "term"},
            "month": {"year", "month"},
            "academic_year": {"year", "end_year"},
        }[self.kind]
        supplied = {
            key for key in ("year", "term", "month", "end_year") if getattr(self, key) is not None
        }
        if supplied != required:
            raise ValueError(f"Supply only the fields required for the {self.kind} intake.")
        if self.end_year is not None and self.end_year != self.year + 1:
            raise ValueError("An academic year must end in the following calendar year.")
        return self

    def label(self):
        if self.kind == "undecided":
            return ""
        if self.kind == "term":
            return f"{self.term.capitalize()} {self.year}"
        if self.kind == "month":
            return f"{MONTH_NAMES[self.month - 1]} {self.year}"
        if self.kind == "academic_year":
            return f"{self.year}/{self.end_year}"
        return str(self.year)


class ProfileBudget(DomainModel):
    amount: Decimal = Field(gt=0, le=1_000_000_000, max_digits=14, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    period: Literal["year", "month", "total"]


class ProfileFields(DomainModel):
    education: ProfileText = ""
    school: ProfileSelection | None = None
    prior_major: ProfileSelection | None = None
    background: ProfileText = ""
    degree_goal: Qualification | None = None
    subject_goal: ShortText = ""
    intended_subject: ProfileSelection | None = None
    destinations: list[DestinationText] = Field(default_factory=list, max_length=20)
    destination_choices: list[DestinationChoice] | None = Field(default=None, max_length=20)
    intake_goal: ShortText = ""
    intake_choice: IntakeChoice | None = None
    study_preferences: ProfileText = ""
    budget: ProfileBudget | None = None

    @field_validator("destination_choices")
    @classmethod
    def unique_destination_codes(cls, choices):
        if choices is not None and len({choice.code.casefold() for choice in choices}) != len(
            choices
        ):
            raise ValueError("Each destination code may appear only once.")
        return choices

    @field_serializer(
        "school", "prior_major", "intended_subject", "intake_choice", when_used="json-unless-none"
    )
    def serialize_selection(self, value):
        return value.model_dump(mode="json", exclude_none=True)

    @model_serializer(mode="wrap")
    def serialize_fields(self, handler):
        fields = handler(self)
        # Keep legacy save fingerprints stable and distinguish omission from clearing a choice.
        for key in STRUCTURED_FIELDS - self.model_fields_set:
            fields.pop(key, None)
        return fields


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
