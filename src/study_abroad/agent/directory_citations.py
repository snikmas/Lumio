"""Stable citations for the exact dated listing rows returned to the assistant."""

from collections.abc import Sequence
from uuid import NAMESPACE_URL, uuid5

from pydantic import BaseModel, Field, HttpUrl

from study_abroad.domain.json_data import JsonObject


class ListingSource(BaseModel):
    name: str | None = None
    title: str | None = None
    source_url: HttpUrl | None = None
    checked_on: str | None = None
    source_scope: str | None = None
    scope_note: str | None = None
    matching_programmes: list["ListingSource"] = Field(default_factory=list)


class DirectoryPage(BaseModel):
    items: list[ListingSource] = Field(default_factory=list)


def listing_citation(*, title: str, url: str, checked_on: str | None, scope: str) -> JsonObject:
    return {
        "evidence_id": str(uuid5(NAMESPACE_URL, f"directory:{url}:{checked_on}:{title}")),
        "opportunity_id": None,
        "title": title,
        "url": url,
        "excerpt": f"Directory listing: {title}. {scope}",
        "checked_at": checked_on or "Check date unknown",
        "applicability": "Directory listing only; eligibility and current rules unverified.",
        "intake": None,
        "provenance": "maintained",
    }


def explore_citations(result: JsonObject) -> list[JsonObject]:
    page = DirectoryPage.model_validate(result)
    listings: Sequence[ListingSource] = [
        listing for group in page.items for listing in (group.matching_programmes or [group])
    ]
    sources: dict[tuple[str, str | None], JsonObject] = {}
    for listing in listings:
        if listing.source_url is None:
            continue
        key = (str(listing.source_url), listing.checked_on)
        if key not in sources:
            sources[key] = listing_citation(
                title=listing.name or listing.title or "Directory listing",
                url=str(listing.source_url),
                checked_on=listing.checked_on,
                scope=listing.source_scope
                or listing.scope_note
                or "Applicability not established.",
            )
    return list(sources.values())
