"""Synthetic target/refresh/pause journeys; no provider, private files or submissions."""

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event
from types import SimpleNamespace
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import Session

from study_abroad.agent.tools import build_tools
from study_abroad.application.errors import SourceNotFound, WorkflowConflict
from study_abroad.application.runtime import open_workflow
from study_abroad.application.target_resolution import independently_owned_draft
from study_abroad.domain.models import EvidenceState, PreparationState
from study_abroad.domain.workflow import PreparationRecord
from study_abroad.infrastructure.persistence.database import create_sqlite_engine
from study_abroad.infrastructure.persistence.models import WorkflowRecordRow

NOW = datetime(2026, 11, 10, 12, tzinfo=UTC)
FIXTURES = Path(__file__).parent / "fixtures" / "programmes"


class ChangingSource:
    def __init__(self, draft):
        self.draft = draft.model_copy(deep=True)
        self.calls = 0
        self.fail = False

    def read(self, url):
        self.calls += 1
        if self.fail:
            raise SourceNotFound("Controlled public source unavailable.")
        return self.draft.model_dump()


@pytest.fixture
def prepared(tmp_path, draft):
    draft.requirements_complete = True
    for rule in draft.requirements:
        rule.fulfilment = "fact"
    source = ChangingSource(draft)
    with open_workflow(tmp_path / "workspace", source_adapter=source) as service:
        service.clock = lambda: NOW
        app_id = service.save_application(draft)
        service.confirm_applicant_facts(
            app_id,
            {
                "facts": [
                    {
                        "key": "current_qualification",
                        "value": "Synthetic Bachelor",
                        "applicant_confirmed": True,
                    }
                ],
                "requirements": [
                    {
                        "requirement_id": str(r.requirement_id),
                        "fact_keys": ["current_qualification"],
                        "applicant_confirmed_suitable": True,
                    }
                    for r in draft.requirements
                ],
            },
        )
        service.prepare_administrative_answers(app_id)
        yield service, app_id, source


def state_for(service, app_id):
    with service.records.transaction(write=False) as tx:
        return tx.preparation(app_id)


def test_missing_intake_correction_preserves_provisional_record(tmp_path, draft):
    provisional = draft.model_copy(deep=True)
    provisional.target.intake = None
    provisional.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        service.clock = lambda: NOW
        app_id = service.save_application(provisional)
        questions = service.get_target_clarifications(app_id)
        assert questions.missing_fields == ["intake"]
        assert len(questions.questions) == 1
        assert "scholarship" not in questions.questions[0]
        with pytest.raises(WorkflowConflict, match="target information"):
            service.start_preparation(app_id)
        resolution = service.resolve_target(draft, application_id=app_id)
        assert resolution.state == "pending"
        assert service.get_application_status(app_id).pending_target_choices
        result = service.confirm_target_choice(resolution.resolution_id, "correct_provisional")
        assert result.application_id == app_id
        assert len(service.list_applications()) == 1
        assert service.get_application(app_id).draft.target.intake == draft.target.intake
        assert state_for(service, app_id).history[-1]["kind"] == "target_correction"
        assert not service.get_target_clarifications(app_id).missing_fields


def test_exact_duplicate_offers_resume_and_possible_match_needs_explicit_choice(prepared):
    service, app_id, source = prepared
    duplicate = independently_owned_draft(source.draft)
    matches = service.find_matching_applications(duplicate)
    assert len(matches) == 1 and matches[0].match == "exact"
    resolution = service.resolve_target(duplicate)
    assert resolution.state == "pending"
    assert len(service.list_applications()) == 1
    with pytest.raises(WorkflowConflict, match="saved target"):
        service.confirm_target_choice(resolution.resolution_id, "create")
    with pytest.raises(WorkflowConflict, match="Explicitly select"):
        service.confirm_target_choice(resolution.resolution_id, "resume")
    resolved = service.confirm_target_choice(
        resolution.resolution_id, "resume", application_id=app_id
    )
    assert resolved.application_id == app_id
    assert service.confirm_target_choice(resolution.resolution_id, "resume") == resolved
    duplicate.target.intake = None
    duplicate.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    assert service.find_matching_applications(duplicate)[0].match == "possible"
    pending = service.resolve_target(duplicate)
    assert service.get_target_clarifications(app_id).pending_choices[0] == pending


