"""Saved intake evidence gaps remain distinct from applicant target choices."""

import pytest

from study_abroad.application.preparation_contracts import InspectProgrammeRequest
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.runtime import open_workflow
from study_abroad.domain.models import PreparationState


class Source:
    def __init__(self, draft):
        self.draft = draft

    def read(self, url):
        return self.draft.model_dump()


@pytest.fixture(params=[None, "2027"])
def intake_gap(draft, request):
    draft.target.intake = request.param
    draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    result = prepare_programme(
        InspectProgrammeRequest(source_url=draft.target.candidate_url, intake="Fall 2027"),
        source_adapter=Source(draft),
    )
    assert result.kind == "preview"
    return result.data.draft


def test_saved_and_reopened_requested_intake_gap_keeps_evidence_task(tmp_path, intake_gap):
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        app_id = service.save_application(intake_gap)
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        status = service.get_application_status(app_id)
        assert status.pending_target_choices == []
        assert status.target.intake == intake_gap.target.intake
        assert status.next_action.description == intake_gap.next_action.description
        assert status.next_action.owner == "agent"
        assert status.next_action.reason == intake_gap.next_action.reason
        assert "Fall 2027" in status.next_action.blocker
        assert service.get_application(app_id).draft == intake_gap


def test_actual_target_choice_takes_precedence_and_correction_ends_agent_task(tmp_path, intake_gap):
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        app_id = service.save_application(intake_gap)
        corrected = intake_gap.model_copy(deep=True)
        corrected.target.intake = "Fall 2027"
        resolution = service.resolve_target(corrected, application_id=app_id)
        status = service.get_application_status(app_id)
        assert status.pending_target_choices
        assert "Resolve the consequential target choice" in status.next_action.description
        assert status.next_action.owner == "applicant"
        service.confirm_target_choice(resolution.resolution_id, "correct_provisional")
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        status = service.get_application_status(app_id)
        assert status.pending_target_choices == []
        assert status.target.intake == "Fall 2027"
        assert status.next_action.description != intake_gap.next_action.description
        assert status.next_action.owner == "applicant"


@pytest.mark.parametrize("field", ["institution", "programme", "qualification"])
def test_other_missing_identity_is_still_applicant_clarification(tmp_path, intake_gap, field):
    setattr(intake_gap.target, field, None)
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        app_id = service.save_application(intake_gap)
        status = service.get_application_status(app_id)
        assert "Resolve the consequential target choice" in status.next_action.description
        assert status.next_action.owner == "applicant"
        assert field in service.get_target_clarifications(app_id).missing_fields


def test_unrelated_agent_action_does_not_bypass_target_clarification(tmp_path, intake_gap):
    intake_gap.next_action.description = "Review scholarship evidence."
    intake_gap.next_action.reason = "Funding applicability is unassessed."
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        app_id = service.save_application(intake_gap)
        status = service.get_application_status(app_id)
        assert status.next_action.description != "Review scholarship evidence."
        assert status.next_action.owner == "applicant"


@pytest.mark.parametrize("condition", ["paused", "refresh_failed"])
def test_pause_and_failed_refresh_take_precedence(tmp_path, intake_gap, condition):
    with open_workflow(tmp_path, source_adapter=Source(intake_gap)) as service:
        app_id = service.save_application(intake_gap)
        if condition == "paused":
            service.pause_application(app_id, reason="Applicant paused preparation.")
        else:
            with service.records.transaction() as tx:
                app = tx.application(app_id)
                state = tx.preparation(app_id)
                state.refresh_error = "source_timeout: current source applicability is unverified."
                tx.save_preparation(state, app.version)
        status = service.get_application_status(app_id)
        assert status.next_action.description != intake_gap.next_action.description
        assert status.next_action.owner == "applicant"
        assert ("Resume" if condition == "paused" else "Recheck") in status.next_action.description
