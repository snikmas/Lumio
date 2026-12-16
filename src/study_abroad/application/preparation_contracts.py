"""Validated, client-independent programme preparation boundary."""

import re
import unicodedata
from typing import Annotated, Literal, Self, overload
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    StrictBool,
    field_validator,
    model_validator,
)

from study_abroad.application.inspection_assessment import InspectionAssessment
from study_abroad.domain.models import ApplicationDraft, NonEmptyText, SourceMode


class ContractModel(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)


def normalize_intake(value: str) -> str:
    """Accept a year/academic year or a bounded named season, term or admissions round.

    Examples: 2027, 2027/28, September 2027, Fall 2027, Round 2, early admission.
    Vague decisions and prose are not an applicant-confirmed intake.
    """
    value = " ".join(unicodedata.normalize("NFKC", value).split())
    if not 1 <= len(value) <= 100:
        raise ValueError("Supply a bounded year, season, term or admissions round.")
    if re.match(r"academic\s+year\b", value, re.IGNORECASE):
        # Source labels can be retained verbatim and reused after saving. Only
        # an explicit consecutive range establishes an academic year; a lone
        # calendar year, concatenated digits or surrounding prose does not.
        if re.fullmatch(r"\d{4}/\d{4}", intake_identity(value)):
            return value
        raise ValueError("Supply a bounded, consecutive academic-year range.")
    year = r"(?:19|20|21)\d{2}"
    academic_range = rf"{year}(?:(?:\s*[-/]\s*|\s+to\s+)(?:{year}|\d{{2}}))?"
    named = (
        r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|"
        r"aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|"
        r"spring|summer|autumn|fall|winter)"
    )
    patterns = (
        rf"(?:AY\s*)?{academic_range}(?:\s+(?:intake|entry|admission))?",
        rf"(?:{named}\s+{year}|{year}\s+{named})(?:\s+(?:intake|entry|admission))?",
        rf"(?:round|term|semester|trimester)\s+[1-9](?:\s*[-,/]?\s*{year})?",
        rf"(?:early|regular|rolling)\s+(?:admission|admissions|decision|action)(?:\s+{year})?",
        rf"{year}年(?:[1-9]|1[0-2])月(?:入学)?",
        rf"(?:春季|秋季)(?:\s*{year})?|{year}年?(?:春季|秋季)(?:入学)?",
    )
    if not any(re.fullmatch(pattern, value, re.IGNORECASE) for pattern in patterns):
        raise ValueError(
            "Supply a year, named intake or admissions round; choose provisional if undecided."
        )
    return value


@overload
def intake_identity(value: str) -> str: ...


@overload
def intake_identity(value: None) -> None: ...


def intake_identity(value: str | None) -> str | None:
    """Canonical identity for the supported grammar, without changing display text."""
    if value is None:
        return None
    value = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
    value = re.sub(r"^ay\s*(?=\d{4})", "", value)
    value = re.sub(r"(?<=\d)\s+to\s+(?=\d)", "/", value)
    value = re.sub(r"\s*[-/]\s*", "/", value)
    academic = re.fullmatch(
        r"(academic year )?((?:19|20|21)\d{2})/(\d{2}|(?:19|20|21)\d{2})"
        r"(?: (?:intake|entry|admission))?",
        value,
    )
    if academic:
        explicit_label, start, end = academic.groups()
        if len(end) == 2:
            expanded = int(start) // 100 * 100 + int(end)
            end = str(expanded + 100 if expanded < int(start) else expanded)
        if explicit_label and int(end) != int(start) + 1:
            return value
        return start + "/" + end
    numbered = re.fullmatch(r"((?:round|term|semester|trimester) [1-9])\s*[/,]?\s*(\d{4})", value)
    if numbered:
        return " ".join(numbered.groups())
    months = {
        "jan": "january",
        "feb": "february",
        "mar": "march",
        "apr": "april",
        "jun": "june",
        "jul": "july",
        "aug": "august",
        "sep": "september",
        "sept": "september",
        "oct": "october",
        "nov": "november",
        "dec": "december",
    }
    tokens = value.split()
    if (
        tokens
        and tokens[-1] in {"intake", "entry", "admission"}
        and any(t.isdigit() and len(t) == 4 for t in tokens)
    ):
        tokens.pop()
    if len(tokens) == 2:
        if tokens[0].isdigit() and len(tokens[0]) == 4:
            tokens.reverse()
        tokens[0] = months.get(tokens[0], tokens[0])
        return " ".join(tokens)
    return " ".join(tokens)


