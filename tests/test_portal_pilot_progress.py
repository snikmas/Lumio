"""Current-operation progress preserves reviewed inputs; material and uncertain changes do not."""

from pathlib import Path
from uuid import UUID, uuid4

import pytest
from test_portal_assistant import response, send, snapshot
from test_portal_pilot import (
    FIXTURES,
    NOW,
    current_handoff,
    original,
    report,
    review,
    save,
    start,
)
from test_portal_pilot import (
    pilot as pilot,
)

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.chat_runtime import create_chat_runtime
from study_abroad.application.errors import WorkflowConflict
from study_abroad.application.portal_pilot import PortalPilot, ReconcileAction
from study_abroad.domain.workflow import Document

STEPS = ("registration", "authentication", "verification", "form_entry")


def clocked_runtime(workspace):
    runtime = create_chat_runtime(workspace=workspace, provider="fixture", fixtures=FIXTURES)
    build = runtime.applications._workflow

    def workflow(repository):
        result = build(repository)
        result.clock = lambda: NOW
        return result

    runtime.applications._workflow = workflow
    return runtime


def progress_snapshots(workspace: Path, *, with_history=False):
    """Real service/assistant snapshots also consumed by the intercepted browser regression."""
    runtime = clocked_runtime(workspace)
    browser = BrowserWorkspace(runtime)
    frames, commands = [], []

    def capture(service, application_id, chat):
        view = service.view(application_id)
        before = snapshot(runtime)
        answer = send(runtime, chat, "portal-review")  # Actual fixture graph, no provider.
        with service.records.transaction(write=False) as tx:
            history = tx.preparation(application_id).history
        frames.append({
            "view": view,
            "application": service.workflow.get_application(application_id).model_dump(mode="json"),
            "assistant": response(answer),
            "reference": answer["messages"][-1]["data"]["additional_kwargs"]["portal_review"],
            "read_only": snapshot(runtime) == before,
            "reports": [item for item in history if item.get("kind") == "portal_step_report"],
        })

    with browser.workflow(initialize=True) as workflow:
        workflow.clock = lambda: NOW
        service = PortalPilot(workflow)
        application_id, _ = start(service)
        document = original(service, application_id, "synthetic-progress-passport.pdf")
        save(service, application_id, documents={
            "passport": [{"document_id": document.document_id, "version": document.version}]
        })
        review(service, application_id)
        review(service, application_id, "approve")
        review(service, application_id, "handoff")
        if with_history:
            review(service, application_id)
            review(service, application_id, "approve")
            review(service, application_id, "handoff")
        chat = runtime.create("Synthetic current handoff progress")["session_id"]
        runtime.select(chat, str(application_id))
        capture(service, application_id, chat)
        for step in STEPS:
            _, command = report(service, application_id, "user_reported", step=step)
            commands.append(command.model_dump(mode="json"))
            capture(service, application_id, chat)

    # New runtime/SQLite and graph contexts, not an in-memory continuation or copied record.
    runtime = clocked_runtime(workspace)
    browser = BrowserWorkspace(runtime)
    with browser.workflow() as workflow:
        workflow.clock = lambda: NOW
        capture(PortalPilot(workflow), application_id, chat)
    return {
        "frames": frames, "commands": commands,
        "documents": [{
            "document_id": str(document.document_id), "filename": document.filename,
            "version": document.version, "kind": document.kind, "size": document.size,
        }],
    }


def test_sequential_current_reports_and_reopened_assistant_keep_one_exact_handoff(tmp_path):
    evidence = progress_snapshots(tmp_path / "synthetic-progress")
    initial = evidence["frames"][0]
    handoff = current_handoff(initial["view"])
    for index, frame in enumerate(evidence["frames"]):
        completed = min(index, len(STEPS))
        view = frame["view"]
        current = current_handoff(view)
        assert view["package_current"]
        assert frame["application"] == initial["application"]
        assert view["package"] == initial["view"]["package"]
        assert view["approval"] == initial["view"]["approval"]
        assert view["approval"]["consumed_at"]
        assert len(view["handoffs"]) == 1 and current["handoff_id"] == handoff["handoff_id"]
        assert current["version"] == handoff["version"] + completed
        assert view["record"]["revision"] == initial["view"]["record"]["revision"] + completed
        assert list(current["progress"]) == list(STEPS[:completed])
        assert all(item["state"] == "user_reported" for item in current["progress"].values())
        assert all(
            item["provenance"] == "applicant_report" for item in current["progress"].values()
        )
        assert [item["step"] for item in frame["reports"]] == list(STEPS[:completed])
        assert view["lifecycle"] == initial["view"]["lifecycle"] and not view["pending_steps"]
        assert frame["assistant"]["data"]["state"] == "handoff_saved"
        assert frame["assistant"]["data"]["handoff"] == "current"
        assert not frame["assistant"]["data"]["institution_confirmed"]
        assert frame["reference"] == {
            "application_id": view["record"]["application_id"],
            "application_version": view["application_version"],
            "preparation_revision": view["record"]["revision"],
            "package_id": view["package"]["package_id"],
        }
        assert frame["read_only"]


def prepared_handoff(service, *, award=False):
    admission, _ = start(service)
    application_id = start(service, admission=admission)[0] if award else admission
    document = original(service, application_id)
    save(service, application_id, documents={
        "passport": [{"document_id": document.document_id, "version": document.version}]
    })
    review(service, application_id)
    review(service, application_id, "approve")
    review(service, application_id, "handoff")
    report(service, application_id, "user_reported", step="registration")
    assert service.view(application_id)["package_current"]
    return application_id, admission, document


