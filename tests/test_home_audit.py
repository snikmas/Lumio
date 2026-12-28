"""The reminders and next steps agree across subsequent reads of the same workspace."""

from datetime import timedelta
from uuid import uuid4

from deadline_notification_fixtures import NOW, save_application
from test_browser_workspace import runtime
from test_portal_pilot import pilot as pilot
from test_portal_pilot import report
from test_portal_pilot_progress import prepared_handoff

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.deadline_notifications import DeadlineNotifications
from study_abroad.application.home_journey import update_lifecycle


def test_retire_filing_reminder_and_restore_only_when_filing_reopens(tmp_path):
    rt = runtime(tmp_path)
    workspace = BrowserWorkspace(rt)
    app, source = save_application(rt, checked_at=NOW, closing="2026-11-18")
    due = NOW + timedelta(hours=4)
    with workspace.workflow() as workflow:
        workflow.clock = lambda: NOW
        workflow.confirm_application_deadline(
            app, due, source.evidence_id, applicant_confirmed=True
        )
    after = due + timedelta(hours=2)
    inbox = DeadlineNotifications(workspace, clock=lambda: after)
    assert [r["kind"] for r in inbox.inbox()["items"]] == ["deadline_overdue"]
    for operation, value in [
        ("applicant_reported", True),
        ("institution_acknowledged", "Receipt"),
        ("result", "Accepted"),
        ("result", None),
        ("institution_acknowledged", None),
        ("applicant_reported", False),
    ]:
        with workspace.workflow() as workflow:
            workflow.clock = lambda: after
            update_lifecycle(
                workflow,
                app,
                str(uuid4()),
                workflow.get_application(app).version,
                operation,
                value,
                operation,
            )
        kinds = [r["kind"] for r in inbox.inbox()["items"]]
        assert kinds == (["deadline_overdue"] if value is False else [])


def test_report_receipt_and_result_do_not_reconcile_a_different_attempt(pilot):
    app, _, _ = prepared_handoff(pilot)
    report(pilot, app, "outcome_unknown")
    workflow = pilot.workflow
    for operation, value in [
        ("applicant_reported", True),
        ("institution_acknowledged", "Receipt"),
        ("result", "Accepted"),
    ]:
        row = update_lifecycle(
            workflow,
            app,
            str(uuid4()),
            workflow.get_application(app).version,
            operation,
            value,
            operation,
        )
        assert row["applicant_reported"] and not row["closed"]
        assert row["submission"]["state"] == "outcome_unknown"
        assert row["tasks"][0]["kind"] == "submission_review"
        assert workflow.get_submission_status(app).state == "outcome_unknown"
        assert workflow.get_application_status(app).journey.stage == "waiting"
        assert pilot.view(app)["pending_steps"]
