"""Cycle-two regressions grounded in the actual synthetic browser-user tool calls."""

import json
from uuid import UUID, uuid4

import pytest
from test_persona_repairs import ScriptedClient, retained, tool_call, two_tasks
from test_preparation_tasks import FIXTURES, control, identity, outcome, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.agent.models import SubscriptionChatModel
from study_abroad.application.runtime import open_workflow
from study_abroad.infrastructure.providers.codex_subscription import SubscriptionError


def unavailable():
    return SubscriptionError("invalid_provider_output", "Synthetic invalid final JSON")


def register_document(path):
    (path / "inbox").mkdir(exist_ok=True)
    source = path / "inbox" / "synthetic-transcript.pdf"
    source.write_bytes(b"Synthetic document registration placeholder")
    with open_workflow(path, FIXTURES) as service:
        return service.register_document(source, kind="transcript")


def test_actual_wrong_activation_shape_is_rejected_with_selection_specific_help(tmp_path):
    rt, chat, app, first, second = two_tasks(tmp_path)
    before = retained(rt, chat)
    app_before = rt.applications.get(UUID(app))
    # This is the same argument shape the actual live user run produced. The
    # intended retained task ID is valid; the control requires selector instead.
    bad = {"action": "activate", **identity(first)}
    script = ScriptedClient([tool_call("preparation_workflow", **bad)])
    rt.model = SubscriptionChatModel(client=script)
    result = rt.send(chat, "Return to the saved Maths task without research")
    error = outcome(result)["error"]
    assert error["code"] == "invalid_arguments"
    assert '"action":"activate","selector"' in error["next_action"]
    assert "workflow_id or revisions" in error["next_action"]
    assert "programme URL" not in result["messages"][-1]["data"]["content"]
    assert "intake" not in result["messages"][-1]["data"]["content"]
    assert len(script.calls) == 1
    assert result["active_workflow_id"] == identity(second)["workflow_id"]
    assert retained(rt, chat) == before
    assert rt.applications.get(UUID(app)) == app_before
    direct = control(rt, chat, "activate", identity(first))
    assert direct["error"]["code"] == error["code"]
    assert direct["error"]["next_action"] == error["next_action"]
    # Correct the call explicitly; strict validation was not weakened to accept
    # the wrong fields as aliases, and the exact intended task becomes active.
    script = ScriptedClient(
        [
            tool_call(
                "preparation_workflow", action="activate", selector=identity(first)["workflow_id"]
            ),
            {
                "message": "The saved Maths task is active; no research or save was performed.",
                "tool_call": None,
            },
        ]
    )
    rt.model = SubscriptionChatModel(client=script)
    done = rt.send(chat, "Select the exact retained Maths task")
    assert outcome(done)["activated"]
    assert done["active_workflow_id"] == identity(first)["workflow_id"]
    assert retained(rt, chat) == before
    assert rt.applications.get(UUID(app)) == app_before


def test_control_schema_and_validation_reply_are_action_specific_and_private(tmp_path):
    rt = runtime(tmp_path)
    tool = next(t for t in rt.tools if t.name == "preparation_workflow")
    props = tool.args_schema.model_json_schema()["properties"]
    assert "selector" in props["action"]["description"]
    assert "activate" in props["selector"]["description"]
    assert "Never pass" in props["workflow_revision"]["description"]
    result = tool.invoke({"action": "activate", "workflow_id": "synthetic-private-input"})
    assert result["error"]["code"] == "invalid_arguments"
    assert "selector" in result["error"]["next_action"]
    assert "synthetic-private-input" not in json.dumps(result)


@pytest.mark.parametrize("status_first", [True, False])
def test_metadata_fallback_uses_consistent_status_in_either_read_order(tmp_path, status_first):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    before = rt.applications.get(UUID(app))
    tasks_before = retained(rt, chat)
    expected = rt.applications.status(UUID(app)).next_action.description
    reads = [
        tool_call("get_application_status", application_id=app),
        tool_call("list_application_documents", application_id=app),
    ]
    script = ScriptedClient([*(reads if status_first else reads[::-1]), unavailable()])
    rt.model = SubscriptionChatModel(client=script)
    done = rt.send(chat, "Check my documents, readiness and one next action")
    text = done["messages"][-1]["data"]["content"]
    assert f"Next: {expected}" in text
    assert "invalid_provider_output" in text
    assert "does not establish" in text
    assert not done["pending"]
    assert len(script.calls) == 3
    assert rt.applications.get(UUID(app)) == before
    assert retained(rt, chat) == tasks_before


