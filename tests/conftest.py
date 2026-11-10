from datetime import datetime

import pytest

from study_abroad.domain.models import (
    ApplicationDraft,
    NextAction,
    ProgrammeTarget,
    Requirement,
    SourceEvidence,
)


@pytest.fixture
def draft() -> ApplicationDraft:
    first = SourceEvidence(
        url="https://example.invalid/admission",
        excerpt="An undergraduate qualification is required.",
        checked_at=datetime.fromisoformat("2026-11-10T10:00:00+08:00"),
        applicable_scope="Synthetic MSc, September 2027",
        source_version="fixture-v1",
        mode="fixture",
    )
    second = SourceEvidence(
        **first.model_dump(exclude={"evidence_id", "excerpt"}),
        excerpt="The qualification must be awarded before enrolment.",
    )
    return ApplicationDraft(
        target=ProgrammeTarget(
            institution="Example University",
            programme="Synthetic MSc",
            qualification="master",
            intake="September 2027",
            candidate_url="https://example.invalid/msc",
            country="Example country",
            campus="Main campus",
            study_mode="full_time",
            official_programme_id="SYNTH-MSC",
        ),
        evidence=[first, second],
        requirements=[
            Requirement(
                text="Hold an undergraduate qualification before enrolment.",
                evidence_ids=[second.evidence_id, first.evidence_id],
                applicable_scope=first.applicable_scope,
                evidence_state="supported",
            ),
            Requirement(
                text="Provide the qualification evidence.",
                evidence_ids=[first.evidence_id],
                applicable_scope=first.applicable_scope,
                evidence_state="supported",
            ),
        ],
        preparation_state="initial_requirements_available",
        next_action=NextAction(
            description="Review the proposed target and initial requirements.",
            owner="applicant",
            reason="This fixture does not establish a complete submission checklist.",
        ),
    )
