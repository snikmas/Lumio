"""Source-backed public funding details, joined to the maintained award directory."""

from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, HttpUrl, JsonValue, model_validator

from study_abroad.domain.discovery import UniversityProfile
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.domain.models import DomainModel, NonEmptyText
from study_abroad.infrastructure.sources.catalogue_data import identity
from study_abroad.infrastructure.sources.programme_directory import check_official_urls
from study_abroad.infrastructure.sources.reviewed_undergraduate import reviewed_bachelor
from study_abroad.infrastructure.sources.scholarship_directory import (
    DIRECTORY_HOSTS,
    ListedScholarship,
    ScholarshipDirectory,
    read_scholarship_directory,
    reviewed_award_scope,
)

DATA_PATH = Path(__file__).with_name("data") / "scholarship_details.json"


class ScholarshipProvenance(DomainModel):
    url: HttpUrl
    source_url: HttpUrl
    checked_on: date
    evidence_kind: Literal[
        "official_page_reader_reviewed",
        "official_page_link",
        "official_page_heading",
        "official_body_label",
        "official_body_named_scheme",
    ]
    evidence_quote: NonEmptyText
    facts: dict[str, JsonValue] = Field(default_factory=dict)
    source_document_context: JsonValue = None
    source_body_sha256: Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")] | None = None


class ScholarshipDetail(DomainModel):
    university_id: NonEmptyText
    title: NonEmptyText
    url: HttpUrl
    source_url: HttpUrl
    checked_on: date
    published_title_years: list[Annotated[str, Field(pattern=r"^[0-9]{4}$")]]
    call_status: NonEmptyText
    scope_note: NonEmptyText
    # A verified external listing must not inherit the listing university's destination.
    # False preserves the directory's host association; it does not establish eligibility.
    destination_is_external: bool = False
    destination_country: NonEmptyText | None = None
    provenance: list[ScholarshipProvenance] = Field(min_length=1)
    reviewed_facts: dict[str, JsonValue] = Field(default_factory=dict)
    scholarship_family_key: NonEmptyText

    @model_validator(mode="after")
    def primary_source_is_supported(self) -> Self:
        primary = [
            p for p in self.provenance if p.source_url == self.source_url and p.url == self.url
        ]
        if not primary:
            raise ValueError("Scholarship details require primary-source provenance")
        if self.reviewed_facts and not any(p.facts == self.reviewed_facts for p in primary):
            raise ValueError("Reviewed scholarship facts must match their primary-source evidence")
        return self


class ScholarshipDetailSnapshot(DomainModel):
    schema_version: Literal[1]
    checked_on: date
    note: NonEmptyText
    publication_stage: NonEmptyText
    awards: list[ScholarshipDetail]

    @model_validator(mode="after")
    def distinct_families(self) -> Self:
        keys = {(row.university_id, row.scholarship_family_key) for row in self.awards}
        if len(keys) != len(self.awards):
            raise ValueError("Duplicate university scholarship detail family")
        return self


def public_scholarship_detail(row: ScholarshipDetail) -> JsonObject:
    """Expose display facts and citations without duplicating the audit evidence."""
    return json_object(
        row.model_dump(
            mode="json",
            exclude={
                "provenance": {"__all__": {"facts", "evidence_quote", "source_document_context"}}
            },
        )
    )


@lru_cache(maxsize=2)
def _snapshot(path: Path, _mtime_ns: int) -> ScholarshipDetailSnapshot:
    return ScholarshipDetailSnapshot.model_validate_json(path.read_bytes())


@lru_cache(maxsize=2)
def _university_index(path: Path, _mtime_ns: int) -> dict[UUID, tuple[ScholarshipDetail, ...]]:
    indexed: dict[UUID, list[ScholarshipDetail]] = {}
    for row in _snapshot(path, _mtime_ns).awards:
        university_id = identity(f"university:{row.university_id}")
        indexed.setdefault(university_id, []).append(row)
    return {key: tuple(rows) for key, rows in indexed.items()}


def read_scholarship_details(
    profile: UniversityProfile, path: Path = DATA_PATH
) -> list[ScholarshipDetail]:
    """Return independent values; missing evidence does not imply no funding exists."""
    return [row.model_copy(deep=True) for row in validated_details(profile, path)]


