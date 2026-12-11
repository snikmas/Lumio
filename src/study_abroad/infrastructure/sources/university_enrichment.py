"""Read-only, offline university photographs and individually sourced profile facts.

No applicant database or network access. Cached values are deeply immutable and keyed
by the catalogue's stable UUIDs. Missing coverage is explicit; a photograph never
implies university endorsement, admission eligibility, or programme delivery location.
"""

from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path, PurePosixPath
from types import MappingProxyType
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import AwareDatetime, ConfigDict, Field, HttpUrl, StrictInt, model_validator

from study_abroad.domain.models import DomainModel, NonEmptyText
from study_abroad.infrastructure.sources.catalogue_data import identity

DATA_PATH = Path(__file__).with_name("data") / "university_enrichment.json"
REFERENCE_FIELDS = frozenset({"description", "founded_year", "institution_type"})
Sha256 = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
ProfileField = Literal[
    "description",
    "founded_year",
    "institution_type",
    "address",
    "official_website",
    "about_url",
    "campus_url",
    "student_life_url",
    "contact_url",
    "admissions_url",
    "campus_overview",
    "student_life_overview",
]


def _safe_https(url: HttpUrl) -> bool:
    return url.scheme == "https" and url.username is None and url.password is None


def _reference_host(url: HttpUrl) -> bool:
    return any(
        url.host == domain or (url.host or "").endswith("." + domain)
        for domain in ("wikipedia.org", "wikidata.org")
    )


@lru_cache(maxsize=1)
def _catalogue_domains() -> Mapping[UUID, tuple[str, ...]]:
    from study_abroad.infrastructure.sources.maintained_catalogue import universities

    return {p.university_id: tuple(p.official_domains) for p in universities()}


def _official_url(url: HttpUrl, domains: tuple[str, ...]) -> bool:
    return _safe_https(url) and any(
        url.host == domain or (url.host or "").endswith("." + domain) for domain in domains
    )


class EnrichmentValue(DomainModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True, frozen=True)


class EnrichmentSource(EnrichmentValue):
    key: NonEmptyText
    url: HttpUrl
    kind: Literal["official", "commons_search", "reference"]
    status: Literal["retrieved", "blocked"]
    checked_at: AwareDatetime
    detail: str

    @model_validator(mode="after")
    def reference_authority(self) -> Self:
        if not _safe_https(self.url):
            raise ValueError("Sources require approved HTTPS URLs with no credentials")
        if self.kind == "reference" and (
            self.url.scheme != "https" or not _reference_host(self.url)
        ):
            raise ValueError("Reference sources require approved HTTPS Wikipedia/Wikidata hosts")
        if self.kind == "official" and _reference_host(self.url):
            raise ValueError("Reference hosts must be labelled reference, not official")
        return self


class UniversityFact(EnrichmentValue):
    field: ProfileField
    value: NonEmptyText | StrictInt
    source_key: NonEmptyText
    additional_source_keys: tuple[NonEmptyText, ...] = ()
    excerpt: NonEmptyText
    method: Literal["official-html-excerpt", "official-page-review", "reference-page-review"]
    scope: NonEmptyText | None = None

    @model_validator(mode="after")
    def value_matches_field(self) -> Self:
        if self.field == "founded_year":
            if not isinstance(self.value, int) or not 1 <= self.value <= 2100:
                raise ValueError("A founded year must be an explicitly sourced integer year")
        elif not isinstance(self.value, str):
            raise ValueError("Profile text and URLs must be strings")
        if self.field.endswith("_url") or self.field == "official_website":
            assert isinstance(self.value, str)
            HttpUrl(self.value)
        return self


class UniversityPhoto(EnrichmentValue):
    storage: Literal["local"] = "local"
    rights_status: Literal["reusable_licensed"] = "reusable_licensed"
    id: NonEmptyText
    status: Literal["ready"]
    title: NonEmptyText
    alt: NonEmptyText
    author: NonEmptyText
    license: NonEmptyText
    license_url: HttpUrl
    source_page: HttpUrl
    image_url: HttpUrl
    local_path: NonEmptyText
    sha256: Sha256
    bytes: Annotated[int, Field(strict=True, gt=0)]
    checked_at: AwareDatetime
    subject_evidence: NonEmptyText
    verification: NonEmptyText
    local_edits: NonEmptyText

    @model_validator(mode="after")
    def reusable_commons_photo(self) -> Self:
        page = urlsplit(str(self.source_page))
        image = urlsplit(str(self.image_url))
        licence = urlsplit(str(self.license_url))
        if not _safe_https(self.source_page) or page.hostname != "commons.wikimedia.org":
            raise ValueError("Photo source must identify a Wikimedia Commons file")
        if not page.path.startswith("/wiki/File:") or not self.title.startswith("File:"):
            raise ValueError("Photo source must identify a Wikimedia Commons file")
        if not _safe_https(self.image_url) or image.hostname not in {
            "upload.wikimedia.org",
            "thumb.wikimedia.org",
        }:
            raise ValueError("Photo download must identify a Wikimedia image")
        if not _safe_https(self.license_url) or licence.hostname not in {
            "creativecommons.org",
            "commons.wikimedia.org",
        }:
            raise ValueError("Photo must retain a public reusable licence reference")
        if not self.license.startswith(("CC BY ", "CC BY-SA ", "CC0", "Public domain")):
            raise ValueError("Photo must retain a public reusable licence reference")
        path = PurePosixPath(self.local_path)
        if (
            ".." in path.parts
            or not self.local_path.startswith("/universities/gallery/")
            or path.suffix not in {".jpg", ".png"}
        ):
            raise ValueError("Photo path must remain inside the local university gallery")
        return self