def intake_evidence_relation(
    source: str | None, requested: str | None
) -> Literal["established", "unestablished", "conflict"]:
    """Distinguish exact scope, a same-year precision gap, and conflicting scope.

    A source's year-only label cannot establish a requested month/term. This
    narrow compatibility rule never merges two different months or years.
    """
    if source is None or requested is None:
        return "unestablished"
    source_id, requested_id = intake_identity(source), intake_identity(requested)
    if source_id == requested_id:
        return "established"
    year_only = r"((?:19|20|21)\d{2})(?: (?:entry|intake|admission))?"
    source_year = re.fullmatch(year_only, source_id)
    requested_year = re.search(r"(?<!\d)((?:19|20|21)\d{2})(?!\d)", requested_id)
    if source_year and requested_year and source_year[1] == requested_year[1]:
        return "established" if re.fullmatch(year_only, requested_id) else "unestablished"
    return "conflict"


class InspectProgrammeRequest(ContractModel):
    source_url: HttpUrl | None = None
    intake: NonEmptyText | None = None
    refresh: StrictBool = False
    allow_provisional: StrictBool = False
    application_id: UUID | None = None

    @field_validator("intake")
    @classmethod
    def valid_intake(cls, value: str | None) -> str | None:
        return normalize_intake(value) if value is not None else None


class InspectionCoverage(ContractModel):
    """Capabilities of this inspection, separate from facts present on its pages."""

    scope: Literal["initial_admission_requirements", "source_review", "draft_validation_only"] = (
        "initial_admission_requirements"
    )
    fees: Literal["not_assessed", "partial", "unknown"] = "not_assessed"
    funding: Literal["not_assessed", "potential", "unknown"] = "not_assessed"
    applicant_eligibility: Literal["not_assessed", "criteria_review_only"] = "not_assessed"
    empty_fields_are_absence_evidence: Literal[False] = False


class PreparationProvenance(ContractModel):
    mode: SourceMode
    reused: StrictBool = False
    requested_intake: NonEmptyText | None = None
    checked_at: AwareDatetime | None = None
    warnings: list[NonEmptyText] = Field(default_factory=list)
    requirements_exhaustive: Literal[False] = False
    validation_limit: NonEmptyText = "Provenance and structure checks do not prove semantic truth."
    coverage: InspectionCoverage | None = None
    assessment: InspectionAssessment | None = None

    @model_validator(mode="after")
    def live_inspection_coverage(self) -> Self:
        # Older retained previews predate this disclosure. Enrich their read
        # projection without rewriting drafts, artifacts or source-stage policy.
        if self.mode == "live" and self.coverage is None:
            self.coverage = InspectionCoverage()
        return self


class PreparationContext(ContractModel):
    application_id: UUID | None = None
    selected_application_id: UUID | None = None
    source_url: HttpUrl
    requested_intake: NonEmptyText | None = None
    source_established_intake: NonEmptyText | None = None
    provisional: StrictBool


class PreparationError(ContractModel):
    code: NonEmptyText
    message: NonEmptyText
    next_action: NonEmptyText | None = None
    previous_evidence_available: StrictBool | None = None
    cached_evidence_stale: StrictBool | None = None


class PreparationPreviewData(ContractModel):
    draft: ApplicationDraft
    provenance: PreparationProvenance
    saved: Literal[False] = False
    context: PreparationContext


class PreparationPreview(ContractModel):
    kind: Literal["preview"] = "preview"
    ok: Literal[True] = True
    data: PreparationPreviewData
    error: None = None


class PreparationClarificationData(ContractModel):
    reason: Literal["missing_scope", "scope_conflict"] = "missing_scope"
    fields: list[Literal["source_url", "intake", "application_id"]] = Field(min_length=1)
    question: NonEmptyText
    application_id: UUID | None = None
    selected_application_id: UUID | None = None


class PreparationClarification(ContractModel):
    kind: Literal["clarification"] = "clarification"
    ok: Literal[False] = False
    data: PreparationClarificationData
    error: PreparationError


class PreparationFailure(ContractModel):
    kind: Literal["failure"] = "failure"
    ok: Literal[False] = False
    data: None = None
    error: PreparationError


PreparationResult = Annotated[
    PreparationPreview | PreparationClarification | PreparationFailure,
    Field(discriminator="kind"),
]
