"""Search sourced directory records and indexed opportunities across Explore."""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from functools import lru_cache
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import HttpUrl, TypeAdapter

from study_abroad.application.award_filters import AwardFilters
from study_abroad.application.catalogue_award_match import AwardKey, AwardMatch
from study_abroad.application.catalogue_matching import (
    COUNTRIES,
    SUBJECTS,
    UNIVERSITY_ALIASES,
    city_query,
    city_terms,
    contains_search_terms,
    country_key,
    country_matches,
    search_key,
    subject_key,
    subject_matches,
)
from study_abroad.application.prepared_programme import prepared_programme
from study_abroad.application.programme_filters import filter_values, programme_languages
from study_abroad.application.support_views import (
    CatalogueSourceFailure,
    ExploreAward,
    ExploreFacets,
    ExploreResult,
    ExploreUniversity,
    ProgrammeView,
)
from study_abroad.application.undergraduate_programmes import reviewed_bachelor
from study_abroad.domain.academic_display import academic_names
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.programme_directory import (
    ProgrammeDirectory,
    read_programme_directory,
)
from study_abroad.infrastructure.sources.scholarship_details import (
    validated_details as read_scholarship_details,
)
from study_abroad.infrastructure.sources.scholarship_directory import (
    ScholarshipDirectory,
    read_scholarship_directory,
    scholarship_directory_counts,
)

if TYPE_CHECKING:
    from study_abroad.application.discovery import DiscoveryService

type ProgrammeRow = tuple[ProgrammeView, str | None, tuple[str | None, ...], tuple[str, ...]]


DEGREES = ("bachelor", "master", "phd", "other")
PROGRAMME_PREVIEW_LIMIT = 20
SUBJECT_LABELS = {search_key(label): label for label in SUBJECTS}
DEGREE_PREFIX = re.compile(
    r"^(?:bachelor|master|doctor)(?:'s)? (?:of|in) (?:science in |arts in |philosophy in )?"
)
DEGREE_SUFFIX = re.compile(
    r"(?:[, ]+\(?(?:b\.?s\.?c?\.?|b\.?a\.?|m\.?s\.?c?\.?|m\.?a\.?|ph\.?d\.?)\)?)$"
)
PROGRAMME_VARIANT = re.compile(
    r"\s+[-–—]\s+(?=(?:bachelor|master|doctor)\b)"
    r"|\s+and\s+(?:concentration|specialization)\b"
)
PARENTHETICAL_FOCUS = re.compile(r" \([^()]+\)$")
LOCALIZED_SUBJECTS = {
    search_key(alias): search_key(label)
    for label, aliases in SUBJECTS.items()
    for alias in aliases
    if re.search(r"[\u3400-\u9fff]", alias)
}
LOCALIZED_SUBJECT = re.compile(
    "|".join(re.escape(alias) for alias in sorted(LOCALIZED_SUBJECTS, key=len, reverse=True))
)


@lru_cache(maxsize=4096)
def _directory_subject(name: str) -> str | None:
    """Use an explicit title or degree-decorated title matching a reviewed term."""
    title = DEGREE_PREFIX.sub("", search_key(name))
    # Explicit focus and degree suffixes do not change the named subject before them.
    title = PROGRAMME_VARIANT.split(title, maxsplit=1)[0]
    title = DEGREE_SUFFIX.sub("", title).strip()
    direct = SUBJECT_LABELS.get(subject_key(title))
    return direct or SUBJECT_LABELS.get(subject_key(PARENTHETICAL_FOCUS.sub("", title)))


def _display_subject(value: str) -> str:
    return SUBJECT_LABELS.get(subject_key(value), value)


_search_value = lru_cache(maxsize=65536)(search_key)


def _text_matches(terms: Sequence[str], *values: str | None) -> bool:
    available = " ".join(_search_value(value) for value in values if value)
    return contains_search_terms(terms, available)


@lru_cache(maxsize=65536)
def _programme_search_value(value: str | None) -> str:
    # Translate reviewed labels in queries and searchable source text. Tagging
    # remains separate: a partial title match is evidence for search, not a facet.
    return LOCALIZED_SUBJECT.sub(
        lambda match: f" {LOCALIZED_SUBJECTS[match[0]]} ", _search_value(value)
    )


def _programme_matches(terms: Sequence[str], *values: str | None) -> bool:
    available = " ".join(_programme_search_value(value) for value in values if value)
    return contains_search_terms(terms, available)


