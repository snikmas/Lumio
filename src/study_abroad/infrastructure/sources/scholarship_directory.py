"""Public scholarship names and official sources, grouped by university."""

from collections.abc import Iterable
from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Literal, Self
from uuid import UUID

from pydantic import Field, HttpUrl, model_validator

from study_abroad.domain.catalogue_views import ProgrammeView
from study_abroad.domain.discovery import UniversityProfile
from study_abroad.domain.models import DomainModel, NonEmptyText
from study_abroad.infrastructure.sources.catalogue_names import (
    enrich,
    registry_revision,
    scholarship_record,
)
from study_abroad.infrastructure.sources.programme_directory import (
    check_official_urls,
    directory_files,
)
from study_abroad.infrastructure.sources.reviewed_undergraduate import reviewed_bachelor

DATA_PATH = Path(__file__).with_name("data") / "scholarship_directory"


# Public university directories hosted by their named scholarship platform.
# Alberta links its portal from the entrance scholarships page; Wisconsin's
# scholarships.wisc.edu redirects to WiSH. Ottawa links its general directory.
DIRECTORY_HOSTS = {
    # https://www.tsinghua.edu.cn/en/Contact.htm identifies this undergraduate site.
    "cn-tsinghua": frozenset({"international.join-tsinghua.edu.cn"}),
    "alberta": frozenset({"alberta.academicworks.ca"}),
    # Linked by undergraduate.study.cam.ac.uk/international-students/financial-support.
    "cambridge": frozenset({"www.cambridgetrust.org"}),
    # The Bloomington Office of Scholarships links the IU-wide public portal.
    "indiana": frozenset({"scholarships.iu.edu", "iu.academicworks.com"}),
    "wisconsin": frozenset({"wisc.academicworks.com"}),
    "ottawa": frozenset({"uottawa.syntosolution.com"}),
}


class ScholarshipSource(DomainModel):
    url: HttpUrl
    coverage: Literal["partial", "complete", "blocked"]
    note: NonEmptyText


class ReviewedProgrammeScope(DomainModel):
    name: NonEmptyText
    name_zh: NonEmptyText | None = None
    qualification: Literal["bachelor"]
    intake: NonEmptyText
    url: HttpUrl


class ListedScholarship(DomainModel):
    reviewed_programme: ReviewedProgrammeScope | None = None
    scope_levels: list[Literal["bachelor", "postgraduate"]] = Field(default_factory=list)
    # Keep discovery-critical context on the listing, even if optional details fail.
    checked_on: date | None = None
    scope_note: NonEmptyText | None = None
    call_status: NonEmptyText | None = None
    destination_is_external: bool = False
    destination_country: NonEmptyText | None = None
    applicant_scope: Literal["domestic_only", "uk_home_fee_status", "exchange_only"] | None = None
    not_expected_for_new_entrants_in: str | None = Field(
        default=None, pattern=r"^[0-9]{4}/[0-9]{2}$"
    )
    closes_on: date | None = None
    title: NonEmptyText
    title_en: NonEmptyText | None = None
    title_zh: NonEmptyText | None = None
    url: HttpUrl
    source_url: HttpUrl


class ScholarshipDirectory(DomainModel):
    university_id: NonEmptyText
    checked_on: date
    sources: list[ScholarshipSource]
    awards: list[ListedScholarship]

    @model_validator(mode="after")
    def verify_attribution(self) -> Self:
        sources = {source.url for source in self.sources}
        if not sources or len(sources) != len(self.sources):
            raise ValueError("A directory requires distinct source URLs")
        if any(award.source_url not in sources for award in self.awards):
            raise ValueError("Every scholarship must identify its listing source")
        keys = {(award.title.casefold(), award.url) for award in self.awards}
        if len(keys) != len(self.awards):
            raise ValueError("Duplicate scholarship listing")
        return self


# Retain all 165 institutions, including count and translated-display revisions.
@lru_cache(maxsize=512)
def _snapshot(
    path: Path,
    domains: tuple[str, ...],
    _mtime_ns: int,
    _names: tuple[int, int] | None = None,
) -> ScholarshipDirectory:
    snapshot = ScholarshipDirectory.model_validate_json(path.read_bytes())
    if snapshot.university_id != path.stem:
        raise ValueError("Scholarship directory must match its university")
    check_official_urls(
        domains,
        [source.url for source in snapshot.sources] + [award.url for award in snapshot.awards],
        exact_hosts=DIRECTORY_HOSTS.get(path.stem, frozenset()),
    )
    return snapshot.model_copy(
        update={
            "awards": [
                enrich(row, scholarship_record(snapshot.university_id, row), "title")
                for row in snapshot.awards
            ],
        }
    )


def read_scholarship_directory(
    profile: UniversityProfile, directory: Path = DATA_PATH
) -> ScholarshipDirectory | None:
    path = directory_files(directory).get(profile.university_id)
    if path is None:
        return None
    snapshot = _snapshot(
        path, tuple(profile.official_domains), path.stat().st_mtime_ns, registry_revision()
    )
    return _with_reviewed_award(profile, snapshot) if directory == DATA_PATH else snapshot


def reviewed_award_scope(route: ProgrammeView) -> str:
    return (
        f"{route['intake']} international bachelor's applicants to {route['name']}. "
        "Only the named tuition tier is reviewed; eligibility, award selection and renewal "
        "require confirmation. Living costs and other fees remain payable."
    )


def _with_reviewed_award(
    profile: UniversityProfile, snapshot: ScholarshipDirectory
) -> ScholarshipDirectory:
    route = reviewed_bachelor(profile.university_id)
    if route is None:
        return snapshot
    offer = route["tuition_waiver"]
    checked = date.fromisoformat(route["checked_on"])
    award = ListedScholarship(
        title=offer["award"],
        title_en=offer["award"],
        title_zh=offer["award_zh"],
        url=HttpUrl(offer["award_url"]),
        source_url=HttpUrl(offer["award_url"]),
        checked_on=checked,
        scope_note=reviewed_award_scope(route),
        call_status="published_deadline_not_passed_open_status_not_independently_confirmed",
        closes_on=date.fromisoformat(offer["award_close"]),
        scope_levels=["bachelor"],
        reviewed_programme=ReviewedProgrammeScope(
            name=route["name"],
            name_zh=route["name_zh"],
            qualification="bachelor",
            intake=route["intake"],
            url=HttpUrl(route["url"] or route["source_url"]),
        ),
    )
    # A specific tier and the general scheme have distinct scopes and save identities.
    awards = [row for row in snapshot.awards if row.title != award.title] + [award]
    sources = list(snapshot.sources)
    if not any(source.url == award.source_url for source in sources):
        sources.append(
            ScholarshipSource(
                url=award.source_url,
                coverage="partial",
                note=reviewed_award_scope(route),
            )
        )
    check_official_urls(tuple(profile.official_domains), [award.url, award.source_url])
    return ScholarshipDirectory(
        university_id=snapshot.university_id,
        checked_on=snapshot.checked_on,
        sources=sources,
        awards=awards,
    )


def scholarship_directory_counts(profiles: Iterable[UniversityProfile]) -> dict[UUID, int]:
    paths = directory_files(DATA_PATH)
    counts = {}
    for profile in profiles:
        path = paths.get(profile.university_id)
        if path is None:
            continue
        try:
            snapshot = read_scholarship_directory(profile)
            if snapshot is not None:
                counts[profile.university_id] = len(snapshot.awards)
        except (OSError, ValueError):
            continue
    return counts
