"""Synthetic provider-window projection, durable history and explicit recovery."""

import json

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field
from test_chat_sessions import FIXTURES, runtime

from study_abroad.agent.chat import ChatError
from study_abroad.agent.chat_context import (
    MAX_BYTES,
    MAX_MESSAGES,
    ContextOverflow,
    project_context,
)
from study_abroad.agent.models import FixtureChatModel
from study_abroad.domain.models import ApplicationDraft


class Capture(FixtureChatModel):
    seen: list = Field(default_factory=list)

    def _generate(self, messages, **kwargs):
        self.seen.append(messages)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content="Safe reply."))])


def test_projection_keeps_complete_turns_and_does_not_mutate_history():
    messages = []
    for index in range(70):
        messages.extend(
            [
                HumanMessage(content=f"question {index}"),
                AIMessage(content="", tool_calls=[{"name": "read", "args": {}, "id": str(index)}]),
                ToolMessage(content="result", tool_call_id=str(index)),
                AIMessage(content=f"answer {index}"),
            ]
        )
    messages.append(HumanMessage(content="current question"))
    before = [message.model_dump() for message in messages]
    projected = project_context(messages)
    assert len(projected.messages) <= MAX_MESSAGES
    assert isinstance(projected.messages[0], HumanMessage)
    assert projected.messages[-1] is messages[-1]
    assert projected.omitted_messages > 0
    calls = [
        m.tool_calls[0]["id"]
        for m in projected.messages
        if isinstance(m, AIMessage) and m.tool_calls
    ]
    results = [m.tool_call_id for m in projected.messages if isinstance(m, ToolMessage)]
    assert calls == results
    assert [message.model_dump() for message in messages] == before
    assert "approvals" in projected.notice and "authoritative" in projected.notice


def test_oversized_historical_turn_is_omitted_and_active_question_is_preserved():
    active = HumanMessage(content="What remains?")
    projected = project_context(
        [HumanMessage(content="x" * 400_001), AIMessage(content="old"), active]
    )
    assert projected.messages == [active]
    assert projected.omitted_messages == 2


def test_active_human_and_call_arguments_are_never_silently_truncated():
    for message in (
        HumanMessage(content="界" * MAX_BYTES),
        AIMessage(
            content="", tool_calls=[{"name": "read", "args": {"q": "x" * MAX_BYTES}, "id": "x"}]
        ),
    ):
        with pytest.raises(ContextOverflow):
            project_context([HumanMessage(content="current"), message], recover_tool_results=True)


def test_explicit_tool_recovery_retains_identity_and_no_artifact_or_private_metadata():
    original = ToolMessage(
        content="x" * 400_001, tool_call_id="one", name="read", artifact={"private": "bytes"}
    )
    messages = [
        HumanMessage(content="current"),
        AIMessage(content="", tool_calls=[{"name": "read", "args": {}, "id": "one"}]),
        original,
    ]
    with pytest.raises(ContextOverflow):
        project_context(messages)
    projected = project_context(messages, recover_tool_results=True)
    result = projected.messages[-1]
    assert result.tool_call_id == "one" and result.name == "read"
    assert json.loads(result.content)["error"]["code"] == "context_result_omitted"
    assert result.artifact is None
    assert original.content == "x" * 400_001 and original.artifact == {"private": "bytes"}


def test_long_saved_history_runs_without_erasing_history_or_selection(tmp_path):
    service = runtime(tmp_path)
    model = Capture()
    service.model = model
    identifier = service.create()["session_id"]
    selected = service.applications.save(
        ApplicationDraft.model_validate_json((FIXTURES / "manchester.json").read_text())
    )
    service.select(identifier, str(selected))
    messages = [
        item
        for index in range(105)
        for item in (HumanMessage(content=f"old {index}"), AIMessage(content="old answer"))
    ]
    with service._graph(identifier) as (graph, config):
        graph.update_state(config, {"messages": messages}, as_node="model")
    before = service.view(identifier)["messages"]
    result = service.send(identifier, "new question")
    assert result["messages"][: len(before)] == before
    assert len(result["messages"]) == 212
    assert result["selected_application_id"] == str(selected)
    assert model.seen[-1][0].additional_kwargs["selected_application_id"] == str(selected)
    assert len(model.seen[-1]) <= 200
    assert "older messages" in model.seen[-1][0].content
    assert model.seen[-1][-1].content == "new question"


def test_context_error_explicit_continue_omits_output_without_replaying_tool(tmp_path):
    service = runtime(tmp_path)
    model = Capture()
    service.model = model
    identifier = service.create()["session_id"]
    original = ToolMessage(
        content=json.dumps(
            {
                "ok": True,
                "kind": "applications",
                "data": {
                    "items": "x" * 400_001,
                    "record": json.loads((FIXTURES / "manchester.json").read_text()),
                },
            }
        ),
        tool_call_id="one",
        name="list_applications",
    )
    with service._graph(identifier) as (graph, config):
        graph.update_state(
            config,
            {
                "messages": [
                    HumanMessage(content="list"),
                    AIMessage(
                        content="",
                        tool_calls=[{"name": "list_applications", "args": {}, "id": "one"}],
                    ),
                    original,
                ]
            },
            as_node="tools",
        )
    with pytest.raises(ChatError) as error:
        service.continue_pending(identifier)
    assert error.value.code == "context_limit"
    assert not model.seen
    result = service.continue_pending(identifier)
    assert result["pending"] == []
    assert len(model.seen) == 1
    assert result["messages"][-1]["data"]["additional_kwargs"]["citations"] == []
    assert result["messages"][-2]["data"]["content"] == original.content
    assert json.loads(model.seen[-1][-1].content)["error"]["code"] == "context_result_omitted"


def test_projection_boundary_includes_exact_message_and_byte_limits(monkeypatch):
    from study_abroad.agent import chat_context

    active = [HumanMessage(content="question"), AIMessage(content="answer")]
    exact_size = sum(len(message.model_dump_json().encode()) for message in active)
    monkeypatch.setattr(chat_context, "MAX_MESSAGES", 2)
    monkeypatch.setattr(chat_context, "MAX_BYTES", exact_size)
    assert project_context(active).messages == active
    monkeypatch.setattr(chat_context, "MAX_BYTES", exact_size - 1)
    with pytest.raises(ContextOverflow):
        project_context(active)
    monkeypatch.setattr(chat_context, "MAX_BYTES", exact_size)
    monkeypatch.setattr(chat_context, "MAX_MESSAGES", 1)
    with pytest.raises(ContextOverflow):
        project_context(active)


def test_historical_forgotten_preferences_are_not_reexported_with_compaction(tmp_path):
    service = runtime(tmp_path)
    model = Capture()
    service.model = model
    identifier = service.create()["session_id"]
    historical = [
        HumanMessage(content="old question"),
        AIMessage(content="", tool_calls=[{"name": "get_preferences", "args": {}, "id": "one"}]),
        ToolMessage(
            content=json.dumps({"ok": True, "data": {"preferences": "forgotten-private-canary"}}),
            name="get_preferences",
            tool_call_id="one",
        ),
        AIMessage(content="Preference lookup complete."),
    ]
    oversized_old = [HumanMessage(content="old"), AIMessage(content="x" * 400_001)]
    with service._graph(identifier) as (graph, config):
        graph.update_state(config, {"messages": oversized_old + historical}, as_node="model")
    result = service.send(identifier, "What should I do next?")
    wire = "".join(message.model_dump_json() for message in model.seen[-1])
    assert "forgotten-private-canary" not in wire
    assert "historical_read" in wire
    assert "forgotten-private-canary" in json.dumps(result["messages"])
