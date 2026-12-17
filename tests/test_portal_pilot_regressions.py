"""Review regressions: shared truth, historical operations and exact manual preparation."""

from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from test_browser_workspace import client, runtime
from test_portal_pilot import (
    approved,
    base,
    current_handoff,
    original,
    report,
    review,
    save,
    start,
)

from study_abroad.agent.chat import ChatError
from study_abroad.application import hit_portal_route as hit
from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.home_journey import update_lifecycle
from study_abroad.application.portal_pilot import (
    PortalPilot,
    ProgressAction,
    ReconcileAction,
    SavePreparation,
    StartPreparation,
)
from study_abroad.application.runtime import open_workflow
from study_abroad.application.workspace_archive import backup, restore
from study_abroad.domain.models import ProgrammeTarget
from study_abroad.domain.workflow import Approval, Document
from study_abroad.infrastructure.persistence.workflow import WorkflowConflict

FIXTURES = Path(__file__).parent / "fixtures/programmes"
NOW = datetime(2026, 12, 8, 12, tzinfo=UTC)


@pytest.fixture
def service(tmp_path):
    with open_workflow(tmp_path / "synthetic-portal-review", FIXTURES) as workflow:
        workflow.clock = lambda: NOW
        yield PortalPilot(workflow)


def confirm(workflow, app, key, value, *, replace=True):
    return workflow.confirm_applicant_facts(
        app,
        {
            "facts": [
                {
                    "key": key,
                    "value": value,
                    "applicant_confirmed": True,
                    "replace_existing": replace,
                }
            ]
        },
    )


def reconcile(service, app, handoff_id, step, result):
    handoff = next(h for h in service.view(app)["handoffs"] if h["handoff_id"] == str(handoff_id))
    command = ReconcileAction(
        action="reconcile",
        action_id=uuid4(),
        handoff_id=handoff_id,
        expected_handoff_version=handoff["version"],
        step=step,
        result=result,
        checked_official_records=True,
    )
    service.command(app, command)
    return command


def lifecycle(service, app, operation, value):
    return update_lifecycle(
        service.workflow,
        app,
        uuid4(),
        service.workflow.get_application(app).version,
        operation,
        value,
        str(uuid4()),
    )


def test_new_freeze_uses_current_shared_facts_not_a_stale_portal_copy(service):
    app, _ = start(service)
    approved(service, app)
    old_package = service.view(app)["package"]
    confirm(service.workflow, app, "legal_name", "New shared confirmed name")
    view = service.view(app)
    assert view["confirmed_application_facts"]["legal_name"]["value"] == "New shared confirmed name"
    assert "facts" not in view["record"]
    assert not view["package_current"]
    review(service, app)
    package = service.view(app)["package"]
    assert package["package_id"] != old_package["package_id"]
    assert (
        next(f for f in package["facts"] if f["key"] == "legal_name")["value"]
        == "New shared confirmed name"
    )
    assert next(f for f in package["facts"] if f["key"] == "legal_name")["version"] == 2


def test_conflicting_shared_fact_blocks_review_until_explicit_reconfirmation(service):
    app, _ = start(service)
    save(service, app)
    confirm(
        service.workflow, app, "passport_number", "Proposed conflicting passport", replace=False
    )
    view = service.view(app)
    assert "passport_number" in view["fact_conflicts"]
    with pytest.raises(WorkflowConflict, match="conflicting facts"):
        review(service, app)
    save(service, app)
    assert not service.view(app)["fact_conflicts"]
    review(service, app)


def test_replaced_then_revoked_approval_cannot_resurrect_the_old_grant(service):
    app, _ = start(service)
    first = approved(service, app)["approval"]
    review(service, app, "approve")
    second = service.view(app)["approval"]
    assert first["approval_id"] != second["approval_id"]
    review(service, app, "revoke")
    with pytest.raises(WorkflowConflict, match="not active"):
        review(service, app, "handoff", approval_id=first["approval_id"])
    with service.records.transaction(write=False) as tx:
        old = tx.get("portal_approval", UUID(first["approval_id"]), Approval)
        assert old.revoked_at and not old.consumed_at
    assert not service.view(app)["handoffs"]


def test_reported_submission_cannot_go_through_unknown_to_not_sent(service):
    app, _ = start(service)
    approved(service, app)
    review(service, app, "handoff")
    report(service, app, "user_reported")
    handoff = current_handoff(service.view(app))
    for state in ("waiting", "outcome_unknown"):
        with pytest.raises(WorkflowConflict, match="cannot be reset"):
            report(service, app, state)
    with pytest.raises(WorkflowConflict, match="selected uncertain step"):
        reconcile(service, app, handoff["handoff_id"], "submission", "not_sent")
    with pytest.raises(ChatError, match="cannot be cleared"):
        lifecycle(service, app, "applicant_reported", False)
    assert service.workflow.get_submission_status(app).state == "applicant_reported"
    with pytest.raises(WorkflowConflict, match="reported submission"):
        review(service, app)