def test_explicit_other_intake_creates_distinct_record_and_preserves_history(prepared):
    service, app_id, source = prepared
    old = service.get_application(app_id)
    previous_state = state_for(service, app_id)
    other = source.draft.model_copy(deep=True)
    other.target.intake = "September 2028"
    resolution = service.resolve_target(other, application_id=app_id)
    result = service.confirm_target_choice(
        resolution.resolution_id, "different_target", expected_version=old.version
    )
    assert result.application_id != app_id
    assert len(service.list_applications()) == 2
    assert service.get_application(app_id) == old
    assert state_for(service, app_id) == previous_state
    assert not state_for(service, result.application_id).confirmations
    assert service.get_application(result.application_id).draft.target.intake == "September 2028"


def test_changed_rule_invalidates_only_its_confirmation_and_preserves_answers(prepared):
    service, app_id, source = prepared
    old = service.get_application(app_id)
    previous = state_for(service, app_id)
    source.draft.requirements[0].text = "Provide a newly required certified qualification."
    refreshed = service.refresh_requirements(app_id)
    state = state_for(service, app_id)
    assert str(old.draft.requirements[0].requirement_id) not in state.confirmations
    assert str(old.draft.requirements[1].requirement_id) in state.confirmations
    assert state.facts == previous.facts and state.answers == previous.answers
    change = state.history[-1]
    assert change["previous_draft"] == old.draft.model_dump(mode="json")
    assert change["new_draft"]["requirements"][0]["text"] == source.draft.requirements[0].text
    assert change["preserved_confirmation_count"] == 1
    assert refreshed.version == old.version + 1
    assert not service.check_application_readiness(app_id).ready_for_review


def test_new_generated_ids_and_source_versions_preserve_unchanged_fulfilment(prepared):
    service, app_id, source = prepared
    previous = state_for(service, app_id)
    source.draft = independently_owned_draft(source.draft)
    for evidence in source.draft.evidence:
        evidence.source_version = "new-page-version-same-rule-excerpts"
        evidence.checked_at = NOW
    service.refresh_requirements(app_id)
    state = state_for(service, app_id)
    assert set(state.confirmations) == {str(r.requirement_id) for r in source.draft.requirements}
    assert state.answers == previous.answers
    assert service.check_application_readiness(app_id).ready_for_review


def test_conflicting_source_keeps_old_new_evidence_and_specific_human_gap(prepared):
    service, app_id, source = prepared
    source.draft.requirements[0].evidence_state = EvidenceState.CONFLICTING
    source.draft.preparation_state = PreparationState.NEEDS_EVIDENCE_REVIEW
    service.refresh_requirements(app_id)
    status = service.get_application_status(app_id)
    assert any("conflicting" in blocker for blocker in status.blockers)
    assert status.sources
    assert status.changes[-1]["previous_draft"]["requirements"][0]["evidence_state"] == "supported"
    assert status.changes[-1]["new_draft"]["requirements"][0]["evidence_state"] == "conflicting"
    assert status.next_action.description == "Check the missing requirements and evidence."


def test_failed_refresh_preserves_last_good_snapshot_and_blocks_readiness(prepared):
    service, app_id, source = prepared
    before = service.get_application(app_id)
    previous = state_for(service, app_id)
    source.fail = True
    with pytest.raises(SourceNotFound):
        service.refresh_requirements(app_id)
    assert service.get_application(app_id).draft == before.draft
    state = state_for(service, app_id)
    assert state.confirmations == previous.confirmations and state.answers == previous.answers
    assert state.last_refresh_succeeded_at is None
    assert state.last_refresh_attempt_at == NOW
    status = service.get_application_status(app_id)
    assert status.refresh_error.startswith("source_unavailable")
    assert status.next_action.description == (
        "Recheck the official source or share an excerpt with permission."
    )
    assert not service.check_application_readiness(app_id).ready_for_review
    source.fail = False
    service.refresh_requirements(app_id)
    assert state_for(service, app_id).refresh_error is None
    assert service.check_application_readiness(app_id).ready_for_review


