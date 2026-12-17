"""Publicly evidenced HIT route; preparation references, NOT authenticated form selectors."""

from datetime import UTC, datetime
from typing import NotRequired, TypedDict

from study_abroad.domain.models import (
    Application,
    ApplicationDraft,
    ScholarshipOpportunity,
    SourceEvidence,
)


class DocumentRule(TypedDict):
    slot: str
    minimum: int
    text: str
    label: NotRequired[str]


class PublicRoute(TypedDict):
    route_id: str
    institution: str
    faculty: str
    programme: str
    intake: str
    qualification: str
    award: str
    destination: str
    registration_note: str
    registration_url: str
    instruction_languages: list[str]
    duration_years: str
    fact_labels: dict[str, str]
    documents: list[DocumentRule]
    human_steps: list[dict[str, str]]
    warnings: list[str]
    sources: list[dict[str, str]]
    capabilities: dict[str, bool]


ROUTE_ID = "hit-computing-cst-master-2027-v1"
INSTITUTION = "Harbin Institute of Technology"
PROGRAMME = "Computer Science and Technology"
FACULTY = "Faculty of Computing"
INTAKE = "2027"
AWARD = "HIT International Students Scholarship"
PORTAL = "https://apply.hit.edu.cn/"
REGISTRATION = "https://apply.hit.edu.cn/#/signIn"
REGISTRATION_NOTE = (
    "First-time HIT registration asks for a non-Gmail email. Current or former HIT "
    "students use their institution-provided account. This does not prohibit Gmail "
    "as a general contact address; Gmail inquiries do not guarantee portal notices. "
    "No forwarding or second mailbox is configured."
)
MASTER_GUIDE = "https://studyathit.hit.edu.cn/18359/list.htm"
GUIDE = "https://studyathit.hit.edu.cn/18367/list.htm"
MAJORS = (
    "https://studyathit.hit.edu.cn/_upload/article/files/35/e9/"
    "6ff584e9476e944f31dd009f9492/f5d2ea59-f62e-457a-bc94-40e1d8dcefff.xlsx"
)
GUIDES_REVIEWED = datetime(2026, 12, 12, tzinfo=UTC)
CHECKED_AT = datetime(2026, 12, 8, tzinfo=UTC)
SCOPE = f"{INSTITUTION}; {FACULTY}; master's {PROGRAMME}; 2027; {AWARD}"
FACT_LABELS = {
    "legal_name": "Legal name (match passport)",
    "email": "Contact email (optional)",
    "registration_email": "Registration email",
    "passport_number": "Passport number",
    "nationality": "Nationality (eligibility needs individual review)",
    "date_of_birth": "Date of birth",
    "current_qualification": "Current qualification",
    "graduation_date": "Graduation / expected graduation date",
}
DOCUMENT_LABELS = {
    "passport": "Passport",
    "degrees": "Degree certificates",
    "transcripts": "Academic transcripts",
    "language": "Language evidence",
    "study_plan": "Study plan",
    "recommendations": "Recommendation letters",
    "medical": "Medical examination",
    "noncriminal": "Non-criminal record",
    "china_study": "Current studies in China",
    "supervisor": "Supervisor acceptance",
    "achievements": "Awards and research",
}
STEP_LABELS = {
    "registration": "Register or use your existing account",
    "authentication": "Sign in to HIT",
    "verification": "Complete verification",
    "form_entry": "Enter application details",
    "upload": "Upload your reviewed documents",
    "fee": "Pay the application fee",
    "declarations_signature": "Review declarations and sign",
    "submission": "Complete your application",
}
DOCUMENTS: list[DocumentRule] = [
    {
        "slot": "passport",
        "minimum": 1,
        "text": "Passport bio-page; expiry later than September 2027.",
    },
    {
        "slot": "degrees",
        "minimum": 1,
        "text": (
            "Original/notarized degrees from undergraduate level onwards. Prospective "
            "graduates: expected graduation certificate; highest degree after admission."
        ),
    },
    {
        "slot": "transcripts",
        "minimum": 1,
        "text": (
            "Original/notarized transcripts since undergraduate enrolment; prospective "
            "graduates may use partial transcripts, full records upon admission."
        ),
    },
    {
        "slot": "language",
        "minimum": 0,
        "text": (
            "Match instruction language: Chinese HSK4 ≥210 (2 years) or official "
            "Chinese-medium certificate; English IELTS ≥6.0 (bands ≥5.5), TOEFL iBT ≥80 or "
            "equivalent, official English-medium certificate; native English speakers "
            "exempt. Individual applicability needs human review."
        ),
    },
    {
        "slot": "study_plan",
        "minimum": 1,
        "text": "Study plan using official template, at least 1,500 words in Chinese or English.",
    },
    {
        "slot": "recommendations",
        "minimum": 2,
        "text": (
            "Two letters from professors/associate professors evaluating objectives, "
            "competence and potential. Confidential letters stay under referee control; "
            "arrange human handoff if unavailable locally."
        ),
    },
    {
        "slot": "medical",
        "minimum": 1,
        "text": (
            "Foreigners physical examination, valid within six months; hospital stamp, "
            "physician signature and sealed photo required."
        ),
    },
    {
        "slot": "noncriminal",
        "minimum": 1,
        "text": "Non-criminal record issued within six months before submission.",
    },
    {
        "slot": "china_study",
        "minimum": 0,
        "text": (
            "If currently studying in China: passport visa page and present institution's "
            "official performance certificate."
        ),
    },
    {
        "slot": "supervisor",
        "minimum": 0,
        "text": "Supervisor acceptance letter: optional, encouraged.",
    },
    {
        "slot": "achievements",
        "minimum": 0,
        "text": "Awards and research achievements: optional supporting materials.",
    },
]
HUMAN_STEPS = [
    {
        "step": "registration",
        "label": STEP_LABELS["registration"],
        "text": (
            "First-time applicants use a non-Gmail address, with one registration per "
            "passport and email. Current or former HIT students use their "
            "institution-provided account; do not create a second registration."
        ),
    },
    {
        "step": "authentication",
        "label": STEP_LABELS["authentication"],
        "text": "Sign in yourself on HIT's official website. Your password stays there.",
    },
    {
        "step": "verification",
        "label": STEP_LABELS["verification"],
        "text": "Complete verification on HIT's website. Never enter verification codes here.",
    },
    {
        "step": "form_entry",
        "label": STEP_LABELS["form_entry"],
        "text": (
            "Check Faculty of Computing, Computer Science and Technology, master's, "
            "2027, instruction language and admission versus scholarship. Use your "
            "confirmed details as references and check the portal's current questions."
        ),
    },
    {
        "step": "upload",
        "label": STEP_LABELS["upload"],
        "text": (
            "Upload only your reviewed file versions after checking the portal's "
            "current size and type limits. Other-language documents need notarized "
            "Chinese or English translations."
        ),
    },
    {
        "step": "fee",
        "label": STEP_LABELS["fee"],
        "text": (
            "Pay the application fee yourself on HIT's portal. Unpaid applications "
            "are not processed; the current amount and payment details need checking."
        ),
    },
    {
        "step": "declarations_signature",
        "label": STEP_LABELS["declarations_signature"],
        "text": (
            "Review the truth declarations and sign yourself. Any offer or award "
            "acceptance is also your decision and action."
        ),
    },
    {
        "step": "submission",
        "label": STEP_LABELS["submission"],
        "text": (
            "Complete the online application yourself and record what you observed "
            "here. If the outcome is uncertain, check HIT's records before retrying. "
            "Your report is not an independently verified institutional receipt."
        ),
    },
]
WARNINGS = [
    (
        "Check nationality, age, qualifications, health, language and document validity "
        "against the official criteria. Eligibility is unconfirmed."
    ),
    (
        "Scholarship window: 1 November 2026 through 20 April 2027. Exact closing time/time "
        "zone is not published in the cited guide. The separate self-financed master's "
        "application closes on 31 May 2027. Do not use it for scholarship funding."
    ),
    (
        "HIT prohibits simultaneous scholarship applications and receiving multiple "
        "scholarships. Duplicate applications cancel admission. Check with HIT before "
        "accepting another offer."
    ),
    (
        "Portal fields and upload limits are unverified. This preparation step uploads and "
        "submits nothing."
    ),
]


