"""Offline, repeatable import of bounded official-source catalogue snapshots.

The JSON file is reviewed source data, never model output accepted on trust. Search
and application startup perform no network requests. IDs derive from explicit keys,
not mutable titles/URLs. Replacing public snapshots never writes saved bookmarks.
Run ``python -m study_abroad.infrastructure.sources.catalogue_data`` to validate and
print the coverage matrix. Directory coverage does not imply route verification.
"""

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Literal, Self
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import AwareDatetime, Field, HttpUrl, model_validator

from study_abroad.domain.academic_display import academic_names
from study_abroad.domain.discovery import CatalogueDetails, UniversityProfile
from study_abroad.domain.json_data import JsonObject, json_value
from study_abroad.domain.models import (
    DomainModel,
    NonEmptyText,
    ProgrammeTarget,
    Qualification,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import Opportunity

DATA_PATH = Path(__file__).with_name("data") / "universities.json"
DIRECTORY_GAPS = [
    "Only the listed programme is indexed; other degrees and subjects are not covered.",
    "Intake, deadlines, fees, language and admission conditions require a fresh route check.",
    "Funding resources inspected; individual awards and applicant eligibility are unassessed.",
]


def identity(key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"study-abroad-cn:catalogue:{key}")


class PublicSource(DomainModel):
    url: HttpUrl
    summary: NonEmptyText
    checked_at: AwareDatetime
    method: NonEmptyText

    def evidence(self, key: str, scope: str) -> SourceEvidence:
        return SourceEvidence(
            evidence_id=identity(f"evidence:{key}:{self.checked_at.isoformat()}"),
            url=self.url,
            excerpt=self.summary,
            checked_at=self.checked_at,
            applicable_scope=scope,
            source_version=self.method,
            mode=SourceMode.LIVE,
        )


class ProfileSnapshot(DomainModel):
    key: NonEmptyText
    name: NonEmptyText
    country: NonEmptyText
    city: NonEmptyText | None = None
    official_domain: NonEmptyText
    official_url: HttpUrl
    programme_directory_url: HttpUrl
    admissions_url: HttpUrl
    programme_resource_kind: Literal["directory", "programme_page", "programme_brochure"] = (
        "programme_page"
    )
    funding_resource_kind: Literal[
        "directory", "programme_page", "award_page", "funding_overview"
    ] = "funding_overview"
    programme_key: NonEmptyText
    programme: NonEmptyText
    qualification: Qualification
    subject: NonEmptyText
    programme_source: PublicSource
    funding_source: PublicSource
    directory_source: PublicSource | None = None
    gaps: list[NonEmptyText] = Field(default_factory=list)


class CatalogueSnapshot(DomainModel):
    schema_version: int
    profiles: list[ProfileSnapshot] = Field(min_length=1)

    @model_validator(mode="after")
    def unique_keys(self) -> Self:
        if self.schema_version != 1:
            raise ValueError("Unsupported catalogue schema version")
        for values in (
            [item.key for item in self.profiles],
            [item.programme_key for item in self.profiles],
            [item.name.casefold() for item in self.profiles],
            [str(item.programme_source.url) for item in self.profiles],
        ):
            if len(values) != len(set(values)):
                raise ValueError("Duplicate university or programme identity")
        return self


def load_catalogue(
    path: Path = DATA_PATH,
) -> tuple[list[UniversityProfile], list[Opportunity]]:
    snapshot = CatalogueSnapshot.model_validate_json(Path(path).read_text())
    profiles, programmes = [], []
    for row in snapshot.profiles:
        university_id = identity(f"university:{row.key}")
        programme_id = identity(f"programme:{row.programme_key}")
        programme_source = row.programme_source.evidence(
            row.programme_key, "Programme identity and degree only; intake unverified"
        )
        funding_source = row.funding_source.evidence(
            f"{row.key}:funding", "Official funding resources; individual awards not indexed"
        )
        evidence = [programme_source, funding_source]
        if row.directory_source:
            if str(row.directory_source.url) != str(row.programme_directory_url):
                raise ValueError("Programme directory provenance refers to a different URL")
            evidence.append(
                row.directory_source.evidence(
                    f"{row.key}:programme-directory", "Official directory, not indexed coverage"
                )
            )
        profile = UniversityProfile(
            university_id=university_id,
            name=row.name,
            name_zh=academic_names().get(row.name),
            country=row.country,
            city=row.city,
            official_url=row.official_url,
            official_domains=[row.official_domain],
            degree_offerings=[row.qualification],
            subject_areas=[row.subject],
            admissions_url=row.admissions_url,
            programme_directory_url=row.programme_directory_url,
            funding_directory_url=row.funding_source.url,
            programme_resource_kind=row.programme_resource_kind,
            funding_resource_kind=row.funding_resource_kind,
            checked_at=min(row.programme_source.checked_at, row.funding_source.checked_at),
            evidence=evidence,
            coverage_note="Selected programme coverage, not a complete university directory. "
            "Degree offerings and subject areas below describe the indexed records only.",
            gaps=[*DIRECTORY_GAPS, *row.gaps],
        )
        profiles.append(profile)
        programmes.append(
            Opportunity(
                opportunity_id=programme_id,
                university_id=university_id,
                kind="programme",
                name=row.programme,
                target=ProgrammeTarget(
                    target_id=programme_id,
                    institution=row.name,
                    programme=row.programme,
                    major=row.subject,
                    qualification=row.qualification,
                    candidate_url=programme_source.url,
                    country=row.country,
                ),
                fees=[],
                evidence=[programme_source, funding_source],
                unknowns=[*DIRECTORY_GAPS, *row.gaps],
                mode="maintained",
                catalogue=CatalogueDetails(
                    subject=row.subject,
                    checked_at=profile.checked_at,
                    funding_state="information_available",
                    scope="programme",
                    verification_level="directory_snapshot",
                    application_method="Review the official programme's admissions instructions "
                    "for the intended intake before preparing an application.",
                    coverage_note="Official programme identity and degree indexed. Individual "
                    "awards, fees, deadlines and eligibility have not been verified for an intake.",
                ),
            )
        )
    validate_catalogue(profiles, programmes)
    return profiles, programmes


def validate_catalogue(
    profiles: Sequence[UniversityProfile], records: Sequence[Opportunity]
) -> None:
    """Reject orphan references, missing provenance and crossed institution sources."""
    universities = {item.university_id: item for item in profiles}
    items = {item.opportunity_id: item for item in records}
    if len(universities) != len(profiles) or len(items) != len(records):
        raise ValueError("Duplicate catalogue IDs")
    for item in records:
        university = (
            universities.get(item.university_id) if item.university_id is not None else None
        )
        if item.catalogue is None or not item.evidence:
            raise ValueError("Catalogue record lacks details or provenance")
        if item.target.target_id != item.opportunity_id:
            raise ValueError("Catalogue target identity differs from its record")
        if university is None and not (
            item.kind == "scholarship"
            and item.university_id is None
            and item.catalogue.scope in {"independent", "multi_university"}
            and item.catalogue.provider_category in {"external", "government", "consortium"}
            and item.catalogue.provider_name
            and item.catalogue.provider_url
        ):
            raise ValueError("Catalogue record lacks a university or explicit independent provider")
        if item.kind == "programme":
            assert university is not None
            host = urlsplit(str(item.target.candidate_url)).hostname or ""
            if not any(
                host == domain or host.endswith("." + domain)
                for domain in university.official_domains
            ):
                raise ValueError("Programme URL crosses its university's official domains")
            if str(item.target.candidate_url) not in {str(e.url) for e in item.evidence}:
                raise ValueError("Programme URL requires matching source evidence")
            if item.target.qualification not in university.degree_offerings:
                raise ValueError("Programme degree absent from university indexed coverage")
        if item.kind == "scholarship":
            if item.scholarship is None or item.catalogue.provider_category is None:
                raise ValueError("Award requires terms and an explicit provider category")
            if item.scholarship.scholarship_id != item.opportunity_id:
                raise ValueError("Award terms refer to another record")
            known_evidence = {source.evidence_id for source in item.evidence}
            if (
                not item.scholarship.evidence_ids
                or not set(item.scholarship.evidence_ids) <= known_evidence
            ):
                raise ValueError("Award terms require matching provenance")
            provider_host = urlsplit(str(item.catalogue.provider_url)).hostname or ""
            provider_host = provider_host.removeprefix("www.")
            # Displayed/apply destinations are part of the same trust boundary as
            # evidence. An official citation cannot bless an unrelated claim URL.
            # Current maintained awards use provider-owned portals only; a future
            # external application host needs explicitly reviewed schema support.
            award_urls = [
                item.catalogue.provider_url,
                item.target.candidate_url,
                *[source.url for source in item.evidence],
            ]
            if item.scholarship.application_url is not None:
                award_urls.append(item.scholarship.application_url)
            from study_abroad.infrastructure.sources.china_catalogue import award_source_hosts

            reference_hosts = award_source_hosts(item.opportunity_id)
            if not provider_host or any(
                url is None
                or url.scheme != "https"
                or not (
                    url.host == provider_host
                    or (url.host or "").endswith("." + provider_host)
                    or url.host in reference_hosts
                )
                for url in award_urls
            ):
                raise ValueError("Award links and evidence must use official provider HTTPS hosts")
        for linked_id in [*item.catalogue.programme_ids, *item.catalogue.funding_ids]:
            if linked_id not in items:
                raise ValueError("Catalogue has dangling programme/funding reference")
        for linked_id in item.catalogue.programme_ids:
            if items[linked_id].kind != "programme":
                raise ValueError("Programme link targets an award")
        for linked_id in item.catalogue.funding_ids:
            if items[linked_id].kind != "scholarship":
                raise ValueError("Funding link targets a programme")
    for university_id, profile in universities.items():
        if profile.coverage_status == "institution_directory":
            continue
        if not any(
            item.kind == "programme" and item.university_id == university_id for item in records
        ):
            raise ValueError("Placeholder university has no indexed programme")


def coverage_report(
    profiles: Sequence[UniversityProfile], records: Sequence[Opportunity]
) -> list[JsonObject]:
    return [
        {
            "university_id": str(profile.university_id),
            "name": profile.name,
            "country": profile.country,
            "checked_at": profile.checked_at.isoformat(),
            "programme_ids": [
                str(item.opportunity_id)
                for item in records
                if item.university_id == profile.university_id and item.kind == "programme"
            ],
            "award_ids": [
                str(item.opportunity_id)
                for item in records
                if item.university_id == profile.university_id and item.kind == "scholarship"
            ],
            "funding_coverage": profile.funding_coverage,
            "funding_directory_url": str(profile.funding_directory_url),
            "programme_directory_url": str(profile.programme_directory_url),
            "programme_resource_kind": profile.programme_resource_kind,
            "funding_resource_kind": profile.funding_resource_kind,
            "programme_names": [
                item.name
                for item in records
                if item.university_id == profile.university_id and item.kind == "programme"
            ],
            "award_names": [
                item.name
                for item in records
                if item.university_id == profile.university_id and item.kind == "scholarship"
            ],
            "sources": [source.model_dump(mode="json") for source in profile.evidence],
            "gaps": json_value(profile.gaps),
        }
        for profile in profiles
    ]


if __name__ == "__main__":
    from study_abroad.infrastructure.sources.maintained_catalogue import entries, universities

    print(json.dumps(coverage_report(universities(), entries()), ensure_ascii=False, indent=2))