def test_old_intake_refresh_never_relabels_evidence(prepared):
    service, app_id, source = prepared
    previous = service.get_application(app_id).draft
    source.draft.target.intake = "September 2025"
    with pytest.raises(ValueError, match="intake"):
        service.refresh_requirements(app_id)
    assert service.get_application(app_id).draft == previous
    assert "source_intake_mismatch" in service.get_application_status(app_id).refresh_error


def test_different_programme_refresh_retains_proposed_evidence_for_review(prepared):
    service, app_id, source = prepared
    old = service.get_application(app_id)
    source.draft.target.programme = "Different MSc"
    with pytest.raises(WorkflowConflict, match="different destination"):
        service.refresh_requirements(app_id)
    assert service.get_application(app_id).draft == old.draft
    change = service.get_application_status(app_id).changes[-1]
    assert change["proposed_draft"]["target"]["programme"] == "Different MSc"
    assert change["previous_draft"]["target"]["programme"] == old.draft.target.programme


def test_pause_prevents_preparation_and_review_without_deleting_progress(prepared):
    service, app_id, _ = prepared
    previous = state_for(service, app_id)
    status = service.pause_application(app_id, reason="Applicant requested a break")
    assert status.paused and status.pause_reason == "Applicant requested a break"
    for operation in (
        lambda: service.confirm_applicant_facts(app_id, {}),
        lambda: service.prepare_administrative_answers(app_id),
        lambda: service.refresh_requirements(app_id),
        lambda: service.start_preparation(app_id),
        lambda: service.prepare_submission_review(app_id),
    ):
        with pytest.raises(WorkflowConflict, match="paused"):
            operation()
    assert state_for(service, app_id).answers == previous.answers
    assert not service.check_application_readiness(app_id).ready_for_review
    assert not service.resume_application(app_id).paused
    assert service.check_application_readiness(app_id).ready_for_review


def test_pause_during_external_fetch_stops_at_commit_boundary(prepared):
    service, app_id, source = prepared
    entered, release = Event(), Event()

    class SlowInspection:
        def inspect(self, *args, **kwargs):
            entered.set()
            assert release.wait(5)
            return SimpleNamespace(draft=source.draft.model_copy(deep=True))

    service.inspection_service = SlowInspection()
    old = service.get_application(app_id).draft
    with ThreadPoolExecutor(max_workers=1) as worker:
        work = worker.submit(service.refresh_requirements, app_id)
        try:
            assert entered.wait(5)
            service.pause_application(app_id)
        finally:
            release.set()
        with pytest.raises(WorkflowConflict, match="changed|paused"):
            work.result(timeout=5)
    assert service.get_application(app_id).draft == old
    assert state_for(service, app_id).history[-1]["kind"] == "paused"


def test_preparation_forces_refresh_and_resume_refreshes_only_stale_sources(prepared):
    service, app_id, source = prepared
    refresh_flags = []

    class Inspection:
        def inspect(self, url, intake, *, refresh):
            refresh_flags.append(refresh)
            source.draft = source.draft.model_copy(deep=True)
            for evidence in source.draft.evidence:
                evidence.checked_at = service.clock()
            return SimpleNamespace(draft=source.draft.model_copy(deep=True))

    service.inspection_service = Inspection()
    service.start_preparation(app_id)
    assert refresh_flags == [True]
    service.pause_application(app_id)
    service.resume_application(app_id)
    assert refresh_flags == [True]
    service.pause_application(app_id)
    service.clock = lambda: NOW + timedelta(hours=25)
    service.resume_application(app_id)
    assert refresh_flags == [True, True]
    assert service.check_application_readiness(app_id).ready_for_review