def validated_details(
    profile: UniversityProfile, path: Path = DATA_PATH
) -> tuple[ScholarshipDetail, ...]:
    """Shared snapshot for read-only search. Serialize only selected rows at the boundary."""
    path = Path(path)
    if not path.exists():
        return ()
    rows = _university_index(path, path.stat().st_mtime_ns).get(profile.university_id, ())
    directory = read_scholarship_directory(profile)
    listed = (
        {(row.title, row.url, row.source_url): row for row in directory.awards} if directory else {}
    )
    if path == DATA_PATH:
        reviewed = _reviewed_detail(profile, directory)
        if reviewed is not None:
            rows = tuple(row for row in rows if row.title != reviewed.title) + (reviewed,)
    for row in rows:
        if (row.title, row.url, row.source_url) not in listed:
            raise ValueError("Scholarship detail must match an award in its university directory")
        listing = listed[(row.title, row.url, row.source_url)]
        for field in ("checked_on", "scope_note", "call_status"):
            value = getattr(listing, field)
            if value is not None and value != getattr(row, field):
                raise ValueError("Scholarship detail context must match its directory listing")
        if (
            listing.destination_is_external != row.destination_is_external
            or listing.destination_country != row.destination_country
        ):
            raise ValueError("Scholarship detail destination must match its directory listing")
        check_official_urls(
            tuple(profile.official_domains),
            [
                row.url,
                row.source_url,
                *(url for p in row.provenance for url in (p.url, p.source_url)),
            ],
            exact_hosts=DIRECTORY_HOSTS.get(row.university_id, frozenset()),
        )
    return rows


def _reviewed_detail(
    profile: UniversityProfile, directory: ScholarshipDirectory | None
) -> ScholarshipDetail | None:
    route = reviewed_bachelor(profile.university_id)
    if route is None or directory is None:
        return None
    offer = route["tuition_waiver"]
    listing = next(row for row in directory.awards if row.title == offer["award"])
    facts: dict[str, JsonValue] = {
        "scope": {
            "programme": route["name"],
            "qualification": "bachelor",
            "intake": route["intake"],
            "teaching_language": "English",
            "programme_url": route["url"],
        },
        "benefit": "Conditional full tuition waiver; living costs and other fees remain payable.",
        "benefit_zh": "有条件免除全额学费；生活费及其他费用仍需自付。",
        "scope_note_zh": (
            f"面向 {route['intake']} 学年 {route['name_zh']} 本科国际申请者。"
            "仅核对所列学费减免档次；申请资格、评选及续期条件须进一步确认。"
            "生活费及其他费用仍需自付。"
        ),
        "application_deadline_iso": offer["award_close"],
        "published_terms": offer["terms"],
        "published_terms_zh": offer["terms_zh"],
        "requirements": offer["next_check"],
        "requirements_zh": offer["next_check_zh"],
    }
    return ScholarshipDetail(
        university_id=directory.university_id,
        title=listing.title,
        url=listing.url,
        source_url=listing.source_url,
        checked_on=date.fromisoformat(route["checked_on"]),
        published_title_years=[],
        call_status="published_deadline_not_passed_open_status_not_independently_confirmed",
        scope_note=reviewed_award_scope(route),
        scholarship_family_key=f"international-cs-bachelor-{route['intake']}",
        reviewed_facts=facts,
        provenance=[
            ScholarshipProvenance(
                url=listing.url,
                source_url=listing.source_url,
                checked_on=date.fromisoformat(route["checked_on"]),
                evidence_kind="official_page_reader_reviewed",
                evidence_quote="Maintainer paraphrase from the reviewed bachelor route: "
                + offer["terms"],
                facts=facts,
            )
        ],
    )


def scholarship_closing(
    listing: ListedScholarship | None,
    detail: ScholarshipDetail | None,
    indexed: date | None = None,
) -> date | None:
    """Only an unambiguous calendar date can be used for this specific listing."""
    dates = {value for value in (listing.closes_on if listing else None, indexed) if value}
    if detail:
        for key in ("application_deadline_iso", "closes_on"):
            raw = detail.reviewed_facts.get(key)
            if not isinstance(raw, str) or len(raw) != 10:
                continue
            try:
                parsed = date.fromisoformat(raw)
            except ValueError:
                continue
            if parsed.isoformat() == raw:
                dates.add(parsed)
    return next(iter(dates)) if len(dates) == 1 else None


def dated_directory(
    directory: ScholarshipDirectory, details: list[ScholarshipDetail]
) -> ScholarshipDirectory:
    by_key = {(d.title, d.url, d.source_url): d for d in details}
    awards = []
    for row in directory.awards:
        detail = by_key.get((row.title, row.url, row.source_url))
        closing = scholarship_closing(row, detail)
        awards.append(row.model_copy(update={"closes_on": closing}))
    return directory.model_copy(update={"awards": awards})
