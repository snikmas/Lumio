"""A selected programme and award snapshot. Personal estimates and notes are opt-in."""

from datetime import date
from decimal import Decimal
from hashlib import sha256
from json import dumps
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    TypeAdapter,
    model_validator,
)
from pydantic.alias_generators import to_camel


def _calendar_date(value: str) -> str:
    if value and date.fromisoformat(value).isoformat() != value:
        raise ValueError("Use a calendar date.")
    return value


type CalendarDate = Annotated[str, Field(max_length=10), AfterValidator(_calendar_date)]
type Name = Annotated[str, Field(min_length=1, max_length=1000, pattern=r"\S")]
type Label = Annotated[str, Field(max_length=500)]
type Amount = Annotated[str, Field(pattern=r"^(?:[0-9]{1,10}(?:\.[0-9]{1,2})?)?$")]
type Currency = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]


class _Snapshot(BaseModel):
    model_config = ConfigDict(
        extra="forbid",
        strict=True,
        hide_input_in_errors=True,
        alias_generator=to_camel,
        serialize_by_alias=True,
    )


def _public_source(value: str) -> str:
    parsed = urlsplit(value)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or "\\" in value
        or any(char.isspace() or ord(char) < 32 for char in value)
    ):
        raise ValueError("Use an HTTPS source without credentials.")
    _ = parsed.port
    return value


type SourceURL = Annotated[str, Field(max_length=4096), AfterValidator(_public_source)]


class ClosingClock(_Snapshot):
    time: str | None = Field(
        pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9](?::[0-5][0-9](?:\.[0-9]{1,6})?)?$"
    )
    timezone: str | None = Field(max_length=128, pattern=r"\S")

    @model_validator(mode="after")
    def has_source_detail(self) -> Self:
        if self.time is None and self.timezone is None:
            raise ValueError("A closing clock needs a published time or time zone.")
        return self


class _Source(_Snapshot):
    id: str = Field(min_length=1, max_length=16000)
    title: Name
    url: SourceURL
    checked: CalendarDate
    deadline: CalendarDate
    closing: ClosingClock | None = Field(default=None, exclude_if=lambda value: value is None)
    terms: list[Annotated[str, Field(max_length=8000)]] = Field(max_length=150)

    @model_validator(mode="after")
    def dated_clock(self) -> Self:
        if self.closing is not None and not self.deadline:
            raise ValueError("Closing time requires a dated deadline.")
        return self


class AwardSnapshot(_Source):
    linked: bool
    title_zh: Name | None = Field(default=None, exclude_if=lambda value: value is None)
    title_en: Name | None = Field(default=None, exclude_if=lambda value: value is None)


class TuitionQuote(_Snapshot):
    amount: str = Field(pattern=r"^[0-9]{1,12}(?:\.[0-9]{1,6})?$")
    currency: Currency


class TuitionWaiverReview(_Snapshot):
    course: SourceURL
    award_url: SourceURL
    alternate_name: Name
    award_zh: Name
    next_check: Name
    next_check_zh: Name
    terms: Name
    terms_zh: Name
    time_zone: Literal["Asia/Shanghai"] | None
    batches: list[Annotated[CalendarDate, Field(min_length=10)]] = Field(max_length=24)


class ProgrammeSnapshot(_Source):
    # Omit absent evidence so snapshots saved before this field retain their identity.
    review: TuitionWaiverReview | None = Field(default=None, exclude_if=lambda value: value is None)
    university_zh: Name | None = Field(default=None, exclude_if=lambda value: value is None)
    title_zh: Name | None = Field(default=None, exclude_if=lambda value: value is None)
    languages: list[Name] = Field(
        default_factory=list, max_length=64, exclude_if=lambda value: not value
    )
    reference_date: Annotated[CalendarDate, Field(min_length=10)] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    university: Name
    university_id: Name
    country: Label
    aliases: list[Label] = Field(max_length=100)
    level: Label
    campus: Label
    intake: Label
    location: Label
    has_directory: bool
    linked: list[AwardSnapshot] = Field(max_length=100)
    tuition: list[TuitionQuote] = Field(max_length=100)
    supported_tuition: bool

    @model_validator(mode="after")
    def source_identity(self) -> Self:
        if self.review:
            dates = self.review.batches
            if self.level != "bachelor" or not self.deadline or not self.intake:
                raise ValueError("Tuition waiver requires a dated undergraduate route.")
            if sorted(set(dates)) != dates or any(d > self.deadline for d in dates):
                raise ValueError("Admission batches must be ordered and within the cycle.")
        key = TypeAdapter(
            tuple[str, str | None, str, str, str, str, str | None, str]
        ).validate_json(self.id)
        university, _, title, level, campus, intake, _, url = key
        if (university, title, level, campus, intake, url) != (
            self.university_id,
            self.title,
            self.level,
            self.campus,
            self.intake,
            self.url,
        ):
            raise ValueError("Programme source and identity disagree.")
        return self


class CostLine(_Snapshot):
    cost: Amount
    coverage: Literal["unknown", "direct", "partial", "excluded", "repaid"]
    benefit: Amount

    @model_validator(mode="after")
    def benefit_limit(self) -> Self:
        if (
            self.coverage in {"partial", "repaid"}
            and self.cost
            and self.benefit
            and Decimal(self.benefit) > Decimal(self.cost)
        ):
            raise ValueError("A benefit cannot exceed its expense.")
        return self


class CostLines(_Snapshot):
    tuition: CostLine
    housing: CostLine
    food: CostLine
    insurance: CostLine
    travel: CostLine
    other: CostLine


class FundingEstimate(_Snapshot):
    currency: Currency
    lines: CostLines
    years: str = Field(pattern=r"^(?:[1-9]|1[0-9]|20)?$")
    later: Amount
    renewed: Amount
    upfront: Amount
    prerequisite: CalendarDate
    deposit: CalendarDate
    decision: CalendarDate
    payment: CalendarDate


class FundingSnapshot(_Snapshot):
    route: ProgrammeSnapshot
    award: AwardSnapshot | None
    intake: str = Field(max_length=80)
    programme_offset: int = Field(ge=0, le=1_000_000, default=0)
    open_questions: list[Name] = Field(min_length=1, max_length=25)
    next_check: Name
    estimate: FundingEstimate | None = None
    estimate_needs_review: bool = False
    note: str | None = Field(default=None, max_length=240)

    @model_validator(mode="after")
    def check_scope(self) -> Self:
        if self.route.intake and self.intake != self.route.intake:
            raise ValueError("The selected intake differs from the programme source.")
        if self.estimate is None and (self.route.tuition or self.estimate_needs_review):
            raise ValueError("Costs require consent.")
        return self

    def identity(self) -> str:
        canonical = dumps(self.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        return sha256(canonical.encode()).hexdigest()


class SaveFundingComparison(_Snapshot):
    snapshot: FundingSnapshot
    include_costs: bool = False
    include_note: bool = False

    @model_validator(mode="after")
    def consent(self) -> Self:
        if self.include_costs != (self.snapshot.estimate is not None) or self.include_note != (
            self.snapshot.note is not None
        ):
            raise ValueError("Choose which personal information to include.")
        return self


class SavedFundingComparison(BaseModel):
    comparison_id: str = Field(pattern=r"^[0-9a-f]{64}$")
    saved_at: AwareDatetime
    snapshot: FundingSnapshot