def test_failed_stale_resume_remains_paused_and_expired_deadline_blocks(prepared):
    service, app_id, source = prepared
    service.confirm_application_deadline(
        app_id,
        NOW + timedelta(hours=1),
        source.draft.evidence[0].evidence_id,
        applicant_confirmed=True,
    )
    service.pause_application(app_id)
    service.clock = lambda: NOW + timedelta(hours=25)
    source.fail = True
    with pytest.raises(SourceNotFound):
        service.resume_application(app_id)
    status = service.get_application_status(app_id)
    assert status.paused and status.refresh_error
    assert any("deadline has passed" in blocker for blocker in status.blockers)


def test_changed_deadline_evidence_requires_date_time_zone_review(prepared):
    service, app_id, source = prepared
    service.confirm_application_deadline(
        app_id,
        NOW + timedelta(days=2),
        source.draft.evidence[0].evidence_id,
        applicant_confirmed=True,
    )
    source.draft.evidence[0].excerpt = "The official deadline text has changed."
    service.refresh_requirements(app_id)
    assert any(
        "deadline source changed" in b for b in service.check_application_readiness(app_id).blockers
    )


def test_concurrent_target_creation_is_serial_and_never_duplicates(prepared):
    service, _, source = prepared
    other = source.draft.model_copy(deep=True)
    other.target.intake = "September 2028"
    first = service.resolve_target(other)
    second = service.resolve_target(other)

    def create(resolution):
        return service.confirm_target_choice(resolution.resolution_id, "create")

    with ThreadPoolExecutor(max_workers=2) as worker:
        results = list(worker.map(create, (first, second)))
    assert results[0].application_id == results[1].application_id
    assert all(result.state == "resolved" for result in results)
    assert len(service.list_applications()) == 2


def test_legacy_preparation_payload_defaults_do_not_invent_pause_or_freshness():
    legacy = PreparationRecord.model_validate({"application_id": str(uuid4())})
    assert not legacy.paused and legacy.last_refresh_succeeded_at is None


def test_actual_terminal_process_restart_restores_pause_choices_and_evidence(prepared, tmp_path):
    service, app_id, source = prepared
    source.draft.requirements[0].text = "A changed synthetic requirement."
    service.refresh_requirements(app_id)
    pending = service.resolve_target(source.draft, application_id=app_id)
    service.pause_application(app_id, reason="Restart test")
    workspace = service.documents.workspace
    arguments = tmp_path / "status.json"
    arguments.write_text(json.dumps({"application_id": str(app_id)}))
    command = [
        sys.executable,
        "-c",
        "from study_abroad.clients.terminal.cli import main; main()",
        "workflow",
        "get_application_status",
        "--workspace",
        str(workspace),
        "--fixtures",
        str(FIXTURES),
        "--input-file",
        str(arguments),
    ]
    result = subprocess.run(command, capture_output=True, text=True, timeout=15)
    assert result.returncode == 0, result.stderr
    restored = json.loads(result.stdout)
    assert restored["paused"] and restored["pause_reason"] == "Restart test"
    assert restored["pending_target_choices"][0]["resolution_id"] == str(pending.resolution_id)
    assert restored["sources"][0]["excerpt"] == source.draft.evidence[0].excerpt
    change = next(c for c in restored["changes"] if c["kind"] == "requirements_refresh")
    assert (
        change["previous_draft"]["requirements"][0]["text"]
        != (change["new_draft"]["requirements"][0]["text"])
    )
    # A second independent process cannot start work on the restored paused target.
    command[command.index("get_application_status")] = "prepare_administrative_answers"
    blocked = subprocess.run(command, capture_output=True, text=True, timeout=15)
    assert blocked.returncode == 2 and "paused" in blocked.stderr