def public_route() -> PublicRoute:
    return {
        "route_id": ROUTE_ID,
        "institution": INSTITUTION,
        "faculty": FACULTY,
        "programme": PROGRAMME,
        "intake": INTAKE,
        "qualification": "master",
        "award": AWARD,
        "destination": PORTAL,
        "registration_note": REGISTRATION_NOTE,
        "registration_url": REGISTRATION,
        "instruction_languages": ["Chinese", "English"],
        "duration_years": "2.5",
        "fact_labels": FACT_LABELS,
        "documents": [{**rule, "label": DOCUMENT_LABELS[rule["slot"]]} for rule in DOCUMENTS],
        "human_steps": HUMAN_STEPS,
        "warnings": WARNINGS,
        "sources": sources(),
        "capabilities": {
            "local_preparation": True,
            "live_registration": False,
            "live_upload": False,
            "live_dispatch": False,
            "receipt_verification": False,
        },
    }


def sources() -> list[dict[str, str]]:
    return [
        {
            "url": GUIDE,
            "checked_at": GUIDES_REVIEWED.isoformat(),
            "scope": SCOPE,
            "provenance": "public_official_guide",
            "excerpt": (
                "Postgraduate documents; 2026-11-01 to 2027-04-20; no simultaneous "
                "scholarship applications; no multiple scholarship benefits. Individual "
                "eligibility unassessed."
            ),
        },
        {
            "url": MASTER_GUIDE,
            "checked_at": GUIDES_REVIEWED.isoformat(),
            "scope": SCOPE,
            "provenance": "public_official_master_guide",
            "excerpt": (
                "Self-financed master's applications run from 1 November 2026 through "
                "31 May 2027. HIT International Students Scholarship closes on 20 April 2027."
            ),
        },
        {
            "url": MAJORS,
            "checked_at": GUIDES_REVIEWED.isoformat(),
            "scope": SCOPE,
            "provenance": "public_official_major_list",
            "excerpt": (
                "Faculty of Computing / Computer Science and Technology / Chinese-English "
                "/ 2.5 years (master's major list, faculty 6, worksheet row 15)."
            ),
        },
        {
            "url": PORTAL,
            "checked_at": CHECKED_AT.isoformat(),
            "scope": "Public entry only",
            "provenance": "public_official_portal_entry",
            "excerpt": (
                "First-time registration; one registration per passport and email. No "
                "authenticated field or receipt contract inspected."
            ),
        },
        {
            "url": REGISTRATION,
            "checked_at": CHECKED_AT.isoformat(),
            "scope": "HIT first-time registration only; not general contact email",
            "provenance": "public_official_registration",
            "excerpt": REGISTRATION_NOTE,
        },
    ]


