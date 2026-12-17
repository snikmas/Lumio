from datetime import UTC, datetime
from uuid import uuid4

import pytest
from test_applications import fixture_data

from study_abroad.application import deadline_notifications
from study_abroad.application.preparation import preview_preparation
from study_abroad.application.tool_runtime import WorkspaceApplications
from study_abroad.domain.models import SourceMode

BASE = "/api/deadline-notifications"

NOW = datetime(2026, 11, 18, 12, tzinfo=UTC)


@pytest.fixture
def clock(monkeypatch):
    current = [NOW]
    monkeypatch.setattr(deadline_notifications, "utcnow", lambda: current[0])
    create_workflow = WorkspaceApplications._workflow

    def workflow(applications, repository):
        service = create_workflow(applications, repository)
        service.clock = lambda: current[0]
        return service

    monkeypatch.setattr(WorkspaceApplications, "_workflow", workflow)
    return current


def data(response):
    assert response.status_code == 200, response.text
    return response.json()["data"]


def save_application(rt, *, checked_at=NOW, mode=SourceMode.LIVE, closing="2026-11-20"):
    draft = preview_preparation(fixture_data("manchester"))
    source = draft.evidence[0].model_copy(
        update={
            "evidence_id": uuid4(),
            "excerpt": f"Application deadline: {closing}.",
        }
    )
    draft.evidence.insert(0, source)
    source.checked_at = checked_at
    source.mode = mode
    return rt.applications.save(draft), source


def recheck_application_source(workspace, application_id, checked_at):
    with workspace.workflow() as workflow, workflow.records.transaction() as tx:
        app = tx.application(application_id)
        state = tx.preparation(application_id)
        source = next(e for e in app.draft.evidence if e.evidence_id == state.deadline_evidence_id)
        source.checked_at = checked_at
        tx.save_preparation(state, app.version, app.draft)


def freshen_catalogue(item, checked_at):
    item.catalogue.checked_at = checked_at
    for source in item.evidence:
        source.checked_at = checked_at


def confirm(workspace, application_id, source, deadline):
    with workspace.workflow() as workflow:
        with workflow.records.transaction() as tx:
            app = tx.application(application_id)
            state = tx.preparation(application_id)
            row = next(e for e in app.draft.evidence if e.evidence_id == source.evidence_id)
            row.excerpt = f"Application deadline: {str(deadline)[:10]}."
            tx.save_preparation(state, app.version, app.draft)
        workflow.confirm_application_deadline(
            application_id, deadline, source.evidence_id, applicant_confirmed=True
        )


def save_opportunity(api, opportunity_id):
    return data(
        api.put(
            f"/api/saved/{opportunity_id}",
            json={
                "action_id": str(uuid4()),
                "expected_revision": 0,
            },
        )
    )