@pytest.mark.parametrize("change", [
    "document_version", "original_bytes", "facts", "intake", "expiry", "actor",
    "linked_admission", "conflict", "award_phase", "deadline", "paused",
])
def test_progress_cannot_renew_a_materially_changed_handoff(pilot, change):
    app, admission, document = prepared_handoff(pilot, award=True)
    reviewed = pilot.view(app)
    if change == "document_version":
        with pilot.records.transaction() as tx:
            stored = tx.get("document", document.document_id, Document)
            stored.version += 1
            tx.put("document", stored.document_id, stored)
    elif change == "original_bytes":
        (pilot.workflow.documents.workspace / document.relative_path).write_bytes(
            b"changed synthetic"
        )
    elif change in {"facts", "linked_admission"}:
        pilot.workflow.confirm_applicant_facts(
            admission if change == "linked_admission" else app,
            {"facts": [{
                "key": "legal_name", "value": "Changed synthetic identity",
                "applicant_confirmed": True, "replace_existing": True,
            }]},
        )
    elif change == "expiry":
        from datetime import timedelta

        pilot.clock = lambda: NOW + timedelta(hours=24)
    elif change == "actor":
        actor = pilot.actor
        pilot.actor = "another-synthetic-applicant"
        try:
            with pytest.raises(WorkflowConflict):
                report(pilot, app, "user_reported", step="authentication")
        finally:
            pilot.actor = actor
        assert pilot.view(app) == reviewed
        return
    elif change == "conflict":
        other_admission, _ = start(pilot)
        start(pilot, admission=other_admission)
    else:
        with pilot.records.transaction() as tx:
            current, state = tx.application(app), tx.preparation(app)
            draft = None
            if change == "intake":
                draft = current.draft.model_copy(deep=True)
                draft.target.intake = "2028"
            elif change == "award_phase":
                state.lifecycle.award_phase = "holding"
                state.lifecycle.award_phase_recorded_at = NOW
            elif change == "deadline":
                state.deadline = NOW
            else:
                state.paused = True
            tx.save_preparation(state, current.version, draft)
    assert not pilot.view(app)["package_current"]
    version = pilot.workflow.get_application(app).version
    report(pilot, app, "user_reported", step="authentication")
    current = pilot.view(app)
    assert not current["package_current"]
    assert current["package"] == reviewed["package"]
    assert current["approval"] == reviewed["approval"]
    assert pilot.workflow.get_application(app).version == version + 1
    assert current_handoff(current)["progress"]["authentication"]["state"] == "user_reported"


def test_progress_replay_and_stale_versions_cannot_repeat_or_overwrite_completed_steps(pilot):
    app, _, _ = prepared_handoff(pilot)
    receipt, command = report(pilot, app, "user_reported", step="authentication")
    report(pilot, app, "user_reported", step="verification")
    before = pilot.view(app)
    assert pilot.command(app, command) == receipt
    assert pilot.view(app) == before
    stale = command.model_copy(update={"action_id": uuid4(), "state": "waiting"})
    with pytest.raises(WorkflowConflict, match="handoff changed"):
        pilot.command(app, stale)
    assert pilot.view(app) == before and before["package_current"]
    with pytest.raises(WorkflowConflict):
        review(pilot, app, "handoff")
    assert len(pilot.view(app)["handoffs"]) == 1


@pytest.mark.parametrize("state", ["outcome_unknown", "user_reported"])
def test_late_submission_and_reconciliation_never_reactivate_old_current_progress(pilot, state):
    app, _, _ = prepared_handoff(pilot)
    old = current_handoff(pilot.view(app))
    review(pilot, app)
    review(pilot, app, "approve")
    review(pilot, app, "handoff")
    latest = current_handoff(pilot.view(app))
    report(pilot, app, state, step="submission", handoff_id=old["handoff_id"],
           expected_handoff_version=old["version"])
    report(pilot, app, "user_reported", step="authentication")
    assert not pilot.view(app)["package_current"]
    assert current_handoff(pilot.view(app))["handoff_id"] == latest["handoff_id"]
    if state == "outcome_unknown":
        earlier = next(
            h for h in pilot.view(app)["handoffs"] if h["handoff_id"] == old["handoff_id"]
        )
        pilot.command(app, ReconcileAction(
            action="reconcile", action_id=uuid4(), handoff_id=UUID(old["handoff_id"]),
            expected_handoff_version=earlier["version"], step="submission",
            result="not_sent", checked_official_records=True,
        ))
        assert not pilot.view(app)["pending_steps"]
        report(pilot, app, "user_reported", step="verification")
        assert not pilot.view(app)["package_current"]
    else:
        assert pilot.view(app)["lifecycle"]["applicant_reported_at"]
        assert pilot.workflow.get_submission_status(app).state == "applicant_reported"
        assert not pilot.workflow.get_submission_status(app).verified_live_submission


@pytest.mark.parametrize("step", ["registration", "fee"])
def test_reconciling_a_current_uncertain_step_does_not_renew_its_old_grant(pilot, step):
    app, _, _ = prepared_handoff(pilot)
    report(pilot, app, "outcome_unknown", step=step)
    report(pilot, app, "user_reported", step="authentication")
    view = pilot.view(app)
    assert not view["package_current"]
    assert view["pending_steps"] == [{"handoff_id": view["record"]["handoff_id"], "step": step}]
    handoff = current_handoff(view)
    pilot.command(app, ReconcileAction(
        action="reconcile", action_id=uuid4(), handoff_id=handoff["handoff_id"],
        expected_handoff_version=handoff["version"], step=step,
        result="not_sent", checked_official_records=True,
    ))
    assert not pilot.view(app)["pending_steps"]
    report(pilot, app, "user_reported", step="verification")
    assert not pilot.view(app)["package_current"]
    assert pilot.workflow.get_submission_status(app).state == "not_submitted"
