"""Behavioral proof for preparation intake and independent application scope."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from pydantic import TypeAdapter, ValidationError

from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    PreparationResult,
    intake_identity,
    normalize_intake,
)
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.programme_inspection import ResearchFailure
from study_abroad.domain.models import PreparationState


def test_academic_year_entry_labels_preserve_exact_year_scope():
    for label in (
        "2027/2028 entry",
        "AY 2027-28 admission",
        "2027 / 28 intake",
        "2027 to 2028",
        "academic year 2027 to 2028",
        "Academic year 2027/28 entry",
    ):
        assert normalize_intake(label)
        assert intake_identity(label) == "2027/2028"
    assert intake_identity("2027/2028 entry") != intake_identity("2027")
    assert intake_identity("2027/2028 entry") != intake_identity("2028/2029 entry")
    with pytest.raises(ValueError):
        normalize_intake("2027/2028 entry or whenever a scholarship is available")
    assert intake_identity("2027 to 2028") != intake_identity("September 2027")


@pytest.mark.parametrize(
    "label",
    [
        "academic year 2027",
        "academic year 202728",
        "academic year 2027 to 2029",
        "academic year 2027 to 2026",
        "academic year 2027 to 2128",
        "academic year 2027 to 2028 or September 2023",
    ],
)
def test_explicit_academic_year_requires_one_consecutive_bounded_range(label):
    with pytest.raises(ValueError):
        normalize_intake(label)
    assert intake_identity(label) != intake_identity("2027/2028 entry")


def test_equivalent_source_academic_year_does_not_fail_or_resolve_separate_date_gaps(draft):
    draft.target.intake = "academic year 2027 to 2028"
    gap = "A September 2023 banner conflicts with this cycle; exact start date needs confirmation."
    draft.source_gaps.append(gap)
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="2027/2028 entry"),
        source_adapter=Source(draft),
    )
    assert result.kind == "preview"
    assert result.data.draft.target.intake == "academic year 2027 to 2028"
    assert result.data.context.requested_intake == "2027/2028 entry"
    assert gap in result.data.draft.source_gaps
    assert not result.data.saved


class Source:
    def __init__(self, draft):
        self.draft = draft
        self.calls = []

    def read(self, url):
        self.calls.append(url)
        return self.draft.model_dump()


class Repository:
    def __init__(self, application_id, draft):
        self.application_id = application_id
        self.draft = draft
        self.reads = []

    def get(self, application_id):
        assert application_id == self.application_id
        self.reads.append(application_id)
        return SimpleNamespace(draft=self.draft)

    def save(self, *args):
        pytest.fail("Inspection must never save an application")


def test_missing_intake_clarifies_before_research(draft):
    source = Source(draft)
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url), source_adapter=source
    )
    assert result.kind == "clarification"
    assert result.data.fields == ["intake"]
    assert result.data.reason == "missing_scope"
    assert not source.calls
    assert "not sure" in result.data.question
    assert result.error.code == "clarification_required"


def test_missing_url_and_intake_are_targeted():
    result = prepare_programme(InspectProgrammeRequest())
    assert result.data.fields == ["source_url", "intake"]


def test_unknown_intake_exploration_cannot_select_source_date(draft):
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, allow_provisional=True),
        source_adapter=Source(draft),
    )
    assert result.kind == "preview"
    assert result.data.draft.target.intake is None
    assert result.data.context.source_established_intake == "September 2027"
    assert result.data.context.provisional
    assert result.data.provenance.requested_intake is None
    assert result.data.draft.preparation_state == "needs_target_clarification"
    assert not result.data.saved
    assert draft.target.intake == "September 2027"


def test_supplied_unestablished_intake_is_preview_with_gap(draft):
    draft.target.intake = None
    draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="September 2028"),
        source_adapter=Source(draft),
    )
    assert result.kind == "preview"
    assert result.data.context.requested_intake == "September 2028"
    assert result.data.context.provisional
    assert result.data.draft.target.intake is None
    assert any("September 2028" in gap for gap in result.data.draft.source_gaps)


def test_selected_context_does_not_scope_independent_inspection(draft):
    selected = uuid4()
    repository = Repository(selected, draft)
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake=draft.target.intake),
        source_adapter=Source(draft),
        repository=repository,
        selected_application_id=selected,
    )
    assert not repository.reads
    assert result.data.context.application_id is None
    assert result.data.context.selected_application_id == selected
    assert result.data.provenance.mode == "fixture"
    assert not result.data.provenance.requirements_exhaustive
    assert not result.data.context.provisional
    restored = TypeAdapter(PreparationResult).validate_json(result.model_dump_json())
    assert restored == result


def test_explicit_saved_application_reuses_scope(draft):
    application_id = uuid4()
    repository = Repository(application_id, draft)
    result = prepare_programme(
        InspectProgrammeRequest(application_id=application_id),
        source_adapter=Source(draft),
        repository=repository,
    )
    assert result.kind == "preview"
    assert result.data.context.requested_intake == draft.target.intake
    assert repository.reads == [application_id]


@pytest.mark.parametrize("scope", [{"intake": "2028"}, {"source_url": "https://other.invalid/msc"}])
def test_conflicting_explicit_application_clarifies_without_research(draft, scope):
    application_id = uuid4()
    source = Source(draft)
    result = prepare_programme(
        InspectProgrammeRequest(application_id=application_id, **scope),
        source_adapter=source,
        repository=Repository(application_id, draft),
    )
    assert result.kind == "clarification"
    assert not source.calls
    assert "unverified" in result.data.question
    assert result.data.reason == "scope_conflict"


def test_failure_metadata_is_allowlisted():
    class FailedInspection:
        def inspect(self, *args, **kwargs):
            raise ResearchFailure(
                "source_unavailable",
                "Official source is inaccessible.",
                metadata={
                    "previous_evidence_available": True,
                    "cached_evidence_stale": False,
                    "raw_provider_payload": "must not escape",
                },
            )

    result = prepare_programme(
        InspectProgrammeRequest(source_url="https://example.invalid/msc", intake="2027"),
        inspection_service=FailedInspection(),
    )
    assert result.kind == "failure"
    assert result.error.previous_evidence_available
    assert result.error.cached_evidence_stale is False
    assert "must not escape" not in result.model_dump_json()


def test_invalid_request_rejects_unknown_fields_and_blank_intake():
    for data in ({"intake": " "}, {"provider": "implicit"}, {"source_url": "invalid"}):
        with pytest.raises(ValidationError):
            InspectProgrammeRequest.model_validate(data)


def test_live_refresh_and_typed_provenance_are_preserved(draft):
    calls = []

    class Inspection:
        def inspect(self, url, intake, *, refresh):
            calls.append((url, intake, refresh))
            return SimpleNamespace(
                draft=draft,
                provenance={
                    "mode": "live",
                    "reused": True,
                    "requested_intake": intake,
                    "checked_at": "2026-11-12T10:00:00+08:00",
                    "warnings": ["Public page coverage is incomplete."],
                    "requirements_exhaustive": False,
                    "validation_limit": "Structure checks do not prove semantic truth.",
                },
            )

    result = prepare_programme(
        InspectProgrammeRequest(
            source_url=draft.target.candidate_url, intake=draft.target.intake, refresh=True
        ),
        inspection_service=Inspection(),
    )
    assert calls == [(str(draft.target.candidate_url), draft.target.intake, True)]
    assert result.data.provenance.mode == "live"
    assert result.data.provenance.reused
    assert result.data.provenance.checked_at.utcoffset().total_seconds() == 28800
    assert result.data.provenance.warnings == ["Public page coverage is incomplete."]


@pytest.mark.parametrize("field", ["refresh", "allow_provisional"])
@pytest.mark.parametrize("value", ["false", "true", 0, 1])
def test_request_booleans_are_strict(field, value):
    with pytest.raises(ValidationError):
        InspectProgrammeRequest.model_validate({field: value})


def test_contradictory_positive_fixture_intake_fails(draft):
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="September 2028"),
        source_adapter=Source(draft),
    )
    assert result.kind == "failure"
    assert result.error.code == "source_intake_mismatch"
    assert draft.target.intake == "September 2027"


def test_source_gap_next_action_does_not_reask_known_intake(draft):
    draft.target.intake = None
    draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="September 2028"),
        source_adapter=Source(draft),
    )
    assert result.data.draft.next_action.owner == "agent"
    assert "official evidence" in result.data.draft.next_action.description
    assert "no current web fetch" in " ".join(result.data.provenance.warnings)


def test_storage_failure_is_sanitized(draft):
    from study_abroad.application.errors import ApplicationStorageError

    class FailedRepository:
        def get(self, application_id):
            raise ApplicationStorageError("private database details")

    result = prepare_programme(
        InspectProgrammeRequest(application_id=uuid4()), repository=FailedRepository()
    )
    assert result.error.code == "storage_unavailable"
    assert "private" not in result.model_dump_json()


def test_source_failures_do_not_leak_provider_details(draft):
    error = OSError("secret source details")

    class FailedSource:
        def read(self, url):
            raise error

    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake=draft.target.intake),
        source_adapter=FailedSource(),
    )
    assert result.kind == "failure"
    assert "secret" not in result.model_dump_json()


@pytest.mark.parametrize(
    "arguments", [{"refresh": "false"}, {"intake": " "}, {"unexpected": "private input"}]
)
def test_operation_returns_typed_sanitized_invalid_arguments(arguments):
    result = prepare_programme(arguments)
    assert result.kind == "failure"
    assert result.error.code == "invalid_arguments"
    assert "private input" not in result.model_dump_json()


def test_operation_revalidates_mutated_request():
    request = InspectProgrammeRequest()
    request.refresh = "true"
    # Revalidation must reject invalid values even after caller-side mutation.
    result = prepare_programme(request)
    assert result.error.code == "invalid_arguments"


def test_service_cannot_promote_contradictory_intake(draft):
    class Inspection:
        def inspect(self, *args, **kwargs):
            return SimpleNamespace(draft=draft, provenance={"mode": "live"})

    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="September 2028"),
        inspection_service=Inspection(),
    )
    assert result.kind == "failure"
    assert result.error.code == "source_intake_mismatch"


@pytest.mark.parametrize(
    "code", ["funds_unavailable", "budget_exhausted", "provider_timeout", "search_unavailable"]
)
def test_public_research_failure_preserves_code_and_sanitizes_message_without_retry(draft, code):
    calls = []

    class FailedSource:
        def read(self, url):
            calls.append(url)
            raise ResearchFailure(code, "Public provider failure.")

    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake=draft.target.intake),
        source_adapter=FailedSource(),
    )
    assert result.error.code == code
    assert result.error.message != "Public provider failure."
    assert len(calls) == 1


def test_programming_runtime_error_surfaces(draft):
    class BrokenSource:
        def read(self, url):
            raise RuntimeError("implementation defect")

    with pytest.raises(RuntimeError, match="implementation defect"):
        prepare_programme(
            InspectProgrammeRequest(
                source_url=draft.target.candidate_url, intake=draft.target.intake
            ),
            source_adapter=BrokenSource(),
        )


@pytest.mark.parametrize("intake", [None, "September 2028"])
def test_repeated_provisional_inspection_has_stable_scope_identity(draft, intake):
    if intake is not None:
        draft.target.intake = None
        draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    source = Source(draft)
    request = InspectProgrammeRequest(
        source_url=draft.target.candidate_url, intake=intake, allow_provisional=True
    )
    first = prepare_programme(request, source_adapter=source).data.draft
    second = prepare_programme(request, source_adapter=source).data.draft
    assert first == second
    assert first.draft_id != draft.draft_id
    assert first.next_action.action_id != draft.next_action.action_id


def test_provisional_applicant_scopes_have_distinct_draft_identity(draft):
    draft.target.intake = None
    draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    source = Source(draft)
    previews = [
        prepare_programme(
            InspectProgrammeRequest(
                source_url=draft.target.candidate_url, intake=intake, allow_provisional=True
            ),
            source_adapter=source,
        ).data.draft
        for intake in (None, "September 2028", "September 2029")
    ]
    assert len({preview.draft_id for preview in previews}) == 3
    assert all(preview.draft_id != draft.draft_id for preview in previews)
    assert all(
        [e.model_dump(exclude={"evidence_id"}) for e in preview.evidence]
        == [e.model_dump(exclude={"evidence_id"}) for e in draft.evidence]
        for preview in previews
    )


def test_original_and_provisional_scope_can_both_be_persisted(tmp_path, draft):
    from study_abroad.application.runtime import open_workflow

    source = Source(draft)
    provisional = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, allow_provisional=True),
        source_adapter=source,
    ).data.draft
    with open_workflow(tmp_path, source_adapter=source) as workflow:
        original_id = workflow.safe_save_application(draft)
        # Explicit low-level save proves all normalized child IDs have new owners.
        provisional_id = workflow.save_application(provisional)
        assert original_id != provisional_id
        assert workflow.safe_save_application(provisional) == provisional_id
        assert workflow.get_application(original_id).draft == draft
        assert workflow.get_application(provisional_id).draft == provisional


def test_same_url_does_not_override_conflicting_saved_identity(draft):
    application_id = uuid4()
    repository = Repository(application_id, draft)
    changed = draft.model_copy(deep=True)
    changed.target.programme = "Another evidenced programme"
    result = prepare_programme(
        InspectProgrammeRequest(application_id=application_id),
        source_adapter=Source(changed),
        repository=repository,
    )
    assert result.kind == "clarification"
    assert result.data.reason == "scope_conflict"
    assert result.data.fields == ["application_id"]
    assert repository.draft.target.programme == draft.target.programme


def test_incomplete_source_identity_is_provisional_even_with_known_intake(draft):
    from study_abroad.domain.models import PreparationState

    incomplete = draft.model_copy(deep=True)
    incomplete.target.institution = None
    incomplete.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake=draft.target.intake),
        source_adapter=Source(incomplete),
    )
    assert result.kind == "preview"
    assert result.data.context.provisional
    assert result.data.context.requested_intake == draft.target.intake
    assert result.data.draft.target.intake == draft.target.intake