def _url(link: HttpUrl | None) -> str | None:
    return str(link) if link else None


@dataclass(frozen=True, eq=False)
class _SnapshotKey[D: (ProgrammeDirectory, ScholarshipDirectory)]:
    """Use the validated snapshot object's identity as its data revision."""

    directory: D

    def __hash__(self) -> int:
        return id(self.directory)

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, _SnapshotKey):
            return NotImplemented
        return self.directory is other.directory


@lru_cache(maxsize=256)
def _programme_rows(snapshot: _SnapshotKey[ProgrammeDirectory]) -> tuple[ProgrammeRow, ...]:
    directory = snapshot.directory
    sources = {source.key: source for source in directory.sources}
    rows: list[ProgrammeRow] = []
    for row in directory.programmes:
        source = sources[row.source_key]
        campuses = city_terms(row.campus)
        rows.append(
            (
                {
                    "name_en": row.name_en,
                    "name_zh": row.name_zh,
                    "name": row.name,
                    "campus": row.campus,
                    "unit": row.unit,
                    "languages": row.languages,
                    "campus_aliases": list(campuses[1:]),
                    "levels": list(
                        dict.fromkeys(
                            level for level in (row.level, *row.additional_levels) if level
                        )
                    ),
                    "url": _url(row.url),
                    "source_key": source.key,
                    "source_url": str(source.url),
                    "applicant_scope": row.applicant_scope,
                    "admissions_note": row.admissions_note,
                    "checked_on": source.checked_on.isoformat(),
                    "source_scope": source.scope,
                    "opportunity_id": None,
                },
                _directory_subject(row.name),
                (row.unit, *campuses),
                tuple(row.languages),
            )
        )
    return tuple(rows)


def _curated_programme(item: Opportunity) -> ProgrammeRow:
    target = item.target
    subject = item.catalogue.subject if item.catalogue else target.major
    campuses = city_terms(target.campus)
    return (
        {
            "name": item.name,
            "name_en": item.name_en,
            "name_zh": item.name_zh,
            "levels": [target.qualification] if target.qualification else [],
            "campus": target.campus,
            "campus_aliases": list(campuses[1:]),
            "url": str(target.candidate_url),
            "source_key": None,
            "source_url": str(target.candidate_url),
            "applicant_scope": None,
            "admissions_note": None,
            "opportunity_id": str(item.opportunity_id),
        },
        _display_subject(subject) if subject else None,
        (target.programme, target.major, *campuses),
        (),
    )


def _programme_identity(row: ProgrammeView) -> tuple[str, str, tuple[str, ...], str]:
    return (
        search_key(row["name"]),
        (row["url"] or "").rstrip("/"),
        tuple(row["levels"]),
        search_key(row.get("campus")),
    )


def _country_options(service: DiscoveryService) -> list[str]:
    destinations = {
        country_key(profile.country): profile.country
        for profile in service.university_profiles.values()
    }
    for item in service.catalogue.values():
        destination = item.target.country
        key = country_key(destination)
        if key in COUNTRIES:
            destinations.setdefault(key, COUNTRIES[key][0])
    return sorted(destinations.values(), key=search_key)


def reviewed_programmes(university_id: UUID) -> list[ProgrammeView]:
    """Return the same independent routes and teaching languages for both catalogue views."""
    routes: list[ProgrammeView] = []
    if bachelor := reviewed_bachelor(university_id):
        routes.append({**bachelor, "languages": ["English"]})
    if master := prepared_programme(university_id):
        routes.append({**master, "languages": ["Chinese", "English"]})
    return routes