def test_reconciliation_is_one_step_and_never_invents_a_submission(service):
    app, _ = start(service)
    approved(service, app)
    review(service, app, "handoff")
    for step in ("registration", "fee", "submission"):
        report(service, app, "outcome_unknown", step=step)
    handoff = current_handoff(service.view(app))
    reconcile(service, app, handoff["handoff_id"], "registration", "reported_complete")
    view = service.view(app)
    assert {entry["step"] for entry in view["pending_steps"]} == {"fee", "submission"}
    assert view["lifecycle"]["applicant_reported_at"] is None
    assert view["lifecycle"]["submission_unknown_at"]
    reconcile(service, app, handoff["handoff_id"], "fee", "reported_complete")
    assert service.view(app)["lifecycle"]["applicant_reported_at"] is None
    reconcile(service, app, handoff["handoff_id"], "submission", "not_sent")
    view = service.view(app)
    assert not view["pending_steps"] and view["lifecycle"]["submission_unknown_at"] is None
    assert service.workflow.get_submission_status(app).state == "not_submitted"
    save(service, app)


@pytest.mark.parametrize(
    "step,state",
    [
        ("submission", "outcome_unknown"),
        ("submission", "user_reported"),
        ("fee", "outcome_unknown"),
    ],
)
def test_late_h1_truth_is_accepted_and_blocks_h2_even_after_replacement(service, step, state):
    app, _ = start(service)
    approved(service, app)
    review(service, app, "handoff")
    first = current_handoff(service.view(app))
    late = ProgressAction(
        action="report",
        action_id=uuid4(),
        handoff_id=first["handoff_id"],
        expected_handoff_version=first["version"],
        step=step,
        state=state,
    )
    approved(service, app)
    review(service, app, "handoff")
    second = current_handoff(service.view(app))
    service.command(app, late)
    view = service.view(app)
    assert len(view["handoffs"]) == 2
    assert view["handoffs"][0]["progress"][step]["state"] == state
    assert current_handoff(view)["handoff_id"] == second["handoff_id"]
    assert not current_handoff(view)["progress"]
    assert not view["package_current"]
    with pytest.raises(WorkflowConflict, match="reported submission|Outcome unknown"):
        save(service, app)
    if state == "outcome_unknown":
        reconcile(service, app, first["handoff_id"], step, "not_sent")
        assert service.command(app, late)  # Replay must not undo later reconciliation.
        assert not service.view(app)["pending_steps"]
    else:
        assert service.workflow.get_submission_status(app).state == "applicant_reported"


def test_older_unknown_cannot_overwrite_newer_reported_submission(service):
    app, _ = start(service)
    approved(service, app)
    review(service, app, "handoff")
    first = current_handoff(service.view(app))
    approved(service, app)
    review(service, app, "handoff")
    report(service, app, "user_reported")
    service.command(
        app,
        ProgressAction(
            action="report",
            action_id=uuid4(),
            handoff_id=first["handoff_id"],
            expected_handoff_version=first["version"],
            step="submission",
            state="outcome_unknown",
        ),
    )
    status = service.workflow.get_application_status(app)
    assert status.journey.applicant_reported
    assert status.journey.submission.state == "outcome_unknown"
    assert "reconcile" in status.next_action.description
    assert service.workflow.get_submission_status(app).state == "outcome_unknown"
    reconcile(service, app, first["handoff_id"], "submission", "not_sent")
    assert service.workflow.get_submission_status(app).state == "applicant_reported"
    assert not service.workflow.get_submission_status(app).verified_live_submission
    with pytest.raises(WorkflowConflict, match="reported submission"):
        save(service, app)


