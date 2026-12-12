"""Offline programme listings with source-specific coverage and evidence."""

from collections import Counter
from collections.abc import Iterable
from datetime import date
from functools import lru_cache
from graphlib import CycleError, TopologicalSorter
from pathlib import Path
from typing import Literal, Self
from uuid import UUID

from pydantic import Field, HttpUrl, model_validator

from study_abroad.domain.discovery import UniversityProfile
from study_abroad.domain.models import DomainModel, NonEmptyText
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.catalogue_names import (
    enrich,
    programme_record,
    registry_revision,
)

DATA_PATH = Path(__file__).with_name("data") / "programme_directory"
ACADEMIC_UNIT_DATA_PATH = Path(__file__).with_name("data") / "academic_units"
# ETH names the joint Life Science Zurich Graduate School on ethz.ch/en/doktorat/programme.html.
PROGRAMME_SOURCE_HOSTS = {
    "eth-zurich": frozenset({"www.lifescience-graduateschool.uzh.ch"}),
    # https://www.tsinghua.edu.cn/en/Contact.htm identifies this undergraduate site.
    "cn-tsinghua": frozenset({"international.join-tsinghua.edu.cn"}),
    # lab.indiana.edu embeds IU's public degree API; its rows link to academics.iu.edu.
    "indiana": frozenset({"academics.iu.edu", "exdd-academics.webapps.iu.edu"}),
}
# IU Bloomington's Luddy School publishes its structure on the university's iu.edu domain.
ACADEMIC_UNIT_SOURCE_HOSTS = {"indiana": frozenset({"luddy.iu.edu"})}


class InternationalAdmissionsEvidence(DomainModel):
    url: HttpUrl
    scope: NonEmptyText


class DirectoryReference(DomainModel):
    key: NonEmptyText
    label: NonEmptyText
    url: HttpUrl
    checked_on: date
    coverage: Literal["linked", "partial", "complete"]
    scope: NonEmptyText


class DirectorySource(DirectoryReference):
    audience: Literal["international", "general"] = "general"
    international_admissions: InternationalAdmissionsEvidence | None = None


DegreeLevel = Literal["bachelor", "master", "phd", "other"]


class DirectoryProgramme(DomainModel):
    applicant_scope: Literal["domestic_only", "not_listed_for_international"] | None = None
    # Preserve dated source notes such as a suspended intake without implying current eligibility.
    admissions_note: NonEmptyText | None = None
    name: NonEmptyText
    name_en: NonEmptyText | None = None
    name_zh: NonEmptyText | None = None
    level: DegreeLevel | None
    additional_levels: list[DegreeLevel] = Field(default_factory=list)
    campus: NonEmptyText | None = None
    unit: NonEmptyText | None
    languages: list[NonEmptyText]
    url: HttpUrl | None
    source_key: NonEmptyText


class ProgrammeDirectory(DomainModel):
    sources: list[DirectorySource]
    programmes: list[DirectoryProgramme]

    @model_validator(mode="after")
    def check_coverage(self) -> Self:
        sources = {source.key: source for source in self.sources}
        if len(sources) != len(self.sources):
            raise ValueError("Duplicate programme directory source key")
        counts = Counter(row.source_key for row in self.programmes)
        if counts.keys() - sources.keys():
            raise ValueError("Each listed programme must refer to a directory source")
        for source in self.sources:
            has_rows = counts[source.key] > 0
            expects_rows = source.coverage != "linked"
            if has_rows != expects_rows:
                raise ValueError("Directory coverage must reflect whether programmes are listed")
        return self


class DirectorySnapshot(ProgrammeDirectory):
    schema_version: Literal[1]
    key: NonEmptyText


class AcademicUnit(DomainModel):
    name: NonEmptyText
    kind: Literal[
        "faculty", "school", "institute", "college", "department", "division", "centre", "other"
    ]
    url: HttpUrl | None
    source_key: NonEmptyText
    parent: NonEmptyText | None = None


class AcademicUnitDirectory(DomainModel):
    sources: list[DirectoryReference]
    units: list[AcademicUnit]

    @model_validator(mode="after")
    def check_attribution(self) -> Self:
        sources = {source.key: source for source in self.sources}
        if len(sources) != len(self.sources):
            raise ValueError("Duplicate academic unit source key")
        names = {unit.name for unit in self.units}
        if len({name.casefold() for name in names}) != len(self.units):
            raise ValueError("Duplicate academic unit name")
        indexed_sources = {unit.source_key for unit in self.units}
        captured_sources = {source.key for source in self.sources if source.coverage != "linked"}
        if indexed_sources != captured_sources:
            raise ValueError("Academic unit listings must match source coverage")
        for unit in self.units:
            if unit.parent is not None and unit.parent not in names:
                raise ValueError("An academic unit parent must be another verified unit")
        hierarchy = {unit.name: [unit.parent] for unit in self.units if unit.parent is not None}
        try:
            TopologicalSorter(hierarchy).prepare()
        except CycleError:
            raise ValueError("Academic unit hierarchy contains a cycle") from None
        return self