def named_draft(kind: str) -> ApplicationDraft:
    evidence = [
        SourceEvidence.model_validate(
            {
                "url": s["url"],
                "excerpt": s["excerpt"],
                "checked_at": datetime.fromisoformat(s["checked_at"]),
                "applicable_scope": s["scope"],
                "source_version": ROUTE_ID,
                "mode": "manual",
            }
        )
        for s in sources()
    ]
    award = ScholarshipOpportunity.model_validate(
        {
            "name": AWARD,
            "qualification": "master",
            "benefits": [
                {
                    "description": (
                        "Tiered tuition fee waivers; award tier and uncovered living costs "
                        "require individual review."
                    ),
                    "period": "programme",
                }
            ],
            "conditions": [
                "No simultaneous scholarship applications.",
                "No multiple scholarship benefits.",
            ],
            "application_method": (
                "Select the scholarship programme type on the official portal; human-only."
            ),
            "application_url": PORTAL,
            "consideration_state": "unassessed",
            "note": "Not an eligibility decision.",
            "applicable_scope": SCOPE,
            "evidence_ids": [evidence[0].evidence_id],
            "evidence_state": "supported",
        }
    )
    return ApplicationDraft.model_validate(
        {
            "target": {
                "institution": INSTITUTION,
                "programme": PROGRAMME,
                "major": PROGRAMME,
                "qualification": "master",
                "intake": INTAKE,
                "candidate_url": GUIDE,
                "country": "China",
            },
            "application_kind": kind,
            "scholarship_target_id": award.scholarship_id if kind == "scholarship" else None,
            "scholarships": [award],
            "evidence": evidence,
            "source_gaps": list(WARNINGS),
            "preparation_state": "needs_evidence_review",
            "requirements_complete": False,
            "next_action": {
                "description": (
                    "Prepare the named HIT reference package and review individual requirements."
                ),
                "owner": "applicant",
                "reason": (
                    "Live portal actions are unavailable; admission and award remain distinct."
                ),
            },
        }
    )


def matches_route(app: Application) -> bool:
    target = app.draft.target
    if not (
        target.institution == INSTITUTION
        and target.programme == PROGRAMME
        and target.major == PROGRAMME
        and target.qualification == "master"
        and target.intake == INTAKE
        and target.country == "China"
        and str(target.candidate_url) == GUIDE
        and {str(e.url) for e in app.draft.evidence} >= {GUIDE, MAJORS, PORTAL}
    ):
        return False
    if app.draft.application_kind == "scholarship":
        award = next(
            (
                a
                for a in app.draft.scholarships
                if a.scholarship_id == app.draft.scholarship_target_id
            ),
            None,
        )
        return bool(
            award
            and award.name == AWARD
            and str(award.application_url) == PORTAL
            and award.qualification == "master"
            and award.applicable_scope == SCOPE
        )
    return True


def deadline_sources(app: Application) -> list[SourceEvidence]:
    """Only the guide for the selected HIT route supports its application date."""
    if not matches_route(app):
        return [item for item in app.draft.evidence if item.source_version != ROUTE_ID]
    guide = GUIDE if app.draft.application_kind == "scholarship" else MASTER_GUIDE
    reference = next(source for source in sources() if source["url"] == guide)
    return [
        item
        for item in app.draft.evidence
        if str(item.url) == guide
        and item.applicable_scope == SCOPE
        and item.source_version == ROUTE_ID
        and item.excerpt == reference["excerpt"]
    ]


def provisional_date(app: Application) -> str | None:
    if not matches_route(app) or not deadline_sources(app):
        return None
    return "2027-04-20" if app.draft.application_kind == "scholarship" else "2027-05-31"