def test_detail_shows_hit_only_for_supported_routes_or_saved_portal_records(tmp_path, draft):
    browser = BrowserWorkspace(runtime(tmp_path / "portal-visibility"))
    with browser.workflow(initialize=True) as workflow:
        workflow.clock = lambda: NOW
        other = workflow.save_application(draft)
        app, _ = start(PortalPilot(workflow))
        unbound = workflow.save_application(hit.named_draft("admission"))
        assert not PortalPilot(workflow).view(unbound)["available"]
    assert browser.application_detail(str(other))["show_hit_portal"] is False
    assert browser.application_detail(str(app))["show_hit_portal"] is True
    assert browser.application_detail(str(unbound))["show_hit_portal"] is True

    with browser.workflow() as workflow:
        workflow.clock = lambda: NOW
        service = PortalPilot(workflow)
        approved(service, app)
        review(service, app, "handoff")
        report(service, app, "outcome_unknown")
        with service.records.transaction() as tx:
            current = tx.application(app)
            updated = current.draft.model_copy(deep=True)
            updated.target = ProgrammeTarget.model_validate(
                {**updated.target.model_dump(), "intake": "2028"}
            )
            tx.save_preparation(tx.preparation(app), current.version, updated)
        assert not hit.matches_route(workflow.get_application(app))
        assert service.view(app)["pending_steps"]
    assert browser.application_detail(str(app))["show_hit_portal"] is True


def test_historical_operation_remains_reportable_after_target_edit_and_archive(service):
    app, _ = start(service)
    approved(service, app)
    review(service, app, "handoff")
    first = current_handoff(service.view(app))
    with service.records.transaction() as tx:
        current = tx.application(app)
        draft = current.draft.model_copy(deep=True)
        draft.target = ProgrammeTarget.model_validate(
            {**draft.target.model_dump(), "intake": "2028"}
        )
        state = tx.preparation(app)
        state.archived = True
        tx.save_preparation(state, current.version, draft)
    service.command(
        app,
        ProgressAction(
            action="report",
            action_id=uuid4(),
            handoff_id=first["handoff_id"],
            expected_handoff_version=first["version"],
            step="fee",
            state="outcome_unknown",
        ),
    )
    view = service.view(app)
    assert not view["available"] and view["handoffs"]
    reconcile(service, app, first["handoff_id"], "fee", "reported_complete")
    assert not service.view(app)["pending_steps"]
    assert service.view(app)["lifecycle"]["applicant_reported_at"] is None


def test_linked_award_rejects_other_language_and_requires_matching_identity(service):
    admission, _ = start(service)
    save(service, admission)
    with pytest.raises(WorkflowConflict, match="instruction language"):
        service.start(
            StartPreparation(
                action_id=uuid4(),
                application_kind="scholarship",
                instruction_language="Chinese",
                linked_admission_id=admission,
                confirmed_exact_route=True,
            )
        )
    award, _ = start(service, admission=admission)
    save(service, award)
    confirm(service.workflow, award, "passport_number", "DIFFERENT-APPLICANT")
    with pytest.raises(WorkflowConflict, match="Passport number.*linked admission"):
        review(service, award)
    save(service, award)
    review(service, award)
    confirm(service.workflow, admission, "legal_name", "Updated admission identity")
    assert not service.view(award)["package_current"]
    with pytest.raises(WorkflowConflict, match="Legal name.*linked admission"):
        review(service, award)


@pytest.mark.parametrize(
    "mode,email,permitted",
    [
        ("first_time", "synthetic@gmail.com", False),
        ("first_time", "synthetic@googlemail.com", False),
        ("first_time", "synthetic@example.invalid", True),
        ("existing_student", "synthetic@gmail.com", True),
    ],
)
def test_non_gmail_condition_is_first_time_registration_only(service, mode, email, permitted):
    app, _ = start(service)
    request = SavePreparation(
        **base(service, app),
        action="save",
        confirmed_facts=True,
        confirmed_sources=True,
        registration_mode=mode,
        studying_in_china=False,
        documents={},
        award_phase="unknown",
        facts={
            "legal_name": "Synthetic Applicant",
            "passport_number": "SYNTH-ONLY",
            "registration_email": email,
        },
    )
    if permitted:
        service.command(app, request)
        review(service, app)
        package = service.view(app)["package"]
        assert package["scope"]["registration_mode"] == mode
        source = next(s for s in package["sources"] if s["url"] == hit.REGISTRATION)
        assert "first-time" in source["scope"] and "not general contact" in source["scope"]
        assert "do not guarantee portal notices" in source["excerpt"]
    else:
        with pytest.raises(WorkflowConflict, match="non-Gmail"):
            service.command(app, request)
        assert service.view(app)["package"] is None
    # The ordinary confirmed contact fact is not subject to the registration-only condition.
    confirm(service.workflow, app, "email", "general-contact@gmail.com")
    assert (
        service.view(app)["confirmed_application_facts"]["email"]["value"]
        == "general-contact@gmail.com"
    )
    if permitted:
        review(service, app)


