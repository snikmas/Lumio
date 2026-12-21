"""Typed public programme facts shared by catalogue sources and application views."""

from typing import Literal, NotRequired, TypedDict


class ReviewedFeesView(TypedDict):
    annual_insurance_cny: list[int]
    application_cny: int
    self_funded_application_cny: int
    annual_triple_room_cny: NotRequired[int]
    monthly_room_cny: NotRequired[list[int]]
    refundable_deposit_cny: NotRequired[int]


class TuitionWaiverView(TypedDict):
    """One published, conditional tuition tier for this four-year degree."""

    annual_tuition_cny: int
    fees: ReviewedFeesView
    admission_close: str
    admission_batches: list[str]
    time_zone: Literal["Asia/Shanghai"] | None
    award: str
    award_zh: str
    award_url: str
    award_close: str
    next_check: str
    next_check_zh: str
    terms: str
    terms_zh: str


class ProgrammeView(TypedDict):
    tuition_waiver: NotRequired[TuitionWaiverView]
    intake: NotRequired[str]
    preparation_route: NotRequired[str]
    name: str
    name_en: str | None
    name_zh: str | None
    levels: list[str]
    campus: NotRequired[str | None]
    campus_aliases: NotRequired[list[str]]
    unit: NotRequired[str | None]
    languages: NotRequired[list[str]]
    url: str | None
    source_key: str | None
    source_url: str
    applicant_scope: str | None
    admissions_note: str | None
    opportunity_id: str | None
    checked_on: NotRequired[str]
    source_scope: NotRequired[str]
