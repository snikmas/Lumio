"""Bounded official-source snapshots, manually checked on 17 November 2026.

No network or model call happens on import/search.
Maintenance owner: project maintainer, through reviewed source changes. Before
changing a record, reopen its official programme/intake and award pages, verify
each fee/period/condition and unknown, then update checked_at and evidence. Keep
identity keys stable across title/URL corrections; use a new ID for a new intake.
Run discovery persistence/filter tests and independent code review before release.
Records older than 30 days are marked stale. There is no automatic scheduler.
Withdraw inaccessible records from current coverage; saved snapshots and notes
remain readable. Identity keys are independent of titles, URLs and checked dates.
"""

from datetime import datetime
from decimal import Decimal
from uuid import NAMESPACE_URL, UUID, uuid5

from pydantic import HttpUrl

from study_abroad.domain.discovery import CatalogueDetails, UniversityProfile
from study_abroad.domain.models import (
    EvidenceState,
    FeeEstimate,
    Money,
    ProgrammeTarget,
    Qualification,
    Requirement,
    ScholarshipBenefit,
    ScholarshipOpportunity,
    SourceEvidence,
    SourceMode,
)
from study_abroad.domain.workflow import Opportunity
from study_abroad.infrastructure.sources.catalogue_data import load_catalogue, validate_catalogue
from study_abroad.infrastructure.sources.catalogue_names import enrich_opportunity
from study_abroad.infrastructure.sources.catalogue_routes import enrich_routes
from study_abroad.infrastructure.sources.china_catalogue import china_awards, china_universities

CHECKED_AT = datetime.fromisoformat("2026-11-17T01:38:00+00:00")
PROGRAMME_URL = (
    "https://www.manchester.ac.uk/study/masters/courses/list/21573/msc-advanced-computer-science/"
)
AWARD_URL = (
    "https://www.manchester.ac.uk/study/masters/fees-and-funding/masters-student-funding/"
    "manchester-alumni-loyalty-discount/"
)
COVERAGE = (
    "Selected official-source programmes, Chinese 985/211 institution identities, "
    "and sourced awards. "
    "Programme identity coverage is distinct from intake-specific route verification. "
    "Official funding directories do not imply indexed awards or applicant eligibility. "
    "Not a complete university directory or a submission service."
)


def identity(key: str) -> UUID:
    return uuid5(NAMESPACE_URL, f"study-abroad-cn:catalogue:{key}")


UNIVERSITY_ID = identity("university:manchester")
PROGRAMME_ID = identity("programme:manchester:21573:2027-09:full-time")
AWARD_ID = identity("award:manchester:alumni-loyalty:2027-2028")


def source(key: str, url: str, excerpt: str, scope: str) -> SourceEvidence:
    return SourceEvidence(
        evidence_id=identity(f"evidence:{key}:2026-11-17"),
        url=HttpUrl(url),
        excerpt=excerpt,
        checked_at=CHECKED_AT,
        applicable_scope=scope,
        source_version="manual-public-page-check:2026-11-17",
        mode=SourceMode.LIVE,
    )