def _university_groups(
    service: DiscoveryService,
    country: str,
    selected_id: UUID | None,
    failures: list[CatalogueSourceFailure],
) -> Iterator[tuple[JsonObject | None, str | None, list[ProgrammeRow], int | None]]:
    award_counts = scholarship_directory_counts(service.university_profiles.values())
    summaries = {row["university_id"]: json_object(row) for row in service.universities()}
    curated: dict[UUID | None, list[Opportunity]] = {}
    for item in service.catalogue.values():
        if item.kind == "programme":
            curated.setdefault(item.university_id, []).append(item)
    for university_id, profile in service.university_profiles.items():
        indexed_rows = curated.pop(university_id, [])
        if selected_id and university_id != selected_id:
            continue
        if not country_matches(country, profile.country):
            continue
        try:
            directory = read_programme_directory(profile, copy=False)
            directory_count: int | None = len(directory.programmes)
        except (OSError, ValueError):
            failures.append(
                {
                    "university_id": str(university_id),
                    "university_name": profile.name,
                    "directory": "programmes",
                }
            )
            directory = ProgrammeDirectory(sources=[], programmes=[])
            directory_count = None
        rows: list[ProgrammeRow] = [
            (row, "Computer Science", (row["intake"],), tuple(row["languages"]))
            for row in reviewed_programmes(university_id)
        ]
        rows.extend(_programme_rows(_SnapshotKey(directory)))
        # An explicitly restricted directory route must retain that restriction even
        # if an indexed opportunity uses the same official link and degree.
        directory_indices = {
            _programme_identity(row): index
            for index, (row, _, _, _) in enumerate(rows)
            if row["url"]
        }
        for item in indexed_rows:
            row, subject, extra, languages = _curated_programme(item)
            index = directory_indices.get(_programme_identity(row))
            if index is None:
                rows.append((row, subject, extra, languages))
            else:
                directory_row, directory_subject, directory_extra, directory_languages = rows[index]
                rows[index] = (
                    {
                        **directory_row,
                        "opportunity_id": row["opportunity_id"],
                        "name_en": directory_row.get("name_en") or row.get("name_en"),
                        "name_zh": directory_row.get("name_zh") or row.get("name_zh"),
                    },
                    subject or directory_subject,
                    (*directory_extra, *extra),
                    directory_languages or languages,
                )
        summary = summaries.get(str(university_id)) or {
            **profile.model_dump(mode="json"),
            "programme_ids": [],
            "award_ids": [],
            "programme_count": 0,
            "award_count": 0,
        }
        summary["scholarship_directory_count"] = award_counts.get(university_id)
        yield summary, profile.country, rows, directory_count
    for remaining_id, items in curated.items():
        if selected_id and remaining_id != selected_id:
            continue
        if remaining_id is not None:
            summary = summaries[str(remaining_id)]
            destination = TypeAdapter(str | None).validate_python(summary["country"])
            if country_matches(country, destination):
                yield summary, destination, list(map(_curated_programme, items)), None
        else:
            for item in items:
                destination = item.target.country
                if country_matches(country, destination):
                    yield None, destination, [_curated_programme(item)], None


def subject_choices(value: str | None) -> tuple[str, ...]:
    """Current shelves use a pipe. Retain comma-separated aliases from previous links."""
    if not value:
        return ()
    if "|" in value or value in SUBJECTS:
        return tuple(label.strip() for label in value.split("|") if label.strip())
    return filter_values(value)


