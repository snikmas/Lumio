"""Applicant-confirmed manual profile; documents remain shared originals."""

import re
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import (
    AwareDatetime,
    Field,
    SerializerFunctionWrapHandler,
    StringConstraints,
    field_serializer,
    field_validator,
    model_serializer,
    model_validator,
)

from study_abroad.domain.json_data import JsonObject, ModelData, json_object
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

RECORD_FIELDS = frozenset(
    {"education_records", "test_scores", "languages", "experiences", "referees"}
)

STRUCTURED_FIELDS = RECORD_FIELDS | frozenset(
    {"school", "prior_major", "intended_subject", "destination_choices", "intake_choice"}
)


class ProfileSelection(DomainModel):
    kind: Literal["reference", "custom"]
    entity_id: Label | None = None
    label: Label

    @model_validator(mode="after")
    def selection_shape(self) -> Self:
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
    def intake_shape(self) -> Self:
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
        if self.end_year is not None and self.year is not None and self.end_year != self.year + 1:
            raise ValueError("An academic year must end in the following calendar year.")
        return self

    def label(self) -> str:
        if self.kind == "undecided":
            return ""
        if self.kind == "term":
            assert self.term is not None
            return f"{self.term.capitalize()} {self.year}"
        if self.kind == "month":
            assert self.month is not None
            return f"{MONTH_NAMES[self.month - 1]} {self.year}"
        if self.kind == "academic_year":
            return f"{self.year}/{self.end_year}"
        return str(self.year)


class ProfileBudget(DomainModel):
    amount: Decimal = Field(gt=0, le=1_000_000_000, max_digits=14, decimal_places=2)
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    period: Literal["year", "month", "total"]


class ProfileRecord(DomainModel):
    id: UUID
    source_document_id: UUID | None = None
    source_document_version: int | None = Field(default=None, strict=True, ge=1)

    @model_validator(mode="after")
    def source_pair(self) -> Self:
        if (self.source_document_id is None) != (self.source_document_version is None):
            raise ValueError("A source requires both a linked document ID and its version.")
        return self


class EducationRecord(ProfileRecord):
    institution: Label
    degree: Label
    dates: ShortText = ""
    grade_scale: ShortText = ""
    relevant_modules: ProfileText = ""


class TestScoreRecord(ProfileRecord):
    test_type: Literal["IELTS", "TOEFL_iBT", "GRE", "custom"]
    test_name: ShortText = ""
    overall: Decimal | None = Field(default=None, ge=0, le=1_000_000, allow_inf_nan=False)
    component_scores: dict[Label, Decimal] = Field(default_factory=dict, max_length=10)
    test_date: date | None = None
    scale: ShortText = ""

    @field_validator("overall", "component_scores", mode="before")
    @classmethod
    def reject_boolean_scores(cls, value: object) -> object:
        if isinstance(value, bool) or (
            isinstance(value, dict) and any(isinstance(v, bool) for v in value.values())
        ):
            raise ValueError("Enter numeric scores, not boolean values.")
        return value

    @model_validator(mode="after")
    def score_scale(self) -> Self:
        if self.overall is None and not self.component_scores:
            raise ValueError("Enter an overall or component score.")
        if self.test_type == "custom":
            if not self.test_name or not self.scale:
                raise ValueError("A custom test requires its name and original scoring scale.")
            if any(
                not value.is_finite() or value < 0 or value > 1_000_000
                for value in self.component_scores.values()
            ):
                raise ValueError(
                    "Custom component scores must be finite and between 0 and 1000000."
                )
            return self
        ranges = {
            "IELTS": {
                key: (0, 9, Decimal("0.5"))
                for key in ("listening", "reading", "writing", "speaking")
            },
            "TOEFL_iBT": {
                key: (0, 30, Decimal(1)) for key in ("listening", "reading", "writing", "speaking")
            },
            "GRE": {
                "quantitative": (130, 170, Decimal(1)),
                "verbal": (130, 170, Decimal(1)),
                "analytical_writing": (0, 6, Decimal("0.5")),
            },
        }[self.test_type]
        if not self.component_scores.keys() <= ranges.keys():
            raise ValueError("Choose component names from the selected test scale.")
        scores = [(value, ranges[key]) for key, value in self.component_scores.items()]
        if self.overall is not None:
            if self.test_type == "GRE":
                raise ValueError(
                    "Record GRE Quantitative, Verbal and Analytical Writing separately."
                )
            scores.append(
                (
                    self.overall,
                    (0, 9, Decimal("0.5")) if self.test_type == "IELTS" else (0, 120, Decimal(1)),
                )
            )
        for value, (minimum, maximum, step) in scores:
            if not value.is_finite() or value < minimum or value > maximum or value % step:
                raise ValueError("A score is outside the selected test scale or step.")
        return self


class LanguageRecord(ProfileRecord):
    language: Label
    assessment: Literal["self_assessed", "certified"]
    level: Literal["A1", "A2", "B1", "B2", "C1", "C2", "native", "other"]
    level_note: ShortText = ""
    certification: ShortText = ""

    @model_validator(mode="after")
    def explicit_assessment(self) -> Self:
        if self.level == "other" and not self.level_note:
            raise ValueError("Describe the language level when choosing other.")
        if self.assessment == "certified" and not self.certification:
            raise ValueError("Name the certificate for a certified language level.")
        if self.assessment == "self_assessed" and self.certification:
            raise ValueError("Self-assessed levels must not claim certification.")
        return self


class ExperienceRecord(ProfileRecord):
    role: Label
    organisation: ShortText = ""
    dates: ShortText = ""
    contribution: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)
    ]
    outcome: ProfileText = ""
    evidence: ProfileText = ""


class RefereeRecord(ProfileRecord):
    name: Label
    relationship: Label
    email: Annotated[str, StringConstraints(strip_whitespace=True, max_length=254)] = ""
    application_note: ProfileText = ""

    @field_validator("email")
    @classmethod
    def valid_email(cls, value: str) -> str:
        if value and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
            raise ValueError("Enter a valid email address.")
        return value


class ProfileFields(DomainModel):
    education_records: list[EducationRecord] = Field(default_factory=list, max_length=30)
    test_scores: list[TestScoreRecord] = Field(default_factory=list, max_length=30)
    languages: list[LanguageRecord] = Field(default_factory=list, max_length=30)
    experiences: list[ExperienceRecord] = Field(default_factory=list, max_length=30)
    referees: list[RefereeRecord] = Field(default_factory=list, max_length=30)

    @model_validator(mode="after")
    def unique_record_ids(self) -> Self:
        ids = [record.id for key in RECORD_FIELDS for record in getattr(self, key)]
        if len(ids) != len(set(ids)):
            raise ValueError("Each profile record must have a unique ID.")
        return self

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
    def unique_destination_codes(
        cls, choices: list[DestinationChoice] | None
    ) -> list[DestinationChoice] | None:
        if choices is not None and len({choice.code.casefold() for choice in choices}) != len(
            choices
        ):
            raise ValueError("Each destination code may appear only once.")
        return choices

    @field_serializer(
        "school", "prior_major", "intended_subject", "intake_choice", when_used="json-unless-none"
    )
    def serialize_selection(self, value: ProfileSelection | IntakeChoice) -> JsonObject:
        return json_object(value.model_dump(mode="json", exclude_none=True))

    @model_serializer(mode="wrap")
    def serialize_fields(self, handler: SerializerFunctionWrapHandler) -> ModelData:
        fields: ModelData = handler(self)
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
