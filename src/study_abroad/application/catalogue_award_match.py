"""Evidence-scoped award matching and public result projection."""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import NamedTuple
from uuid import NAMESPACE_URL, uuid5

from study_abroad.application.award_filters import (
    AwardFilters,
    Process,
    curated_deadline,
    curated_levels,
    process,
    stated_benefit,
    title_level,
)
from study_abroad.application.support_views import ExploreAward
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.scholarship_details import (
    ScholarshipDetail,
    public_scholarship_detail,
    scholarship_closing,
)
from study_abroad.infrastructure.sources.scholarship_directory import ListedScholarship

type AwardKey = tuple[str, str, str]


class AwardMatch(NamedTuple):
    title: str
    url: str
    university_id: str | None
    university_name: str | None
    country: str | None
    checked_on: str | None
    listing: ListedScholarship | None = None
    opportunity_id: str | None = None
    title_en: str | None = None
    title_zh: str | None = None
    detail: ScholarshipDetail | None = None
    details_status: str = "not_indexed"
    listing_country: str | None = None

    method: str | None = None
    deadline: date | None = None
    benefit: tuple[str, str, Decimal] | None = None
    scope_levels: frozenset[str] = frozenset()

    @property
    def application_process(self) -> Process:
        return process(self.detail, self.method)

    @property
    def closing(self) -> date | None:
        return scholarship_closing(self.listing, self.detail, self.deadline)

    @property
    def levels(self) -> frozenset[str]:
        if self.scope_levels:
            return self.scope_levels
        level = title_level(f"{self.title} {self.title_en or ''}")
        return frozenset({level}) if level else frozenset()

    def past(self, today: date) -> bool:
        status = self.listing.call_status if self.listing else None
        return bool(
            (status and status.startswith(("closed", "historical", "published_closed")))
            or (self.closing and self.closing < today)
        )

    def matches(self, filters: AwardFilters, today: date) -> bool:
        if filters.saved is not None or filters.saved_sources is not None:
            source_key = (
                self.university_id or "",
                self.title,
                self.url,
                str(self.listing.source_url) if self.listing else self.url,
            )
            if self.opportunity_id not in (filters.saved or ()) and source_key not in (
                filters.saved_sources or ()
            ):
                return False
        if filters.stated_amount and not self.benefit:
            return False
        if (
            filters.international
            and self.listing
            and self.listing.applicant_scope in {"domestic_only", "not_listed_for_international"}
        ):
            return False
        levels = self.levels
        if not levels:
            if filters.known_level:
                return False
        elif filters.levels and levels.isdisjoint(filters.levels):
            return False
        if filters.methods and self.application_process not in filters.methods:
            return False
        if filters.days:
            closing = self.closing
            return (
                closing is not None
                and not self.past(today)
                and 0 <= (closing - today).days <= filters.days
            )
        return True

    def with_opportunity(self, item: Opportunity, today: date) -> AwardMatch:
        return self._replace(
            opportunity_id=str(item.opportunity_id),
            method=item.catalogue.application_method if item.catalogue else None,
            deadline=curated_deadline(item, today),
            benefit=stated_benefit(item),
            scope_levels=curated_levels(item),
            title_en=self.title_en or item.name_en,
            title_zh=self.title_zh or item.name_zh,
        )

    def result(self, key: AwardKey, filters: AwardFilters | None) -> ExploreAward:
        levels = self.levels
        if filters and filters.levels:
            levels &= filters.levels
        return {
            "id": str(uuid5(NAMESPACE_URL, f"lumio:explore:award:{key}")),
            "reviewed_programme": (
                self.listing.reviewed_programme.model_dump(mode="json")
                if self.listing and self.listing.reviewed_programme
                else None
            ),
            "title": self.title,
            "title_en": self.title_en,
            "title_zh": self.title_zh,
            "url": self.url,
            "source_url": str(self.listing.source_url) if self.listing else self.url,
            "university_id": self.university_id,
            "university_name": self.university_name,
            "country": self.country,
            "listing_country": self.listing_country or self.country,
            "scope_note": self.listing.scope_note if self.listing else None,
            "call_status": self.listing.call_status if self.listing else None,
            "destination_is_external": (
                self.listing.destination_is_external if self.listing else False
            ),
            "applicant_scope": self.listing.applicant_scope if self.listing else None,
            "not_expected_for_new_entrants_in": (
                self.listing.not_expected_for_new_entrants_in if self.listing else None
            ),
            "closes_on": self.closing.isoformat() if self.closing else None,
            "application_process": self.application_process,
            "indexed_amount": self.benefit is not None,
            "award_level": next(iter(levels)) if len(levels) == 1 else None,
            "scope_levels": sorted(self.scope_levels),
            "opportunity_id": self.opportunity_id,
            "checked_on": self.checked_on,
            "details": public_scholarship_detail(self.detail) if self.detail else None,
            "details_status": self.details_status,
        }
