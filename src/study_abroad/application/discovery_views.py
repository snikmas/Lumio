"""Browser and tool catalogue projections."""

from collections.abc import Sequence
from datetime import datetime
from typing import Literal, NotRequired, TypedDict
from uuid import UUID

from study_abroad.domain.json_data import JsonObject


class DiscoveryFilters(TypedDict, total=False):
    q: str
    country: str | None
    countries: Sequence[str]
    qualification: str | None
    subject: str | None
    intake: str | None
    funding: str | None
    kind: str | None
    university_id: UUID | None
    provider_category: str | None
    benefit_type: str | None


class UniversityView(TypedDict, total=False):
    university_id: str
    aliases: list[str]
    city: str | None
    official_url: str | None
    official_domains: list[str]
    degree_offerings: list[str]
    subject_areas: list[str]
    admissions_url: str | None
    programme_directory_url: str | None
    designations: list[str]
    programme_resource_kind: str
    funding_resource_kind: str
    checked_at: str
    evidence: list[JsonObject]
    coverage_status: str
    gaps: list[str]
    name: str | None
    name_zh: str | None
    country: str | None
    programme_ids: list[str]
    award_ids: list[str]
    programme_count: int
    award_count: int
    coverage_note: str
    funding_coverage: str
    funding_directory_url: str | None


class PreparationCapability(TypedDict):
    available: bool
    funding_checklist_available: bool
    mode: str
    intake: str | None
    intake_note: str | None
    reason: str | None


class SavedOpportunityView(TypedDict):
    opportunity_id: str
    snapshot: JsonObject
    current: JsonObject | None
    note: str
    saved_at: str | None
    revision: int
    status: str
    stale: bool
    entity_type: NotRequired[Literal["opportunity"]]


class SavedUniversityView(TypedDict):
    entity_type: Literal["institution"]
    university_id: str
    saved_at: str
    available: bool
    current: JsonObject | None


class DiscoveryListing(TypedDict):
    entries: list[JsonObject]
    total_count: int
    offset: int
    limit: int
    next_offset: int | None
    coverage: str
    updated_at: datetime | None
    stale: bool
    freshness_days: int
    preparation: PreparationCapability
    preparation_by_id: dict[str, PreparationCapability]