def _manchester_entries() -> list[Opportunity]:
    programme_source = source(
        "manchester-21573",
        PROGRAMME_URL,
        "Year of entry: 2027; First-class honours degree (70% average); £41,400; "
        "overall score of 7.0 with no subskill below 6.5.",
        "September 2027 full-time MSc",
    )
    award_source = source(
        "manchester-alumni",
        AWARD_URL,
        "10% off tuition fees",
        "Eligible starts September 2027–August 2028",
    )
    target = ProgrammeTarget(
        target_id=PROGRAMME_ID,
        institution="The University of Manchester",
        programme="MSc Advanced Computer Science",
        major="Computer Science",
        qualification=Qualification.MASTER,
        intake="September 2027",
        candidate_url=HttpUrl(PROGRAMME_URL),
        country="United Kingdom",
        study_mode="Full-time, in person; 12 months",
        official_programme_id="21573",
    )
    tuition = FeeEstimate(
        fee_id=identity("fee:manchester:21573:2027:international:tuition"),
        description="International tuition",
        money=Money(amount=Decimal("41400"), currency="GBP"),
        period="academic_year",
        academic_year="2027/2028",
        student_category="International including EU",
        fee_category="tuition",
        note="Annual tuition; not the total cost of studying. Deposit credited towards tuition.",
        applicable_scope="September 2027 full-time MSc; international fee status",
        evidence_ids=[programme_source.evidence_id],
        evidence_state=EvidenceState.SUPPORTED,
    )
    unknown_costs = [
        FeeEstimate(
            fee_id=identity(f"fee:manchester:21573:2027:unknown:{kind}"),
            description=label,
            money=Money(amount=None, currency="GBP"),
            period="once",
            academic_year="2027/2028",
            student_category="International",
            fee_category=kind,
            note="Not checked; excluded from the known tuition amount. Not zero.",
            applicable_scope="Complete study budget not established",
            evidence_ids=[],
            evidence_state=EvidenceState.UNAVAILABLE,
        )
        for kind, label in [
            ("living", "Living and accommodation"),
            ("insurance", "Insurance and immigration health charges"),
            ("travel", "Travel"),
        ]
    ]
    requirements = [
        Requirement(
            requirement_id=identity(f"requirement:manchester:21573:2027:{key}"),
            text=text,
            evidence_ids=[programme_source.evidence_id],
            applicable_scope="September 2027 full-time MSc; applicant eligibility unassessed",
            evidence_state=EvidenceState.SUPPORTED,
        )
        for key, text in [
            (
                "academic",
                "Typical successful applicants hold a first-class CS degree (UK 70% or overseas "
                "equivalent), with at least half of the degree in computing "
                "and strong programming skills.",
            ),
            (
                "ielts",
                "IELTS: 7.0 overall and at least 6.5 in each component; "
                "other accepted routes require review.",
            ),
        ]
    ]
    programme = Opportunity(
        opportunity_id=PROGRAMME_ID,
        university_id=UNIVERSITY_ID,
        kind="programme",
        name="MSc Advanced Computer Science",
        target=target,
        fees=[tuition],
        evidence=[programme_source],
        unknowns=[
            "This is an initial source summary, not a complete application checklist.",
            "Individual degree equivalence, eligibility and total study costs are unassessed.",
            "Funding depends on separate award conditions; no all-expenses funding is established.",
        ],
        mode="maintained",
        catalogue=CatalogueDetails(
            subject="Computer Science",
            checked_at=CHECKED_AT,
            funding_state="information_available",
            funding_ids=[AWARD_ID],
            scope="programme",
            costs=[tuition, *unknown_costs],
            requirements=requirements,
            application_method=(
                "Apply through the university portal; prepare and review requirements first."
            ),
            deadline=None,
            coverage_note=(
                "One exact 2027 full-time programme; staged deadlines need "
                "a fresh check before preparation."
            ),
        ),
    )
    scholarship = ScholarshipOpportunity(
        scholarship_id=AWARD_ID,
        name="Manchester Alumni Loyalty Discount",
        qualification=Qualification.MASTER,
        benefits=[
            ScholarshipBenefit(
                description="Tuition discount only",
                tuition_percent=Decimal("10"),
                period="programme",
            )
        ],
        conditions=[
            "Qualifying undergraduate study at Manchester or Manchester Metropolitan "
            "University must be verified.",
            "Register on an eligible taught postgraduate course "
            "starting September 2027–August 2028.",
            "Applicant pays the remaining tuition and all other study costs; terms may change.",
        ],
        application_method=(
            "Declare prior undergraduate study in the admission form; "
            "university verifies and applies discount."
        ),
        application_url=HttpUrl(AWARD_URL),
        consideration_state="unassessed",
        note="No cash payment. Admission and personal eligibility remain unassessed.",
        applicable_scope=(
            "Eligible Manchester taught postgraduate courses, September 2027–August 2028 starts"
        ),
        evidence_ids=[award_source.evidence_id],
        evidence_state=EvidenceState.SUPPORTED,
    )
    award = Opportunity(
        opportunity_id=AWARD_ID,
        university_id=UNIVERSITY_ID,
        kind="scholarship",
        name=scholarship.name,
        target=target.model_copy(update={"target_id": AWARD_ID, "candidate_url": award_source.url}),
        fees=[],
        scholarship=scholarship,
        evidence=[award_source],
        unknowns=[
            "Applicant alumni status, admission and discount eligibility "
            "have not been established.",
            "Confirmation is issued by the university; this bookmark "
            "is not an award or application.",
        ],
        mode="maintained",
        catalogue=CatalogueDetails(
            subject="All eligible taught postgraduate subjects",
            checked_at=CHECKED_AT,
            funding_state="partial_tuition",
            provider_category="university",
            provider_name="The University of Manchester",
            provider_url=HttpUrl("https://www.manchester.ac.uk/"),
            benefit_type="tuition_discount",
            scope="university",
            programme_ids=[PROGRAMME_ID],
            application_method=scholarship.application_method,
            deadline=None,
            coverage_note=(
                "10% of eligible tuition; living, travel and all other costs remain "
                "the applicant's responsibility. No separate award deadline verified. "
                "Programme admissions deadlines apply independently."
            ),
        ),
    )
    return [programme, award]


def universities() -> list[UniversityProfile]:
    profiles, _ = load_catalogue()
    programme, award = _manchester_entries()
    manchester = UniversityProfile(
        university_id=UNIVERSITY_ID,
        name="The University of Manchester",
        name_zh="曼彻斯特大学",
        country="United Kingdom",
        city="Manchester",
        official_url=HttpUrl("https://www.manchester.ac.uk/"),
        official_domains=["manchester.ac.uk"],
        degree_offerings=[Qualification.MASTER],
        subject_areas=["Computer Science"],
        admissions_url=HttpUrl(PROGRAMME_URL),
        programme_directory_url=HttpUrl(PROGRAMME_URL),
        funding_directory_url=HttpUrl(AWARD_URL),
        funding_resource_kind="award_page",
        checked_at=CHECKED_AT,
        evidence=[*programme.evidence, *award.evidence],
        funding_coverage="indexed_awards",
        coverage_note="One curated 2027 MSc route and one university tuition discount; "
        "not all Manchester programmes or scholarships.",
        gaps=["Staged admission deadlines and personal award eligibility require fresh checks."],
    )
    return [manchester, *profiles, *china_universities()]


def entries() -> list[Opportunity]:
    _, programmes = load_catalogue()
    result = [*_manchester_entries(), *programmes, *award_entries(), *china_awards()]
    profiles = universities()
    result = enrich_routes(result, profiles)
    validate_catalogue(profiles, result)
    return [enrich_opportunity(item) for item in result]


def award_entries() -> list[Opportunity]:
    """Reviewed provider-owned public award snapshots; never infer university linkage."""
    import json
    from pathlib import Path

    path = Path(__file__).with_name("data") / "awards.json"
    return [Opportunity.model_validate(item) for item in json.loads(path.read_text())]
