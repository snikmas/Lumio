from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from study_abroad.domain.models import (
    ApplicationDraft,
    ProgrammeTarget,
    Requirement,
    SourceEvidence,
)


def test_ids_survive_json_round_trip_without_database(draft, tmp_path):
    assert ApplicationDraft.model_validate_json(draft.model_dump_json()) == draft
    assert draft.evidence[0].evidence_id != draft.evidence[1].evidence_id
    assert list(tmp_path.iterdir()) == []


def test_missing_intake_stays_unknown_and_cannot_claim_initial_requirements(draft):
    data = draft.model_dump()
    data["target"]["intake"] = None
    with pytest.raises(ValidationError, match="requires clarification"):
        ApplicationDraft.model_validate(data)
    data["preparation_state"] = "needs_target_clarification"
    data["next_action"]["description"] = "Specify the intended intake."
    provisional = ApplicationDraft.model_validate(data)
    assert provisional.target.intake is None
    assert not provisional.target.has_core_identity


@pytest.mark.parametrize(
    ("field", "value"),
    [("programme", " "), ("qualification", "diploma"), ("candidate_url", "file:///tmp/source")],
)
def test_malformed_target_is_rejected(draft, field, value):
    data = draft.target.model_dump()
    data[field] = value
    with pytest.raises(ValidationError):
        ProgrammeTarget.model_validate(data)


def test_naive_evidence_check_time_is_rejected(draft):
    data = draft.evidence[0].model_dump()
    data["checked_at"] = datetime(2026, 11, 10)
    with pytest.raises(ValidationError):
        SourceEvidence.model_validate(data)


def test_supported_requirement_needs_evidence(draft):
    data = draft.requirements[0].model_dump()
    data["evidence_ids"] = []
    with pytest.raises(ValidationError, match="needs supporting evidence"):
        Requirement.model_validate(data)
    data["evidence_state"] = "unavailable"
    assert Requirement.model_validate(data).evidence_ids == []


@pytest.mark.parametrize(
    "kind", ["unknown_reference", "duplicate_evidence", "duplicate_requirement"]
)
def test_draft_rejects_broken_references_and_duplicate_ids(draft, kind):
    data = draft.model_dump()
    if kind == "unknown_reference":
        data["requirements"][0]["evidence_ids"] = [uuid4()]
    elif kind == "duplicate_evidence":
        data["evidence"].append(data["evidence"][0])
    else:
        data["requirements"].append(data["requirements"][0])
    with pytest.raises(ValidationError):
        ApplicationDraft.model_validate(data)


def test_uncertain_requirements_remain_under_review(draft):
    data = draft.model_dump()
    data["requirements"][0]["evidence_state"] = "uncertain"
    with pytest.raises(ValidationError, match="need supported evidence"):
        ApplicationDraft.model_validate(data)
    data["preparation_state"] = "needs_evidence_review"
    assert ApplicationDraft.model_validate(data).requirements[0].evidence_state == "uncertain"


def test_unknown_fields_and_duplicate_references_are_rejected(draft):
    data = draft.target.model_dump()
    data["ranking"] = 1
    with pytest.raises(ValidationError):
        ProgrammeTarget.model_validate(data)
    requirement = draft.requirements[0].model_dump()
    requirement["evidence_ids"] *= 2
    with pytest.raises(ValidationError, match="must be unique"):
        Requirement.model_validate(requirement)


def test_creation_time_is_aware(draft):
    assert draft.created_at.utcoffset() == UTC.utcoffset(draft.created_at)
