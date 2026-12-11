"""Maintained public catalogue metadata, separate from applicant eligibility."""

from datetime import date as Date
from datetime import time as Time
from typing import Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, HttpUrl, model_validator

from study_abroad.domain.models import (
    DomainModel,
    FeeEstimate,
    NonEmptyText,
    Qualification,
    Requirement,
    SourcedDetail,
    SourceEvidence,
)

FundingState = Literal[
    "unknown", "information_available", "partial_tuition", "full_tuition", "tuition_and_living"
]
AwardProvider = Literal["university", "external", "government", "consortium"]
BenefitType = Literal["full", "partial", "tuition_discount", "unknown"]


class CatalogueDeadline(SourcedDetail):
    """A scoped source date; absent year/time/zone is never silently invented."""

    label: NonEmptyText
    event: Literal["application", "funding_application", "reference", "document", "decision"]
    source_text: NonEmptyText
    date: Date | None = None
    time: Time | None = None
    timezone: NonEmptyText | None = None
    phase: Literal["opening", "closing"] | None = None

    @model_validator(mode="after")
    def explicit_time_components(self) -> Self:
        if self.time is not None and self.time.tzinfo is not None:
            raise ValueError("Store the source timezone explicitly in the timezone field")
        return self


class UniversityProfile(DomainModel):
    """Institution identity; listed degrees/subjects describe indexed coverage only."""

    university_id: UUID
    name: NonEmptyText
    name_zh: NonEmptyText | None = None
    aliases: list[NonEmptyText] = Field(default_factory=list)
    country: NonEmptyText
    city: NonEmptyText | None = None
    official_url: HttpUrl | None = None
    official_domains: list[NonEmptyText] = Field(default_factory=list)
    degree_offerings: list[Qualification] = Field(default_factory=list)
    subject_areas: list[NonEmptyText] = Field(default_factory=list)
    admissions_url: HttpUrl | None = None
    programme_directory_url: HttpUrl | None = None
    funding_directory_url: HttpUrl | None = None
    designations: list[Literal["985", "211"]] = Field(default_factory=list)
    programme_resource_kind: Literal["directory", "programme_page", "programme_brochure"] = (
        "programme_page"
    )
    funding_resource_kind: Literal[
        "directory", "programme_page", "award_page", "funding_overview"
    ] = "funding_overview"
    checked_at: AwareDatetime
    evidence: list[SourceEvidence] = Field(min_length=1)
    coverage_status: Literal["selected_programmes", "institution_directory"] = "selected_programmes"
    funding_coverage: Literal["directory_only", "indexed_awards", "unassessed"] = "directory_only"
    coverage_note: NonEmptyText
    gaps: list[NonEmptyText] = Field(default_factory=list)

    @model_validator(mode="after")
    def official_sources(self) -> Self:
        if self.coverage_status == "selected_programmes" and not all(
            (
                self.official_url,
                self.official_domains,
                self.degree_offerings,
                self.subject_areas,
                self.admissions_url,
                self.programme_directory_url,
                self.funding_directory_url,
                len(self.evidence) >= 2,
            )
        ):
            raise ValueError("Selected programme profiles require programme and funding evidence")
        if self.coverage_status == "institution_directory" and (
            self.degree_offerings or self.subject_areas
        ):
            raise ValueError("Institution-only records cannot claim indexed degrees or subjects")
        domains = [domain.casefold() for domain in self.official_domains]
        if any("/" in domain or ":" in domain or domain.startswith(".") for domain in domains):
            raise ValueError("Official domains must be bare host names")
        for url in [
            self.official_url,
            self.admissions_url,
            self.programme_directory_url,
            self.funding_directory_url,
        ]:
            if url is None:
                continue
            if url.scheme != "https" or not any(
                url.host == domain or (url.host or "").endswith("." + domain) for domain in domains
            ):
                raise ValueError("University links and evidence must use its official HTTPS hosts")
        registry_urls = (
            {
                "https://www.moe.gov.cn/srcsite/A22/s7065/200512/t20051223_82762.html",
                "https://www.moe.gov.cn/srcsite/A22/s7065/200612/t20061206_128833.html",
                "https://www.moe.gov.cn/moe_879/moe_1252/s8447/201412/t20141204_180158.html",
            }
            if self.coverage_status == "institution_directory"
            else set()
        )
        for source in self.evidence:
            url = source.url
            if str(url) in registry_urls:
                continue
            if url.scheme != "https" or not any(
                url.host == domain or (url.host or "").endswith("." + domain) for domain in domains
            ):
                raise ValueError("University evidence must use official or reviewed registry hosts")
        urls = {str(source.url) for source in self.evidence}
        if self.funding_directory_url and str(self.funding_directory_url) not in urls:
            raise ValueError("Funding directory requires its own checked provenance")
        return self


class CatalogueDetails(DomainModel):
    subject: NonEmptyText
    checked_at: AwareDatetime
    funding_state: FundingState = "unknown"
    provider_category: AwardProvider | None = None
    provider_name: NonEmptyText | None = None
    provider_url: HttpUrl | None = None
    benefit_type: BenefitType = "unknown"
    verification_level: Literal["directory_snapshot", "curated_route"] = "curated_route"
    funding_ids: list[UUID] = Field(default_factory=list)
    scope: Literal["programme", "university", "independent", "multi_university"]
    programme_ids: list[UUID] = Field(default_factory=list)
    costs: list[FeeEstimate] = Field(default_factory=list)
    requirements: list[Requirement] = Field(default_factory=list)
    applicable_scope: NonEmptyText | None = None
    identity_evidence_ids: list[UUID] = Field(default_factory=list)
    funding_evidence_ids: list[UUID] = Field(default_factory=list)
    funding_note: NonEmptyText | None = None
    application_evidence_ids: list[UUID] = Field(default_factory=list)
    application_method: NonEmptyText
    deadline: str | None = None
    deadlines: list[CatalogueDeadline] = Field(default_factory=list)
    coverage_note: NonEmptyText
    submission_supported: Literal[False] = False

    @model_validator(mode="after")
    def consistent_benefits(self) -> Self:
        if self.benefit_type == "tuition_discount" and self.funding_state not in {
            "partial_tuition",
            "unknown",
        }:
            raise ValueError("A tuition discount cannot be labelled full funding")
        if self.benefit_type == "full" and self.funding_state != "tuition_and_living":
            raise ValueError("Full funding requires evidenced tuition and living support")
        return self