class OfficialPhotoReference(EnrichmentValue):
    """Verified official image URL, not a licensed or publicly copied local asset."""

    storage: Literal["remote_reference"] = "remote_reference"
    status: Literal["remote_reference"]
    id: NonEmptyText
    title: NonEmptyText
    alt: NonEmptyText
    author: NonEmptyText
    source_page: HttpUrl
    image_url: HttpUrl
    local_path: None = None
    license_url: None = None
    rights_status: Literal["unknown", "all_rights_reserved"]
    rights_note: NonEmptyText
    sha256: Sha256
    bytes: Annotated[int, Field(strict=True, gt=0)]
    checked_at: AwareDatetime
    subject_evidence: NonEmptyText
    verification: NonEmptyText

    @model_validator(mode="after")
    def safe_reference_urls(self) -> Self:
        if not _safe_https(self.source_page) or not _safe_https(self.image_url):
            raise ValueError("Remote photo references require HTTPS URLs with no credentials")
        return self


class PhotoRejection(EnrichmentValue):
    title: NonEmptyText
    reason: NonEmptyText


class UniversityEnrichment(EnrichmentValue):
    key: NonEmptyText
    name: NonEmptyText
    photos: Annotated[tuple[UniversityPhoto | OfficialPhotoReference, ...], Field(max_length=5)]
    facts: tuple[UniversityFact, ...]
    sources: tuple[EnrichmentSource, ...]
    gaps: tuple[NonEmptyText, ...]
    photo_rejections: tuple[PhotoRejection, ...]

    @model_validator(mode="after")
    def references_and_distinct_photos(self) -> Self:
        domains = _catalogue_domains().get(self.university_id)
        if domains is None:
            raise ValueError("Unknown catalogue university identity")
        sources = {source.key: source for source in self.sources}
        if len(sources) != len(self.sources):
            raise ValueError("Source keys must be unique")
        for source in self.sources:
            if source.kind == "official" and not _official_url(source.url, domains):
                raise ValueError("Official sources must use the institution's verified hosts")
        for fact in self.facts:
            fact_source = sources.get(fact.source_key)
            if fact_source is None or fact_source.status != "retrieved":
                raise ValueError(
                    "Every profile fact needs a retrieved official source or reference"
                )
            if fact_source.kind == "reference":
                if fact.field not in REFERENCE_FIELDS or fact.method != "reference-page-review":
                    raise ValueError("References are restricted to three background fields")
            elif fact_source.kind != "official" or fact.method == "reference-page-review":
                raise ValueError("Official profile facts require official provenance and method")
            if fact.source_key in fact.additional_source_keys or len(
                set(fact.additional_source_keys)
            ) != len(fact.additional_source_keys):
                raise ValueError("Combined evidence must use distinct source keys")
            for key in fact.additional_source_keys:
                additional = sources.get(key)
                if additional is None or additional.status != "retrieved":
                    raise ValueError("Combined evidence needs retrieved source references")
                if additional.kind != fact_source.kind:
                    raise ValueError(
                        "Combined evidence must preserve official/reference distinction"
                    )
            if fact.field.endswith("_url") or fact.field == "official_website":
                assert isinstance(fact.value, str)
                if not _official_url(HttpUrl(fact.value), domains):
                    raise ValueError("Official URL fact values must use verified institution hosts")
        for values in (
            [photo.id for photo in self.photos],
            [photo.sha256 for photo in self.photos],
            [photo.title for photo in self.photos],
            [photo.local_path for photo in self.photos if photo.storage == "local"],
            [fact.field for fact in self.facts],
        ):
            if len(values) != len(set(values)):
                raise ValueError("Duplicate photo identity, local asset, or profile field")
        for photo in self.photos:
            if photo.storage == "local":
                if not photo.local_path.startswith(f"/universities/gallery/{self.key}/"):
                    raise ValueError("Photo path must belong to its university")
            elif not (
                _official_url(photo.source_page, domains)
                and _official_url(photo.image_url, domains)
            ):
                raise ValueError("Remote photo references require verified institution hosts")
        return self

    @property
    def university_id(self) -> UUID:
        return identity(f"university:{self.key}")


class _EnrichmentSnapshot(DomainModel):
    schema_version: Literal[1]
    checked_at: AwareDatetime
    universities: dict[UUID, UniversityEnrichment]

    @model_validator(mode="after")
    def stable_ids(self) -> Self:
        for university_id, row in self.universities.items():
            if university_id != row.university_id:
                raise ValueError("Enrichment UUID must match the stable catalogue identity")
            if not 3 <= len(row.photos) <= 5:
                raise ValueError("Every published university album must contain 3–5 photos")
        if self.universities.keys() != _catalogue_domains().keys():
            raise ValueError("Snapshot must cover exactly the existing catalogue universities")
        return self


def read_university_enrichment(
    university_id: UUID | str, path: Path = DATA_PATH
) -> UniversityEnrichment | None:
    """Return immutable public enrichment, or None for an unknown institution UUID."""
    key = university_id if isinstance(university_id, UUID) else UUID(university_id)
    return university_enrichments(path).get(key)


def university_enrichments(path: Path = DATA_PATH) -> Mapping[UUID, UniversityEnrichment]:
    """Read an immutable snapshot; refresh the cache when its file changes."""
    path = Path(path)
    return _read_snapshot(path, path.stat().st_mtime_ns)


@lru_cache(maxsize=2)
def _read_snapshot(path: Path, _mtime_ns: int) -> Mapping[UUID, UniversityEnrichment]:
    snapshot = _EnrichmentSnapshot.model_validate_json(path.read_bytes())
    return MappingProxyType(snapshot.universities)