def test_upgrade_preserves_legacy_preparation_and_downgrade_refuses_choice_loss(tmp_path, draft):
    database = tmp_path / "applications.sqlite3"
    config = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    config.set_main_option("sqlalchemy.url", f"sqlite:///{database}")
    command.upgrade(config, "0005")
    identifier = uuid4()
    legacy = {"application_id": str(identifier), "history": [{"kind": "legacy_test"}]}
    engine = create_sqlite_engine(database)
    try:
        with Session(engine) as session, session.begin():
            session.add(
                WorkflowRecordRow(
                    kind="preparation", record_id=identifier, application_id=None, payload=legacy
                )
            )
    finally:
        engine.dispose()
    command.upgrade(config, "head")
    command.check(config)
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        with service.records.transaction(write=False) as tx:
            restored = tx.get("preparation", identifier, PreparationRecord)
        assert restored.history == [{"kind": "legacy_test"}] and not restored.paused
        pending = service.resolve_target(draft)
    with pytest.raises(RuntimeError, match="discard.*refused"):
        command.downgrade(config, "0005")
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        assert service.list_target_choices()[0].resolution_id == pending.resolution_id


def test_same_programme_admission_to_scholarship_is_separate_not_provisional_relabel(tmp_path):
    with open_workflow(tmp_path, FIXTURES) as service:
        scholarship = service.search_scholarships()[0]
        draft = service.inspect_programme(
            str(scholarship.target.candidate_url), intake=scholarship.target.intake
        ).data.draft
        draft.target.intake = None
        draft.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
        app_id = service.save_application(draft)
        award = draft.model_copy(deep=True)
        award.application_kind = "scholarship"
        award.scholarship_target_id = scholarship.opportunity_id
        resolution = service.resolve_target(award, application_id=app_id)
        with pytest.raises(WorkflowConflict, match="separate record"):
            service.confirm_target_choice(resolution.resolution_id, "correct_provisional")
        result = service.confirm_target_choice(resolution.resolution_id, "different_target")
        assert service.get_application(app_id).draft.application_kind == "admission"
        assert (
            service.get_application(result.application_id).draft.application_kind == "scholarship"
        )
        assert service.find_matching_applications(award)[0].application_id == result.application_id


def test_pending_distinct_target_does_not_block_unrelated_existing_preparation(prepared):
    service, app_id, source = prepared
    different = source.draft.model_copy(deep=True)
    different.target.intake = "September 2028"
    pending = service.resolve_target(different, application_id=app_id)
    status = service.get_application_status(app_id)
    assert status.pending_target_choices == [pending]
    assert service.check_application_readiness(app_id).ready_for_review


def test_repeated_pause_stops_in_flight_resume_and_keeps_pause(prepared):
    service, app_id, source = prepared
    service.pause_application(app_id)
    service.clock = lambda: NOW + timedelta(hours=25)
    entered, release = Event(), Event()

    class SlowInspection:
        def inspect(self, *args, **kwargs):
            entered.set()
            assert release.wait(5)
            return SimpleNamespace(draft=source.draft.model_copy(deep=True))

    service.inspection_service = SlowInspection()
    with ThreadPoolExecutor(max_workers=1) as worker:
        resume = worker.submit(service.resume_application, app_id)
        try:
            assert entered.wait(5)
            service.pause_application(app_id)
        finally:
            release.set()
        with pytest.raises(WorkflowConflict, match="changed"):
            resume.result(timeout=5)
    assert service.get_application_status(app_id).paused


def test_safe_model_save_preserves_exact_retry_and_requires_explicit_duplicate_choice(prepared):
    service, app_id, source = prepared
    tools = {
        tool.name: tool
        for tool in build_tools(
            repository=service.applications,
            source_adapter=source,
            save_handler=service.safe_save_application,
            status_reader=service.get_application_status,
        )
    }
    draft = service.get_application(app_id).draft
    retry = tools["save_application"].invoke({"draft": draft.model_dump(mode="json")})
    assert retry["ok"] and retry["data"]["application_id"] == str(app_id)
    duplicate = independently_owned_draft(draft)
    pending = tools["save_application"].invoke({"draft": duplicate.model_dump(mode="json")})
    assert not pending["ok"] and pending["error"]["code"] == "target_choice_required"
    assert pending["error"]["matches"][0]["application_id"] == str(app_id)
    repeated = tools["save_application"].invoke({"draft": duplicate.model_dump(mode="json")})
    assert repeated == pending and len(service.list_applications()) == 1
    service.confirm_target_choice(
        pending["error"]["resolution_id"], "resume", application_id=app_id
    )
    resolved_retry = tools["save_application"].invoke({"draft": duplicate.model_dump(mode="json")})
    assert resolved_retry["ok"] and resolved_retry["data"]["application_id"] == str(app_id)
    assert resolved_retry["data"]["reused_confirmed_choice"]
    assert resolved_retry["data"]["new_draft_saved"] is False
    assert len(service.list_target_choices()) == 1
    assert service.check_application_readiness(app_id).ready_for_review
    service.pause_application(app_id)
    status = tools["get_application_status"].invoke({"application_id": str(app_id)})
    assert status["data"]["paused"] and status["data"]["sources"]
    assert status["data"]["changes"][-1]["kind"] == "paused"