def _university_results(
    service: DiscoveryService,
    query: Sequence[str],
    country: str,
    degree: str | None,
    subject: str | None,
    university_id: UUID | None,
    programme_offset: int,
    failures: list[CatalogueSourceFailure],
    language: str | None = None,
) -> tuple[list[ExploreUniversity], ExploreFacets]:
    degree_filters = set(filter_values(degree))
    subject_filters = subject_choices(subject)
    language_filters = set(filter_values(language))
    degrees: set[str] = set()
    subjects: set[str] = set()
    languages: set[str] = set()
    results: list[tuple[tuple[bool, str], ExploreUniversity]] = []
    translations = academic_names()
    for university, destination, rows, directory_count in _university_groups(
        service, country, university_id, failures
    ):
        identity = (
            (
                TypeAdapter(str | None).validate_python(university["name"]),
                TypeAdapter(str | None).validate_python(university.get("name_zh")),
                *city_terms(TypeAdapter(str | None).validate_python(university.get("city"))),
                *TypeAdapter(list[str]).validate_python(university.get("aliases", [])),
            )
            if university
            else ()
        )
        aliases = UNIVERSITY_ALIASES.get(identity[0] or "", ()) if identity else ()
        institution_terms = (
            *identity,
            *aliases,
            *COUNTRIES.get(country_key(destination), (destination,)),
        )
        institution_match = _programme_matches(query, *institution_terms)
        matches: list[ProgrammeView] = []
        for row, row_subject, extra, recorded_languages in rows:
            degrees.update(row["levels"])
            languages.update(programme_languages(recorded_languages))
            if row_subject:
                subjects.add(row_subject)
            if degree_filters and not degree_filters.intersection(row["levels"]):
                continue
            if subject_filters and (
                not row_subject
                or not any(subject_matches(value, row_subject) for value in subject_filters)
            ):
                continue
            if language_filters and not language_filters.intersection(
                programme_languages(recorded_languages)
            ):
                continue
            if query and not _programme_matches(
                query,
                *institution_terms,
                row["name"],
                translations.get(row["name"]),
                row.get("name_en"),
                row.get("name_zh"),
                *extra,
                row_subject,
                *(SUBJECTS.get(row_subject, ()) if row_subject else ()),
            ):
                continue
            matches.append(row)
        if matches or (
            university and not degree and not subject and not language and institution_match
        ):
            results.append(
                (
                    (
                        not any(
                            row.get("tuition_waiver") or row.get("preparation_route")
                            for row in matches
                        ),
                        search_key(
                            TypeAdapter(str | None).validate_python(university["name"])
                            if university
                            else matches[0]["name"]
                        ),
                    ),
                    {
                        "university": {
                            **university,
                            "programme_directory_count": directory_count,
                        }
                        if university
                        else None,
                        "country": destination,
                        "programme_contributed_match": bool(
                            matches
                            and (
                                degree
                                or subject
                                or language
                                or not institution_match
                                or not university
                            )
                        ),
                        "matching_opportunity_ids": [
                            row["opportunity_id"] for row in matches if row["opportunity_id"]
                        ],
                        "indexed_campus_aliases": {
                            row["opportunity_id"]: row.get("campus_aliases", [])
                            for row in matches
                            if row["opportunity_id"] and row.get("campus_aliases")
                        },
                        "restricted_opportunity_ids": [
                            row["opportunity_id"]
                            for row in matches
                            if row["opportunity_id"]
                            and row["applicant_scope"]
                            in {"domestic_only", "not_listed_for_international"}
                        ],
                        "matching_programme_offset": programme_offset,
                        "matching_programmes": matches[
                            programme_offset : programme_offset + PROGRAMME_PREVIEW_LIMIT
                        ],
                        "matching_programme_count": len(matches),
                    },
                )
            )
    results.sort(key=lambda result: result[0])
    return [result for _, result in results], {
        "degrees": [degree for degree in DEGREES if degree in degrees],
        "subjects": sorted(subjects, key=search_key),
        "languages": sorted(languages),
    }


@lru_cache(maxsize=256)
def _scholarship_rows(
    snapshot: _SnapshotKey[ScholarshipDirectory],
    university_id: str,
    university_name: str,
    country: str,
) -> tuple[tuple[AwardKey, AwardMatch], ...]:
    directory = snapshot.directory
    checked_on = directory.checked_on.isoformat()
    rows = []
    for listing in directory.awards:
        url = str(listing.url)
        key = (_search_value(listing.title), url.rstrip("/"), university_id)
        rows.append(
            (
                key,
                AwardMatch(
                    listing.title,
                    url,
                    university_id,
                    university_name,
                    listing.destination_country if listing.destination_is_external else country,
                    listing.checked_on.isoformat() if listing.checked_on else checked_on,
                    listing,
                    title_en=listing.title_en,
                    title_zh=listing.title_zh,
                    listing_country=country,
                    scope_levels=frozenset(listing.scope_levels),
                ),
            )
        )
    return tuple(rows)


