"""Reviewed China institution identities and bounded scholarship summaries.

No network access, programme fabrication, eligibility decision or application on load.
The 112 historical 211 entries map to 115 independent institutions; 985 is a subset.
"""

from datetime import date, datetime
from pathlib import Path
from typing import Literal, Self
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import AwareDatetime, Field, HttpUrl, TypeAdapter, model_validator

from study_abroad.domain.discovery import CatalogueDeadline, CatalogueDetails, UniversityProfile
from study_abroad.domain.models import (
    DomainModel,
    EvidenceState,
    NonEmptyText,
    ProgrammeTarget,
    ScholarshipBenefit,
    ScholarshipOpportunity,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import Opportunity

DATA = Path(__file__).with_name("data")
CHECKED_AT = "2026-12-01T00:00:00+08:00"
# The existing official homepage announces www.xzu.edu.cn and retirement of
# the old domain on 2029-07-01. Keep both identities during the transition.
OFFICIAL_DOMAIN_MIGRATIONS = {
    "cn-tibet": ("xzu.edu.cn", "https://www.utibet.edu.cn/", "2026-12-05T00:00:00+08:00"),
}


def identity(key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"study-abroad-cn:catalogue:{key}")


def evidence(
    key: str,
    url: str | HttpUrl,
    summary: str,
    scope: str,
    checked_at: str | datetime = CHECKED_AT,
) -> SourceEvidence:
    return SourceEvidence(
        evidence_id=identity(f"evidence:china:{key}:2026-12-01"),
        url=HttpUrl(url) if isinstance(url, str) else url,
        excerpt=summary,
        applicable_scope=scope,
        checked_at=datetime.fromisoformat(checked_at)
        if isinstance(checked_at, str)
        else checked_at,
        source_version="official-public-source-review:2026-12-01",
        mode=SourceMode.LIVE,
    )


class Institution(DomainModel):
    key: NonEmptyText
    name: NonEmptyText
    name_zh: NonEmptyText
    historical_name: NonEmptyText
    official_domain: NonEmptyText
    official_url: HttpUrl | None
    homepage_checked: bool
    designations: list[Literal["985", "211"]]
    military: bool
    city: NonEmptyText
    city_source_url: HttpUrl
    city_checked_at: AwareDatetime


class InstitutionSnapshot(DomainModel):
    schema_version: Literal[1]
    checked_at: AwareDatetime
    counting_note: NonEmptyText
    project_211_source: HttpUrl
    project_985_source: HttpUrl
    separate_institutions_source: HttpUrl
    profiles: list[Institution]

    @model_validator(mode="after")
    def coverage(self) -> Self:
        if len(self.profiles) != 115 or len({r.key for r in self.profiles}) != 115:
            raise ValueError("China snapshot must contain 115 distinct institutions")
        if len({r.historical_name for r in self.profiles}) != 112:
            raise ValueError("China snapshot must reconcile to 112 historical 211 entries")
        if sum("985" in r.designations for r in self.profiles) != 39:
            raise ValueError("China snapshot must contain the 39 Project 985 institutions")
        for row in self.profiles:
            if "211" not in row.designations or len(set(row.designations)) != len(row.designations):
                raise ValueError("Every institution must have a distinct 211 designation")
            if row.homepage_checked != bool(row.official_url):
                raise ValueError("Only checked homepages may be published")
        return self


def china_universities(path: Path = DATA / "china_universities.json") -> list[UniversityProfile]:
    snapshot = InstitutionSnapshot.model_validate_json(Path(path).read_bytes())
    profiles = []
    for row in snapshot.profiles:
        scope = "Historical institution identity/designation; international admission unassessed"
        sources = [
            evidence(
                f"{row.key}:211",
                snapshot.project_211_source,
                f"Ministry of Education Project 211 list: {row.historical_name}.",
                scope,
                snapshot.checked_at,
            )
        ]
        if "985" in row.designations:
            sources.append(
                evidence(
                    f"{row.key}:985",
                    snapshot.project_985_source,
                    f"Ministry of Education Project 985 list: {row.historical_name}.",
                    scope,
                    snapshot.checked_at,
                )
            )
        if row.historical_name in {"中国矿业大学", "中国地质大学", "中国石油大学"}:
            sources.append(
                evidence(
                    f"{row.key}:independent",
                    snapshot.separate_institutions_source,
                    "Ministry explanation: the Beijing and regional institutions "
                    "operate as separate legal entities but share one 211 entry.",
                    scope,
                    snapshot.checked_at,
                )
            )
        if row.official_url:
            sources.append(
                evidence(
                    f"{row.key}:homepage",
                    row.official_url,
                    f"Official university homepage identifies {row.name_zh}.",
                    "Institution identity only",
                    snapshot.checked_at,
                )
            )
        migration = OFFICIAL_DOMAIN_MIGRATIONS.get(row.key)
        if migration:
            new_domain, announcement, checked_at = migration
            sources.append(
                SourceEvidence(
                    evidence_id=identity(f"evidence:china:{row.key}:domain-migration:2026-12-05"),
                    url=HttpUrl(announcement),
                    excerpt="The university's existing homepage announces www.xzu.edu.cn "
                    "as its new domain and retirement of the old domain on 2029-07-01.",
                    applicable_scope="Institution website identity only; no admissions conclusion",
                    checked_at=datetime.fromisoformat(checked_at)
                    if isinstance(checked_at, str)
                    else checked_at,
                    source_version="official-public-source-review:2026-12-05",
                    mode=SourceMode.LIVE,
                )
            )
        gaps = [
            "Programme directory coverage is reported separately. Teaching languages, "
            "intakes and international admission requirements need a route-specific check."
        ]
        # City lookup provenance is retained in the maintained snapshot, separate
        # from the official-only admissions evidence trust boundary.
        if row.military:
            gaps.append(
                "Military institution: ordinary international admission and scholarship "
                "access are unverified. Do not assume an open civilian application route."
            )
        if not row.homepage_checked:
            gaps.append(
                "Homepage verification was unavailable; identity is sourced from the "
                "Ministry list. No verified university website link is supplied."
            )
        profiles.append(
            UniversityProfile(
                university_id=identity(f"university:{row.key}"),
                name=row.name,
                name_zh=row.name_zh,
                aliases=list(
                    dict.fromkeys(
                        [
                            row.historical_name,
                            row.name_zh,
                            *[f"Project {x}" for x in row.designations],
                            *row.designations,
                        ]
                    )
                ),
                country="China",
                city=row.city,
                official_url=row.official_url,
                official_domains=[row.official_domain, *([new_domain] if migration else [])],
                designations=row.designations,
                checked_at=snapshot.checked_at,
                evidence=sources,
                coverage_status="institution_directory",
                funding_coverage="unassessed",
                coverage_note="Institution identity and historical 985/211 designation. "
                "Separate directory listings, where available, do not establish a "
                "programme intake or applicant eligibility. "
                "Scholarships, where listed separately, have their own conditions.",
                gaps=gaps,
            )
        )
    return profiles


# Official guidance can be hosted by an administering university or government,
# separately from the national funder. Allow only the reviewed hosts for that award.
REFERENCE_HOSTS = {
    "csc-bilateral": {"english.shanghai.gov.cn"},
    "csc-university": {"english.shanghai.gov.cn"},
    "chinese-language-teachers-2026": {"sie.zjgsu.edu.cn"},
    "zhejiang-government": {"sie.zjgsu.edu.cn"},
    "jiangsu-jasmine-seu": {"cis.seu.edu.cn"},
    "nanjing-government-seu": {"cis.seu.edu.cn"},
    "fujian-government-xmu-2027": {"admissions.xmu.edu.cn"},
    "tianjin-government-nankai-2027": {"ensie.nankai.edu.cn"},
    "guangdong-government-scut": {"www.scut.edu.cn"},
}


def award_source_hosts(award_id: UUID) -> set[str] | frozenset[str]:
    return next(
        (
            hosts
            for key, hosts in REFERENCE_HOSTS.items()
            if identity(f"award:china:{key}") == award_id
        ),
        frozenset(),
    )


class AwardSnapshot(DomainModel):
    key: NonEmptyText
    name: NonEmptyText
    name_zh: NonEmptyText
    level: Literal["national", "provincial", "municipal", "university", "host_network"]
    provider: NonEmptyText
    provider_category: Literal["government", "university", "consortium"]
    provider_url: HttpUrl
    source_url: HttpUrl
    host_scope: NonEmptyText
    university_key: NonEmptyText | None = None
    university_name: NonEmptyText | None = None
    benefit: NonEmptyText
    benefit_period: Literal["academic_year", "once", "programme"] | None = None
    conditions: list[NonEmptyText] = Field(min_length=1)
    application: NonEmptyText
    intake: NonEmptyText | None = None
    deadline: NonEmptyText | None = None
    deadline_date: str | None = None
    deadline_timezone: str | None = None
    call_status: Literal["overview", "published_call", "past_call"] = "overview"


def china_award_snapshots() -> list[AwardSnapshot]:
    return TypeAdapter(list[AwardSnapshot]).validate_json(
        (DATA / "china_scholarships.json").read_bytes()
    )


def china_awards() -> list[Opportunity]:
    records = []
    for row in china_award_snapshots():
        award_id = identity(f"award:china:{row.key}")
        scope = f"{row.level.replace('_', ' ')} funding; {row.host_scope}"
        summary = f"Maintainer paraphrase: {row.name}. {row.benefit} {' '.join(row.conditions)}"
        source = evidence(row.key, row.source_url, summary, scope)
        note = (
            "Published source summary; personal eligibility and award availability require "
            "the applicable call. This is not an award or a verified application checklist."
        )
        if row.call_status == "past_call":
            note = "Past application call; do not treat it as currently open. " + note
        elif row.call_status == "overview":
            note = (
                "Undated or general scheme overview; no current open round is established. " + note
            )
        deadlines = []
        if row.deadline:
            deadlines.append(
                CatalogueDeadline(
                    label="Scholarship application deadline",
                    event="funding_application",
                    source_text=row.deadline,
                    date=date.fromisoformat(row.deadline_date)
                    if row.deadline_date is not None
                    else None,
                    timezone=row.deadline_timezone,
                    phase="closing",
                    applicable_scope=row.host_scope,
                    evidence_ids=[source.evidence_id],
                    evidence_state=EvidenceState.SUPPORTED,
                )
            )
        records.append(
            Opportunity(
                opportunity_id=award_id,
                university_id=identity(f"university:{row.university_key}")
                if row.university_key
                else None,
                kind="scholarship",
                name=row.name,
                name_en=row.name,
                name_zh=row.name_zh,
                target=ProgrammeTarget(
                    target_id=award_id,
                    institution=row.university_name,
                    candidate_url=row.source_url,
                    country="China",
                    intake=row.intake,
                ),
                fees=[],
                evidence=[source],
                unknowns=[note, row.host_scope],
                mode="maintained",
                scholarship=ScholarshipOpportunity(
                    scholarship_id=award_id,
                    name=row.name,
                    qualification=None,
                    applicable_scope=scope,
                    evidence_ids=[source.evidence_id],
                    evidence_state=EvidenceState.SUPPORTED,
                    benefits=[
                        ScholarshipBenefit(description=row.benefit, period=row.benefit_period)
                    ],
                    conditions=row.conditions,
                    application_method=row.application,
                    application_url=row.source_url,
                    consideration_state="unassessed",
                    note=note,
                ),
                catalogue=CatalogueDetails(
                    subject="Eligible subjects depend on the scholarship and host programme",
                    checked_at=datetime.fromisoformat(CHECKED_AT),
                    provider_category=row.provider_category,
                    provider_name=row.provider,
                    provider_url=row.provider_url,
                    funding_state="information_available",
                    benefit_type="unknown",
                    verification_level="directory_snapshot",
                    scope="university" if row.university_key else "multi_university",
                    applicable_scope=scope,
                    funding_note=f"{row.benefit} {note}",
                    application_method=row.application,
                    deadline=row.deadline,
                    deadlines=deadlines,
                    coverage_note=f"{scope}. {note}",
                ),
            )
        )
    return records