def test_explicit_different_target_can_reject_a_possible_match(tmp_path, draft):
    original = draft.model_copy(deep=True)
    original.target.intake = None
    original.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        old_id = service.save_application(original)
        proposal = independently_owned_draft(draft)
        resolution = service.resolve_target(proposal, application_id=old_id)
        assert [match.match for match in resolution.matches] == ["possible"]
        confirmed = service.confirm_target_choice(resolution.resolution_id, "different_target")
        assert confirmed.application_id != old_id
        assert service.get_application(old_id).draft == original
        assert (
            service.get_application(confirmed.application_id).draft.target.intake
            == draft.target.intake
        )
        assert service.safe_save_application(proposal).application_id == confirmed.application_id
        assert len(service.list_applications()) == 2
        assert all(choice.state == "resolved" for choice in service.list_target_choices())


def test_repeated_incomplete_different_target_choices_create_one_record(tmp_path, draft):
    original = draft.model_copy(deep=True)
    original.target.intake = None
    original.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    proposal = independently_owned_draft(draft)
    proposal.target.qualification = None
    proposal.preparation_state = PreparationState.NEEDS_TARGET_CLARIFICATION
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        old_id = service.save_application(original)
        choices = [service.resolve_target(proposal, application_id=old_id) for _ in range(2)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(
                pool.map(
                    lambda choice: service.confirm_target_choice(
                        choice.resolution_id, "different_target"
                    ),
                    choices,
                )
            )
        assert results[0].application_id == results[1].application_id != old_id
        assert len(service.list_applications()) == 2
        assert service.safe_save_application(proposal).application_id == results[0].application_id


def test_safe_model_save_no_match_is_atomic_and_retains_draft_identity(tmp_path, draft):
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        with ThreadPoolExecutor(max_workers=2) as worker:
            identifiers = list(worker.map(service.safe_save_application, (draft, draft)))
        assert identifiers[0] == identifiers[1]
        assert len(service.list_applications()) == 1
        assert service.get_application(identifiers[0]).draft == draft


def test_semantic_confirmation_change_on_identical_refresh_invalidates_review_version(
    tmp_path, draft
):
    draft.requirements_complete = True
    first = draft.requirements[0]
    first.fulfilment = "fact"
    draft.requirements = [first, first.model_copy(update={"requirement_id": uuid4()}, deep=True)]
    with open_workflow(tmp_path, source_adapter=ChangingSource(draft)) as service:
        service.clock = lambda: NOW
        app_id = service.save_application(draft)
        service.confirm_applicant_facts(
            app_id,
            {
                "facts": [
                    {"key": "grade", "value": "Synthetic grade", "applicant_confirmed": True}
                ],
                "requirements": [
                    {
                        "requirement_id": str(r.requirement_id),
                        "fact_keys": ["grade"],
                        "applicant_confirmed_suitable": True,
                    }
                    for r in draft.requirements
                ],
            },
        )
        version = service.get_application(app_id).version
        assert len(state_for(service, app_id).confirmations) == 2
        refreshed = service.refresh_requirements(app_id)
        assert refreshed.draft == draft and refreshed.version == version + 1
        assert not state_for(service, app_id).confirmations