def _scholarship_results(
    service: DiscoveryService,
    query: Sequence[str],
    country: str,
    filters: AwardFilters | None,
    failures: list[CatalogueSourceFailure],
) -> list[tuple[AwardKey, AwardMatch]]:
    today = service.clock().date()
    awards: dict[AwardKey, AwardMatch] = {}
    indexed = {
        (
            _search_value(item.name),
            str(item.target.candidate_url).rstrip("/"),
            str(item.university_id) if item.university_id else "",
        ): item
        for item in service.catalogue.values()
        if item.kind == "scholarship"
    }
    translations = academic_names()
    for profile in service.university_profiles.values():
        try:
            directory = read_scholarship_directory(profile)
        except (OSError, ValueError):
            failures.append(
                {
                    "university_id": str(profile.university_id),
                    "university_name": profile.name,
                    "directory": "scholarships",
                }
            )
            continue
        if directory is None:
            continue
        rows = _scholarship_rows(
            _SnapshotKey(directory), str(profile.university_id), profile.name, profile.country
        )
        candidates = []
        for key, award in rows:
            curated = indexed.pop(key, None)
            if not country_matches(country, award.country):
                continue
            if query and not _text_matches(
                query,
                award.title,
                award.title_en,
                award.title_zh,
                translations.get(award.title),
                profile.name,
                profile.name_zh,
                *city_terms(profile.city),
                *profile.aliases,
                *UNIVERSITY_ALIASES.get(profile.name, ()),
                curated.name_en if curated else None,
                curated.name_zh if curated else None,
                curated.target.institution if curated else None,
            ):
                continue
            candidates.append((key, award, curated))
        if not candidates:
            continue
        try:
            details = {
                (row.title, str(row.url), str(row.source_url)): row
                for row in read_scholarship_details(profile)
            }
            missing_status = "not_indexed"
        except (OSError, ValueError):
            details = {}
            missing_status = "unavailable"
        for key, award, curated in candidates:
            detail = details.get(
                (
                    award.title,
                    award.url,
                    str(award.listing.source_url) if award.listing else award.url,
                )
            )
            if detail:
                award = award._replace(
                    detail=detail,
                    details_status="available",
                )
            elif missing_status == "unavailable":
                award = award._replace(details_status=missing_status)
            awards[key] = award.with_opportunity(curated, today) if curated else award
    for key, item in indexed.items():
        host = service.university_profiles.get(item.university_id) if item.university_id else None
        destination = host.country if host else item.target.country
        if not host and country_key(destination) not in COUNTRIES:
            destination = None
        if not country_matches(country, destination):
            continue
        if query and not _text_matches(
            query,
            item.name,
            item.name_en,
            item.name_zh,
            translations.get(item.name),
            item.target.institution,
            host.name if host else None,
            host.name_zh if host else None,
            *city_terms(host.city if host else None),
            *(host.aliases if host else ()),
            *(UNIVERSITY_ALIASES.get(host.name, ()) if host else ()),
        ):
            continue
        awards[key] = AwardMatch(
            item.name,
            str(item.target.candidate_url),
            key[2] or None,
            host.name if host else item.target.institution if item.university_id else None,
            destination,
            item.catalogue.checked_at.date().isoformat() if item.catalogue else None,
        ).with_opportunity(item, today)
    filters = filters or AwardFilters()
    results = sorted((key, row) for key, row in awards.items() if row.matches(filters, today))
    if filters.sort == "deadline":
        results.sort(key=lambda pair: pair[1].closing or date.max)
    elif filters.sort == "amount":
        # Compare only within a currency and period.
        def amount_key(pair: tuple[AwardKey, AwardMatch]) -> tuple[str, str, Decimal]:
            benefit = pair[1].benefit
            return (benefit[0], benefit[1], -benefit[2]) if benefit else ("~", "", Decimal(0))

        results.sort(key=amount_key)
    if filters.sort is None:
        results.sort(
            key=lambda pair: not bool(pair[1].listing and pair[1].listing.reviewed_programme)
        )
    results.sort(key=lambda pair: pair[1].past(today))
    return results


def explore(
    service: DiscoveryService,
    *,
    tab: str,
    query: str = "",
    country: str | None = None,
    degree: str | None = None,
    subject: str | None = None,
    offset: int = 0,
    limit: int = 25,
    university_id: UUID | None = None,
    programme_offset: int = 0,
    language: str | None = None,
    award_filters: AwardFilters | None = None,
) -> ExploreResult:
    destination = country or ""
    query = city_query(query)
    failures: list[CatalogueSourceFailure] = []
    if tab == "universities":
        universities, facets = _university_results(
            service,
            _programme_search_value(query).split(),
            destination,
            degree,
            subject,
            university_id,
            programme_offset,
            failures,
            language,
        )
        page: list[ExploreUniversity] | list[ExploreAward] = universities[offset : offset + limit]
        total = len(universities)
    else:
        awards = _scholarship_results(
            service, search_key(query).split(), destination, award_filters, failures
        )
        page = [row.result(key, award_filters) for key, row in awards[offset : offset + limit]]
        total = len(awards)
        facets = {"degrees": [], "subjects": [], "languages": []}
        facets["indexed_amount_count"] = sum(row.benefit is not None for _, row in awards)
    return {
        "items": page,
        "total": total,
        "offset": offset,
        "limit": limit,
        "facets": {**facets, "countries": _country_options(service)},
        "coverage": {"complete": not failures, "unavailable_sources": failures},
    }
