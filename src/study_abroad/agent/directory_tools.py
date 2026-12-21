"""Read-only Wren access to the exact directory snapshots and filters used by Explore."""

from typing import Annotated, Literal
from uuid import UUID

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from pydantic import Field

from study_abroad.agent.chat import ChatError
from study_abroad.agent.contracts import JsonObject
from study_abroad.agent.directory_citations import (
    ListingSource,
    explore_citations,
    linked_sources,
    listing_citation,
)
from study_abroad.agent.preference_tools import Arguments, trusted_context
from study_abroad.agent.tool_support import make_tool
from study_abroad.application import catalogue_explore
from study_abroad.application.award_filters import AwardFilters, Process
from study_abroad.application.browser import safe_failure
from study_abroad.application.catalogue_matching import COUNTRIES, country_key
from study_abroad.application.discovery import DiscoveryService
from study_abroad.application.prepared_programme import prepared_programme
from study_abroad.application.programme_filters import filter_values
from study_abroad.application.support_views import ChatExploreFilters
from study_abroad.application.undergraduate_programmes import reviewed_bachelor
from study_abroad.domain.json_data import json_object
from study_abroad.infrastructure.sources.programme_directory import (
    DegreeLevel,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_details import (
    dated_directory,
    read_scholarship_details,
)
from study_abroad.infrastructure.sources.scholarship_directory import read_scholarship_directory

COVERAGE = (
    "Same indexed directory snapshots as Explore, not an exhaustive or live search. "
    "University totals count institutions, not programmes; scholarship totals count awards. "
    "Keep source dates, applicant restrictions and unknowns. A missing result does not prove "
    "nonexistence. Unknown qualification, language, deadline, funding or eligibility is not a "
    "negative finding. City hits include listing institutions, not necessarily teaching campuses. "
    "Award levels are title clues. Unless award_known_level is set, unclear levels stay visible. "
    "Award level and international filters do not "
    "establish eligibility. Directory-only rows have no opportunity_id: do not invent one or "
    "save/start preparation from a directory identifier. Open the official source, clarify the "
    "programme/admission route and intake, then request supported research explicitly. "
    "No profile, bookmark, application or approval is changed by this read."
)


class DirectoryQuery(Arguments):
    tab: Literal["universities", "scholarships"]
    query: str = Field(default="", max_length=200)
    country: str | None = Field(default=None, max_length=2048)
    degrees: list[DegreeLevel] = Field(default_factory=list, max_length=4)
    languages: list[Annotated[str, Field(max_length=40, pattern=r"^[a-z]+$")]] = Field(
        default_factory=list, max_length=11
    )
    subjects: list[Annotated[str, Field(min_length=1, max_length=100)]] = Field(
        default_factory=list, max_length=10
    )
    university_id: UUID | None = None
    offset: int = Field(default=0, ge=0, strict=True)
    limit: int = Field(default=5, ge=1, le=25, strict=True)
    programme_offset: int = Field(default=0, ge=0, strict=True)
    award_methods: list[Process] = Field(default_factory=list, max_length=4)
    award_levels: list[Literal["bachelor", "postgraduate"]] = Field(
        default_factory=list, max_length=2
    )
    award_days: int | None = Field(default=None, ge=1, le=365, strict=True)
    award_known_level: bool = Field(
        default=False, strict=True, description="Require a single degree group in the award title."
    )
    award_amount: bool = Field(
        default=False, description="Only indexed amounts with currency, excluding text-only terms."
    )
    award_international: bool = False
    award_ids: list[UUID] | None = Field(default=None, max_length=100)
    award_sort: Literal["name", "deadline", "amount"] | None = None

    def browser_filters(self) -> ChatExploreFilters | None:
        """Only offer a handoff when the browser can reproduce the whole search."""
        if (
            self.university_id
            or self.offset
            or self.programme_offset
            or self.award_methods
            or self.award_days
            or self.award_amount
            or self.award_known_level
            or self.award_ids is not None
            or self.award_sort
            or (self.tab == "scholarships" and (self.languages or self.subjects))
            or (self.tab == "universities" and (self.award_levels or self.award_international))
        ):
            return None
        countries = list(dict.fromkeys(country_key(c) for c in filter_values(self.country)))
        if any(country not in COUNTRIES for country in countries):
            return None
        return {
            "tab": self.tab,
            "query": self.query,
            "country": ",".join(COUNTRIES[c][0] for c in countries),
            "degree": ",".join(self.degrees),
            "language": ",".join(self.languages),
            "subject": "|".join(self.subjects),
            "award_levels": self.award_levels,
            "award_international": self.award_international,
        }


class ExploreArguments(Arguments):
    request: DirectoryQuery


class DirectoryDetail(Arguments):
    university_id: UUID
    kind: Literal["programme", "scholarship"]
    name: str = Field(min_length=1, max_length=500)
    url: str | None = Field(default=None, max_length=2048)
    level: DegreeLevel | None = None
    campus: str | None = Field(
        default=None,
        min_length=1,
        max_length=500,
        pattern=r"\S",
        description="Exact programme campus from Explore, preserving the original wording.",
    )


def build_directory_tools(discovery: DiscoveryService) -> list[BaseTool]:
    def explore_catalogue(config: RunnableConfig, request: DirectoryQuery) -> JsonObject:
        try:
            trusted_context(config)
            result = catalogue_explore.explore(
                discovery,
                tab=request.tab,
                query=request.query,
                country=request.country,
                degree=",".join(request.degrees) or None,
                language=",".join(request.languages) or None,
                subject="|".join(request.subjects) or None,
                offset=request.offset,
                limit=request.limit,
                university_id=request.university_id,
                programme_offset=request.programme_offset,
                award_filters=AwardFilters(
                    methods=frozenset(request.award_methods),
                    levels=frozenset(request.award_levels),
                    days=request.award_days,
                    known_level=request.award_known_level,
                    stated_amount=request.award_amount,
                    international=request.award_international,
                    saved=frozenset(str(key) for key in request.award_ids)
                    if request.award_ids is not None
                    else None,
                    sort=request.award_sort,
                )
                if request.tab == "scholarships"
                and any(
                    (
                        request.award_methods,
                        request.award_levels,
                        request.award_days,
                        request.award_known_level,
                        request.award_amount,
                        request.award_international,
                        request.award_ids is not None,
                        request.award_sort,
                    )
                )
                else None,
            )
            return json_object(
                {
                    "ok": True,
                    "data": {
                        **result,
                        "next_offset": request.offset + request.limit
                        if request.offset + request.limit < result["total"]
                        else None,
                        "programme_page_size": catalogue_explore.PROGRAMME_PREVIEW_LIMIT,
                        "as_of": discovery.clock().date().isoformat(),
                        "catalogue_coverage": result["coverage"],
                        "explore_filters": request.browser_filters(),
                        "answer_sources": explore_citations(json_object(result)),
                        "coverage": COVERAGE,
                    },
                }
            )
        except ChatError as error:
            return json_object(safe_failure(error))
        except (OSError, ValueError):
            return json_object(
                safe_failure(
                    ChatError(
                        "directory_unavailable",
                        "Indexed directory data is unavailable; try again later.",
                    )
                )
            )

    def get_directory_detail(
        config: RunnableConfig,
        university_id: UUID,
        kind: Literal["programme", "scholarship"],
        name: str,
        url: str | None = None,
        level: DegreeLevel | None = None,
        campus: str | None = None,
    ) -> JsonObject:
        try:
            trusted_context(config)
            profile = discovery.university_profiles.get(university_id)
            if profile is None:
                raise ChatError("opportunity_not_found", "University is not in the directory.")
            records: list[JsonObject] = []
            sources: list[JsonObject] = []
            checked_on: str | None = None
            if kind == "programme":
                for route in (prepared_programme(university_id), reviewed_bachelor(university_id)):
                    if (
                        route
                        and route["name"] == name
                        and (level is None or level in route["levels"])
                        and url in (None, route["url"])
                        and campus is None
                    ):
                        records.append(json_object(route))
                        sources.append({"url": route["source_url"], "scope": route["source_scope"]})
                        checked_on = route["checked_on"]
                directory = read_programme_directory(profile)
                for row in directory.programmes:
                    if (
                        row.name == name
                        and (url is None or str(row.url) == url)
                        and (level is None or level in (row.level, *row.additional_levels))
                        and (campus is None or row.campus == campus)
                    ):
                        records.append(row.model_dump(mode="json"))
                        sources.extend(
                            source.model_dump(mode="json")
                            for source in directory.sources
                            if source.key == row.source_key
                        )
            else:
                if campus is not None:
                    raise ChatError("invalid_request", "Campus applies only to programme listings.")
                awards = read_scholarship_directory(profile)
                if awards is not None:
                    awards = dated_directory(awards, read_scholarship_details(profile))
                    checked_on = awards.checked_on.isoformat()
                    for award in awards.awards:
                        if award.title == name and (url is None or str(award.url) == url):
                            records.append(award.model_dump(mode="json"))
                            sources.extend(
                                source.model_dump(mode="json")
                                for source in awards.sources
                                if source.url == award.source_url
                            )
            if not records:
                raise ChatError("opportunity_not_found", "Exact directory listing was not found.")
            if len(records) != 1:
                raise ChatError(
                    "directory_choice_required",
                    "Several listings match. Choose the exact URL, degree level and campus."
                    if kind == "programme"
                    else "Several awards match. Choose the exact URL.",
                )
            return json_object(
                {
                    "ok": True,
                    "data": {
                        "university_id": str(university_id),
                        "kind": kind,
                        "record": records[0],
                        "sources": sources,
                        "answer_sources": [
                            listing_citation(
                                title=name,
                                url=str(source["url"]),
                                checked_on=(
                                    str(source["checked_on"])
                                    if source.get("checked_on")
                                    else checked_on
                                ),
                                scope=str(
                                    source.get("scope")
                                    or source.get("note")
                                    or "Applicability not established."
                                ),
                            )
                            for source in sources
                        ]
                        + linked_sources(ListingSource.model_validate(records[0])),
                        "checked_on": checked_on,
                        "coverage": COVERAGE,
                    },
                }
            )
        except ChatError as error:
            return json_object(safe_failure(error))
        except (OSError, ValueError):
            return json_object(
                safe_failure(
                    ChatError(
                        "directory_unavailable",
                        "Indexed directory data is unavailable; try again later.",
                    )
                )
            )

    return [
        make_tool(
            name="explore_catalogue",
            args_schema=ExploreArguments,
            func=explore_catalogue,
            description=(
                "Discover using the same broad programmes/awards directory and filters as Explore. "
                "Accept a country alone without a profile; universities tab includes programmes, "
                "scholarships tab includes awards and available sourced details. Read-only. "
                "Use next_offset for institutions/awards; programme_offset pages 20 matching "
                "programmes per university (use university_id). Preserve unknown scopes and "
                "source dates; totals and filters never establish eligibility. For curated "
                "opportunity_id use get_catalogue_detail; directory-only rows use "
                "get_directory_detail with exact university ID/name/URL and programme level/campus."
            ),
        ),
        make_tool(
            name="get_directory_detail",
            args_schema=DirectoryDetail,
            func=get_directory_detail,
            description=(
                "Read an exact directory listing and official source provenance from Explore. "
                "Use exact university_id, kind and name from explore_catalogue; include URL "
                "and the exact programme level and campus to resolve duplicates. "
                "Pass the original campus field, not a campus alias or the university city. "
                "Does not research, save or start an application. "
                "Scholarship reviewed facts are available through explore_catalogue results; "
                "this read retains original listing restrictions and source coverage."
            ),
        ),
    ]
