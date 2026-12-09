"""Durable recovery and form availability for manual source reviews."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from uuid import UUID, uuid4

import pytest
from test_manual_source_review import request, save_input, seed

from study_abroad.application.browser import BrowserWorkspace
from study_abroad.application.manual_source_review import KIND, ManualSourceReviews
from study_abroad.application.preparation_workflows import (
    PreparationArtifact,
    PreparationWorkflowError,
)
from study_abroad.application.saved_preparation import SavedPreparationAction
from study_abroad.domain.workflow import Submission
from study_abroad.infrastructure.persistence.models import WorkflowRecordRow


def test_concurrent_distinct_replay_actions_are_reserved_after_restart(tmp_path):
    runtime, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    preview = service.preview(chat, job_id, body)
    saves = [save_input(body, preview), save_input(body, preview)]

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(lambda save: service.save(chat, job_id, save), saves)
    assert first == second
    assert "replayed_action_ids" not in first
    assert len(runtime.applications.list()) == 1
    app_id = UUID(first["application_id"])

    restarted = ManualSourceReviews(tmp_path)
    changed = request(app_id=app_id).model_copy(update={"unknowns": ["A new finding gap."]})
    changed_preview = restarted.preview(chat, job_id, changed)
    for save in saves:
        assert restarted.save(chat, job_id, save) == first
        with pytest.raises(PreparationWorkflowError) as raised:
            restarted.save(chat, job_id, save_input(changed, changed_preview, save.action_id))
        assert raised.value.code == "action_conflict"
    assert runtime.applications.get(app_id).version == 1
    assert restarted.context(chat, job_id)["manual_reviews"] == [first]


def test_a_receipt_written_without_aliases_can_bind_a_new_replay_action(tmp_path):
    _, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    preview = service.preview(chat, job_id, body)
    first_save = save_input(body, preview)
    receipt = service.save(chat, job_id, first_save)
    with service.jobs.repository.transaction() as tx:
        row = tx.session.get(WorkflowRecordRow, (KIND, UUID(receipt["review_id"])))
        row.payload = {
            key: value for key, value in row.payload.items() if key != "replayed_action_ids"
        }

    replay = save_input(body, preview)
    assert service.save(chat, job_id, first_save) == receipt
    assert service.save(chat, job_id, replay) == receipt
    with service.jobs.repository.transaction(write=False) as tx:
        row = tx.session.get(WorkflowRecordRow, (KIND, UUID(receipt["review_id"])))
        assert row.payload["replayed_action_ids"] == [str(replay.action_id)]


@pytest.mark.parametrize(
    "block",
    [
        "paused",
        "archived",
        "pending_refresh",
        "dispatching",
        "outcome_unknown",
        "simulated_success",
    ],
)
def test_locked_bound_application_hides_review_but_keeps_saved_receipt(tmp_path, block):
    runtime, chat, job_id, app_id = seed(tmp_path, saved=True, provisional=True)
    service = ManualSourceReviews(tmp_path)
    with service.jobs.repository.transaction() as tx:
        job = service.jobs._load(tx, job_id)
        tx.put_artifact(
            PreparationArtifact(
                artifact_id=job.result_ref,
                workflow_id=job.workflow_id,
                chat_id=job.chat_id,
                request=job.request,
                request_revision=job.request_revision,
                workflow_revision=job.workflow_revision,
                preview={
                    "draft": tx.application(app_id).draft,
                    "provenance": {"mode": "live"},
                    "context": {"source_url": job.request.source_url, "provisional": True},
                },
            )
        )
    body = request(app_id=app_id, provisional=True)
    saved = save_input(body, service.preview(chat, job_id, body))
    receipt = service.save(chat, job_id, saved)
    edit = body.model_copy(update={"expected_application_version": 2, "unknowns": ["New gap."]})
    pending = save_input(edit, service.preview(chat, job_id, edit))
    assert service.jobs.perform("show", chat_id=chat, job_id=job_id)["data"][
        "manual_review_available"
    ]

    with service.jobs.repository.transaction() as tx:
        if block in {"paused", "archived"}:
            state = tx.preparation(app_id)
            setattr(state, block, True)
            tx.put("preparation", app_id, state, app_id)
        elif block == "pending_refresh":
            action = SavedPreparationAction(
                action_key="pending-test-refresh",
                fingerprint="test",
                application_id=app_id,
                operation="refresh_saved_requirements",
            )
            tx.put_saved_action(action.action_key, action)
        else:
            submission = Submission(
                application_id=app_id,
                package_id=uuid4(),
                application_version=2,
                approval_id=uuid4(),
                created_at=datetime.now(UTC),
                state=block,
                detail="Synthetic locked submission.",
            )
            tx.put("submission", submission.submission_id, submission, app_id)

    assert not service.jobs.perform("show", chat_id=chat, job_id=job_id)["data"][
        "manual_review_available"
    ]
    with pytest.raises(PreparationWorkflowError) as denied_preview:
        service.preview(chat, job_id, edit)
    assert denied_preview.value.code == "application_conflict"
    with pytest.raises(PreparationWorkflowError) as denied_save:
        service.save(chat, job_id, pending)
    assert denied_save.value.code == "application_conflict"
    assert service.save(chat, job_id, saved) == receipt
    assert BrowserWorkspace(runtime).application_detail(str(app_id))["manual_reviews"] == [receipt]


def test_failed_job_uses_receipt_binding_to_project_editability(tmp_path):
    runtime, chat, job_id, _ = seed(tmp_path)
    service = ManualSourceReviews(tmp_path)
    body = request()
    receipt = service.save(chat, job_id, save_input(body, service.preview(chat, job_id, body)))
    app_id = UUID(receipt["application_id"])
    with service.jobs.repository.transaction() as tx:
        state = tx.preparation(app_id)
        state.paused = True
        tx.put("preparation", app_id, state, app_id)

    result = service.jobs.perform("show", chat_id=chat, job_id=job_id)
    assert result["ok"] and not result["data"]["manual_review_available"]
    assert BrowserWorkspace(runtime).application_detail(str(app_id))["manual_reviews"] == [receipt]
