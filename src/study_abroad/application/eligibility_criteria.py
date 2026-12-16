"""Explicit source constraints and applicant-reported facts for local comparison."""

from decimal import Decimal
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from study_abroad.domain.models import NonEmptyText

CountryCode = Annotated[str, StringConstraints(pattern=r"^[A-Z]{2}$")]
PriorQualification = Literal["secondary", "bachelor", "master", "phd", "other"]


class EligibilityModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


class CategoricalCriterion(EligibilityModel):
    kind: Literal["categorical"] = "categorical"
    field: Literal["nationality", "residency_country", "prior_qualification"]
    accepted_values: list[NonEmptyText] = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def valid_categories(self) -> Self:
        if self.field == "prior_qualification":
            if not set(self.accepted_values) <= {"secondary", "bachelor", "master", "phd", "other"}:
                raise ValueError("Use explicit normalized qualification values.")
        elif any(
            len(value) != 2 or not value.isascii() or not value.isupper() or not value.isalpha()
            for value in self.accepted_values
        ):
            raise ValueError("Country criteria require uppercase two-letter codes.")
        return self


class NumericCriterion(EligibilityModel):
    kind: Literal["numeric"] = "numeric"
    field: Literal["age", "ielts_overall", "toefl_total"]
    minimum: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)
    maximum: Decimal | None = Field(default=None, ge=0, allow_inf_nan=False)

    @model_validator(mode="after")
    def valid_range(self) -> Self:
        if self.minimum is None and self.maximum is None:
            raise ValueError("A numeric criterion requires at least one explicit bound.")
        if self.minimum is not None and self.maximum is not None and self.minimum > self.maximum:
            raise ValueError("The lower bound exceeds the upper bound.")
        return self


EligibilityCriterion = Annotated[
    CategoricalCriterion | NumericCriterion, Field(discriminator="kind")
]


class ApplicantEligibilityFacts(EligibilityModel):
    """Only facts explicitly supplied for this comparison; never loaded from a profile."""

    nationality: CountryCode | None = None
    residency_country: CountryCode | None = None
    prior_qualification: PriorQualification | None = None
    age: int | None = Field(default=None, strict=True, ge=0, le=130)
    ielts_overall: Decimal | None = Field(default=None, ge=0, le=9, allow_inf_nan=False)
    toefl_total: int | None = Field(default=None, strict=True, ge=0, le=120)

    def categorical(self, field: str) -> str | None:
        if field == "nationality":
            return self.nationality
        if field == "residency_country":
            return self.residency_country
        if field == "prior_qualification":
            return self.prior_qualification
        raise ValueError("Unsupported categorical field.")

    def numeric(self, field: str) -> Decimal | None:
        if field == "ielts_overall":
            return self.ielts_overall
        if field == "age":
            return Decimal(self.age) if self.age is not None else None
        if field == "toefl_total":
            return Decimal(self.toefl_total) if self.toefl_total is not None else None
        raise ValueError("Unsupported numeric field.")