@pytest.mark.parametrize("status_first", [True, False])
def test_metadata_fallback_does_not_reuse_status_from_another_version(tmp_path, status_first):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    document = register_document(tmp_path)
    expected = rt.applications.status(UUID(app)).next_action.description
    reads = [
        tool_call("get_application_status", application_id=app),
        tool_call("list_application_documents", application_id=app),
    ]

    class ConcurrentEdit(ScriptedClient):
        def complete(self, **kwargs):
            if len(self.calls) == 1:
                with open_workflow(tmp_path, FIXTURES) as service:
                    service.attach_document(UUID(app), document.document_id)
            return super().complete(**kwargs)

    script = ConcurrentEdit([*(reads if status_first else reads[::-1]), unavailable()])
    rt.model = SubscriptionChatModel(client=script)
    done = rt.send(chat, "Read the document list and saved status")
    text = done["messages"][-1]["data"]["content"]
    assert "Next: open the saved application status" in text
    assert f"Next: {expected}" not in text
    assert len(script.calls) == 3
    assert rt.applications.get(UUID(app)).version == 2


def test_metadata_fallback_does_not_borrow_another_applications_next_action(tmp_path):
    rt, chat, app, _, second = two_tasks(tmp_path)
    other = control(rt, chat, "save", identity(second))["data"]["application_id"]
    expected = rt.applications.status(UUID(other)).next_action.description
    script = ScriptedClient(
        [
            tool_call("get_application_status", application_id=other),
            tool_call("list_application_documents", application_id=app),
            unavailable(),
        ]
    )
    rt.model = SubscriptionChatModel(client=script)
    done = rt.send(chat, "Read the saved status and document list")
    text = done["messages"][-1]["data"]["content"]
    assert "Next: open the saved application status" in text
    assert f"Next: {expected}" not in text
    assert len(script.calls) == 3


@pytest.mark.parametrize("barrier", ["failure", "mutation", "new_user"])
def test_metadata_fallback_does_not_cross_a_barrier_to_earlier_status(tmp_path, barrier):
    rt, chat, app, first, _ = two_tasks(tmp_path)
    expected = rt.applications.status(UUID(app)).next_action.description
    status = tool_call("get_application_status", application_id=app)
    metadata = tool_call("list_application_documents", application_id=app)
    if barrier == "new_user":
        steps = [
            status,
            {"message": "Status read completed.", "tool_call": None},
            metadata,
            unavailable(),
        ]
    elif barrier == "mutation":
        steps = [
            status,
            tool_call(
                "preparation_workflow", action="activate", selector=identity(first)["workflow_id"]
            ),
            metadata,
            unavailable(),
        ]
    else:
        steps = [
            status,
            tool_call("get_application_status", application_id=str(uuid4())),
            metadata,
            unavailable(),
        ]
    script = ScriptedClient(steps)
    rt.model = SubscriptionChatModel(client=script)
    if barrier == "new_user":
        rt.send(chat, "Read status only")
    done = rt.send(chat, "Review the retained task and read document metadata")
    text = done["messages"][-1]["data"]["content"]
    assert "Next: open the saved application status" in text
    assert f"Next: {expected}" not in text
    assert len(script.calls) == 4
    if barrier == "mutation":
        assert done["active_workflow_id"] == identity(first)["workflow_id"]
        assert len(rt.applications.list()) == 1


def test_prior_turn_metadata_does_not_enable_status_only_failure_fallback(tmp_path):
    rt, chat, app, _, _ = two_tasks(tmp_path)
    script = ScriptedClient(
        [
            tool_call("list_application_documents", application_id=app),
            {"message": "Metadata read completed.", "tool_call": None},
            tool_call("get_application_status", application_id=app),
            unavailable(),
        ]
    )
    rt.model = SubscriptionChatModel(client=script)
    rt.send(chat, "Read metadata only")
    with pytest.raises(ChatError) as error:
        rt.send(chat, "Now read saved status only")
    assert error.value.code == "invalid_provider_output"
    assert rt.view(chat)["pending"] == ["model"]
    assert len(script.calls) == 4


def test_unresolved_task_selection_still_allows_explicit_saved_document_association(tmp_path):
    rt, _, app, _, _ = two_tasks(tmp_path)
    chat = rt.create()["session_id"]
    rt.select(chat, app)
    assert rt.view(chat)["workflow_selection_required"]
    document = register_document(tmp_path)
    associated = rt.saved_preparation_control(
        chat,
        "attach_application_document",
        {
            "application_id": app,
            "expected_application_version": 1,
            "document_id": str(document.document_id),
        },
    )
    assert associated["ok"] and associated["data"]["association_only"]
    done = rt.send(chat, "status")
    assert done["workflow_selection_required"]
    text = done["messages"][-1]["data"]["content"]
    assert "task selection is unresolved" not in text
    assert outcome(done)["data"]["application_id"] == app
    assert "viewing only" not in text
    assert rt.applications.get(UUID(app)).version == 2
    assert (
        rt.saved_preparation_control(
            chat,
            "list_application_documents",
            {
                "application_id": app,
            },
        )["data"]["total_count"]
        == 1
    )