class AcademicUnitSnapshot(AcademicUnitDirectory):
    schema_version: Literal[1]
    key: NonEmptyText


def read_programme_directory(
    profile: UniversityProfile, directory: Path = DATA_PATH, *, copy: bool = True
) -> ProgrammeDirectory:
    """Read a directory. Callers using the shared snapshot must treat it as read-only."""
    path = directory_files(directory).get(profile.university_id)
    if path is None:
        return ProgrammeDirectory(sources=[], programmes=[])
    snapshot = _read_snapshot(
        path, tuple(profile.official_domains), path.stat().st_mtime_ns, registry_revision()
    )
    return snapshot.model_copy(deep=True) if copy else snapshot


def read_academic_units(
    profile: UniversityProfile, directory: Path = ACADEMIC_UNIT_DATA_PATH
) -> AcademicUnitDirectory:
    path = directory_files(directory).get(profile.university_id)
    if path is None:
        return AcademicUnitDirectory(sources=[], units=[])
    snapshot = _read_academic_snapshot(
        path, tuple(profile.official_domains), path.stat().st_mtime_ns
    )
    return snapshot.model_copy(deep=True)


def programme_directory_counts(profiles: Iterable[UniversityProfile]) -> dict[UUID, int]:
    paths = directory_files(DATA_PATH)
    counts = {}
    for profile in profiles:
        path = paths.get(profile.university_id)
        if path is None:
            continue
        try:
            snapshot = _read_snapshot(
                path, tuple(profile.official_domains), path.stat().st_mtime_ns
            )
        except (OSError, ValueError):
            # An invalid snapshot should fail its own detail request without hiding other schools.
            continue
        counts[profile.university_id] = len(snapshot.programmes)
    return counts


def directory_files(directory: Path) -> dict[UUID, Path]:
    try:
        revision = directory.stat().st_mtime_ns
    except FileNotFoundError:
        return {}
    return _files_at_revision(directory, revision).copy()


@lru_cache(maxsize=16)
def _files_at_revision(directory: Path, _revision: int) -> dict[UUID, Path]:
    return {identity(f"university:{path.stem}"): path for path in directory.glob("*.json")}


# Retain all 165 institutions, including count and translated-display revisions.
@lru_cache(maxsize=512)
def _read_snapshot(
    path: Path,
    official_domains: tuple[str, ...],
    _mtime_ns: int,
    _names: tuple[int, int] | None = None,
) -> ProgrammeDirectory:
    snapshot = DirectorySnapshot.model_validate_json(path.read_bytes())
    if path.stem != snapshot.key:
        raise ValueError("Programme directory filename must match its university key")

    check_official_urls(
        official_domains,
        [
            *(source.url for source in snapshot.sources),
            *(
                source.international_admissions.url
                for source in snapshot.sources
                if source.international_admissions is not None
            ),
            *(programme.url for programme in snapshot.programmes if programme.url is not None),
        ],
        exact_hosts=PROGRAMME_SOURCE_HOSTS.get(snapshot.key, frozenset()),
    )
    sources = {source.key: source for source in snapshot.sources}
    return ProgrammeDirectory(
        sources=snapshot.sources,
        programmes=[
            enrich(row, programme_record(snapshot.key, row, sources)) for row in snapshot.programmes
        ],
    )


@lru_cache(maxsize=256)
def _read_academic_snapshot(
    path: Path, official_domains: tuple[str, ...], _mtime_ns: int
) -> AcademicUnitDirectory:
    snapshot = AcademicUnitSnapshot.model_validate_json(path.read_bytes())
    if path.stem != snapshot.key:
        raise ValueError("Academic unit filename must match its university key")
    check_official_urls(
        official_domains,
        [
            *(source.url for source in snapshot.sources),
            *(unit.url for unit in snapshot.units if unit.url is not None),
        ],
        exact_hosts=ACADEMIC_UNIT_SOURCE_HOSTS.get(snapshot.key, frozenset()),
    )
    return AcademicUnitDirectory(sources=snapshot.sources, units=snapshot.units)


def check_official_urls(
    official_domains: tuple[str, ...],
    urls: Iterable[HttpUrl],
    *,
    exact_hosts: frozenset[str] = frozenset(),
) -> None:
    domains = [domain.casefold() for domain in official_domains]
    for url in urls:
        if (
            url.scheme != "https"
            or url.username
            or url.password
            or not (
                url.host in exact_hosts
                or any(
                    url.host == domain or (url.host or "").endswith(f".{domain}")
                    for domain in domains
                )
            )
        ):
            raise ValueError("Directory URLs must use the university's official HTTPS hosts")
