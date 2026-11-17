"""Saved-record readback preserves an explicitly selected matching recheck task."""

from uuid import UUID

import pytest
from test_persona_cycle_two import register_document
from test_persona_repairs import ScriptedClient, retained, tool_call
from test_preparation_tasks import FIXTURES, B, control, forbid_source, identity, request, runtime

from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.runtime import open_workflow


def saved_rechecks(path):
    rt = runtime(path)
    chat = rt.create()["session_id"]
    first = control(rt, chat, "start", request())
    saved = control(rt, chat, "save", identity(first))
    app_id = saved["data"]["application_id"]
    document = register_document(path)
    with open_workflow(path, FIXTURES) as service:
        service.attach_document(UUID(app_id), document.document_id, expected_version=1)
    fresh = control(rt, chat, "start", {"application_id": app_id, "refresh": True})
    fresh = control(rt, chat, "save", identity(fresh))
    return rt, chat, app_id, first, fresh, document


@pytest.mark.parametrize("via", ["chat", "direct"])
@pytest.mark.parametrize("selected", ["original", "fresh"])
def test_same_saved_application_read_preserves_active_recheck_and_binding_after_reopen(
    tmp_path, via, selected
):
    rt, chat, app_id, original, fresh, document = saved_rechecks(tmp_path)
    chosen = original if selected == "original" else fresh
    if selected == "original":
        control(rt, chat, "activate", {"selector": identity(original)["workflow_id"]})
    before = rt.view(chat)
    tasks = retained(rt, chat)
    application = rt.applications.get(UUID(app_id))
    assert application.version == 3
    assert before["active_workflow_id"] == identity(chosen)["workflow_id"]
    assert not before["workflow_selection_required"]
    rt = runtime(tmp_path)
    forbid_source(rt)
    if via == "chat":
        rt.model = SubscriptionChatModel(
            client=ScriptedClient(
                [
                    tool_call("get_application", application_id=app_id),
                    tool_call("list_application_documents", application_id=app_id),
                    tool_call("preparation_workflow", action="list"),
                    tool_call("get_application_status", application_id=app_id),
                    {
                        "message": "Existing record and task statuses read; no research or save.",
                        "tool_call": None,
                    },
                ]
            )
        )
        result = rt.send(chat, "Read saved application, documents, tasks and status only.")
        assert "selection is unresolved" not in result["messages"][-1]["data"]["content"]
    else:
        result = rt.select(chat, app_id, expected_context=rt.view(chat)["context_revision"])
    assert not result["workflow_selection_required"]
    assert result["active_workflow_id"] == before["active_workflow_id"]
    assert result["workflow_binding_revision"] == before["workflow_binding_revision"]
    assert retained(rt, chat) == tasks
    assert rt.applications.get(UUID(app_id)) == application
    with rt.preparation_tasks.repository.transaction(write=False) as tx:
        assert tx.preparation(UUID(app_id)).document_ids == [document.document_id]
    reopened = runtime(tmp_path).view(chat)
    assert reopened["active_workflow_id"] == identity(chosen)["workflow_id"]
    assert reopened["workflow_binding_revision"] == before["workflow_binding_revision"]
    assert not reopened["workflow_selection_required"]


@pytest.mark.parametrize("snapshot", ["stale", "missing"])
def test_stale_binding_snapshot_cannot_clear_ambiguity_from_multiple_matching_tasks(
    tmp_path, snapshot
):
    rt, chat, app_id, original, fresh, _ = saved_rechecks(tmp_path)
    context = rt.preparation_tasks.context(chat)
    tasks = retained(rt, chat)
    result = rt.preparation_tasks.select_application(
        chat,
        app_id,
        expected_binding_revision=(
            context["workflow_binding_revision"] - 1 if snapshot == "stale" else None
        ),
    )
    assert result["workflow_selection_required"]
    assert rt.preparation_tasks.context(chat) == context
    assert retained(rt, chat) == tasks


def test_supported_read_clears_legacy_false_ambiguity_without_rebinding(tmp_path, monkeypatch):
    rt, chat, app_id, _, fresh, _ = saved_rechecks(tmp_path)
    tasks = retained(rt, chat)
    application = rt.applications.get(UUID(app_id))
    context = rt.preparation_tasks.context(chat)
    # Recreate only the old host's incorrect flag through its normal checkpoint
    # path, leaving the explicit durable task binding intact.
    with monkeypatch.context() as patch:
        patch.setattr(
            rt.preparation_tasks,
            "select_application",
            lambda *a, **kw: {"workflow_selection_required": True},
        )
        assert rt.select(chat, app_id)["workflow_selection_required"]
    rt = runtime(tmp_path)
    forbid_source(rt)
    recovered = rt.send(chat, f"get {app_id}")
    assert not recovered["workflow_selection_required"]
    assert recovered["active_workflow_id"] == identity(fresh)["workflow_id"]
    assert rt.preparation_tasks.context(chat) == context
    assert retained(rt, chat) == tasks
    assert rt.applications.get(UUID(app_id)) == application


@pytest.mark.parametrize("active", ["different_app", "no_binding"])
def test_multiple_saved_tasks_without_matching_active_still_require_exact_selection(
    tmp_path, active
):
    rt, chat, app_id, original, fresh, _ = saved_rechecks(tmp_path)
    if active == "different_app":
        other = control(rt, chat, "start", request(B))
    else:
        # Only a temporary synthetic fixture is changed: mimic an old chat with
        # retained tasks but no durable active binding. Do not choose a task by age.
        from study_abroad.infrastructure.persistence.models import PreparationBindingRow

        with rt.preparation_tasks.repository.transaction() as tx:
            tx.session.delete(tx.session.get(PreparationBindingRow, UUID(chat)))
    context = rt.preparation_tasks.context(chat)
    tasks = retained(rt, chat)
    result = rt.select(chat, app_id)
    assert result["workflow_selection_required"]
    assert result["active_workflow_id"] == context["active_workflow_id"]
    assert result["workflow_binding_revision"] == context["workflow_binding_revision"]
    assert retained(rt, chat) == tasks
    if active == "different_app":
        assert result["active_workflow_id"] == identity(other)["workflow_id"]
        assert not control(rt, chat, "save", identity(other))["ok"]