def test_shared_lifecycle_home_plan_status_and_export_roundtrip(tmp_path):
    rt = runtime(tmp_path / "synthetic-workspace")
    workspace = BrowserWorkspace(rt)
    with workspace.workflow(initialize=True) as workflow:
        workflow.clock = lambda: NOW
        service = PortalPilot(workflow)
        admission, _ = start(service)
        award, _ = start(service, admission=admission)
        doc = original(service, award)
        approved(service, award)
        review(service, award, "handoff")
        report(service, award, "outcome_unknown")
        assert workflow.get_submission_status(award).state == "outcome_unknown"
    with client(rt) as c:
        rows = {row["application_id"]: row for row in c.get("/api/home/journey").json()["data"]}
        assert rows[str(award)]["submission"]["state"] == "outcome_unknown"
        assert rows[str(award)]["submission"]["provenance"] == "applicant_report"
        detail = c.get(f"/api/applications/{award}").json()["data"]
        assert "reconcile" in detail["status"]["next_action"]["description"]
    with workspace.workflow() as workflow:
        workflow.clock = lambda: NOW
        service = PortalPilot(workflow)
        first = current_handoff(service.view(award))
        reconcile(service, award, first["handoff_id"], "submission", "reported_complete")
        assert workflow.get_submission_status(award).state == "applicant_reported"
    with client(rt) as c:
        home = {row["application_id"]: row for row in c.get("/api/home/journey").json()["data"]}
        plan = {row["application_id"]: row for row in c.get("/api/plan").json()["data"]}
        row = home[str(award)]
        assert row["stage"] == "waiting" and row["award_phase"] == "applying"
        assert (
            row["submission"]["provenance"] == "applicant_report"
            and row["submission"]["receipt"] is None
        )
        assert plan[str(award)]["journey"]["submission"] == row["submission"]
        assert home[str(admission)]["submission"] is None
        update = c.put(
            f"/api/applications/{award}/lifecycle",
            json={
                "action_id": str(uuid4()),
                "expected_version": row["version"],
                "operation": "award_phase",
                "value": "holding",
            },
        )
        assert update.status_code == 200 and update.json()["data"]["award_phase"] == "holding"
        denied = c.put(
            f"/api/applications/{award}/lifecycle",
            json={
                "action_id": str(uuid4()),
                "expected_version": update.json()["data"]["version"],
                "operation": "applicant_reported",
                "value": False,
            },
        )
        assert denied.status_code == 409
    archive = tmp_path / "synthetic-backup.zip"
    backup(workspace.workspace, archive, stopped=True)
    restored = tmp_path / "synthetic-restored"
    restore(archive, restored)
    reopened = BrowserWorkspace(runtime(restored))
    with reopened.workflow() as workflow:
        view = PortalPilot(workflow).view(award)
        assert view["lifecycle"]["applicant_reported_at"]
        assert view["lifecycle"]["award_phase"] == "holding"
        assert view["lifecycle"]["institution_receipt"] is None
        assert view["handoffs"][0]["progress"]["submission"]["state"] == "user_reported"
        assert not view["handoffs"][0]["institution_confirmed"]
        with workflow.records.transaction(write=False) as tx:
            assert tx.get("document", doc.document_id, Document).sha256 == doc.sha256


@pytest.mark.parametrize(
    "operation,value",
    [
        ("applicant_reported", True),
        ("institution_acknowledged", "Synthetic manually entered receipt"),
    ],
)
def test_regular_application_report_prevents_portal_retry_in_both_directions(
    service, operation, value
):
    app, _ = start(service)
    approved(service, app)
    lifecycle(service, app, operation, value)
    with pytest.raises(WorkflowConflict, match="reported submission"):
        review(service, app, "handoff")
    with pytest.raises(WorkflowConflict, match="reported submission"):
        save(service, app)
    if operation == "institution_acknowledged":
        lifecycle(service, app, operation, None)
        assert service.workflow.get_submission_status(app).state == "applicant_reported"
        with pytest.raises(WorkflowConflict, match="reported submission"):
            review(service, app)


def test_portal_reported_award_is_seen_by_other_awards_without_record_disclosure(service):
    admission, _ = start(service)
    first, _ = start(service, admission=admission)
    second, _ = start(service, admission=admission)
    approved(service, first)
    review(service, first, "handoff")
    report(service, first, "user_reported")
    save(service, second, phase="applying")
    review(service, second)
    view = service.view(second)
    assert any("Applying conflict" in warning for warning in view["warnings"])
    assert str(first) not in str(view["package"])
    lifecycle(service, first, "award_phase", "holding")
    save(service, second, phase="holding")
    assert any("Holding conflict" in warning for warning in service.view(second)["warnings"])
