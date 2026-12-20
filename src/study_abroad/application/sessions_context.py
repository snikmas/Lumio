"""Context operations behind the ChatSessions interface."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Callable, Iterator, Sequence
from functools import partial
from typing import TYPE_CHECKING

from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    HumanMessage,
    ToolMessage,
    messages_to_dict,
)
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.serde.jsonplus import JsonPlusSerializer
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Checkpointer, StateSnapshot
from langsmith import tracing_context
from pydantic import TypeAdapter

from study_abroad.agent.chat import ChatContext, ChatError, ChatState, build_chat_graph
from study_abroad.application.fixture_questions import application_reply
from study_abroad.application.preparation_views import PreparationContextView
from study_abroad.application.session_views import (
    ChatView,
    SerializedMessage,
    TurnProgress,
    retained_state,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.sessions import SessionInfo, session_id
from study_abroad.infrastructure.private_files import private_file, private_sidecars
from study_abroad.infrastructure.providers.execution import provider_execution

type ChatGraph = CompiledStateGraph[ChatState, None, ChatState, ChatState]


if TYPE_CHECKING:
    from study_abroad.application import sessions as _module


def preparation_context(view: PreparationContextView) -> ChatContext:
    return {
        "active_workflow_id": view["active_workflow_id"],
        "workflow_binding_revision": view["workflow_binding_revision"],
        "workflow_summary": view["workflow_summary"],
    }


def _session(self: _module.ChatSessions, identifier: str) -> SessionInfo:
    info = self.store.get(identifier)
    if info["route"] != self.route or info["policy"] != self.policy:
        raise ChatError(
            "session_mode_mismatch",
            "Resume this chat with its original model and source configuration.",
        )
    return info


def _stop_requested(
    self: _module.ChatSessions,
    identifier: str,
    expected_consent_revision: int | None = None,
    *,
    foreground: bool = False,
) -> bool:
    info = self._session(identifier)
    if info["stop_requested"] or (foreground and info["turn_stop_requested"]):
        return True
    if self.route != "fixture" and not info["cloud_consent"]:
        raise ChatError(
            "cloud_consent_required", "Cloud context consent is not active for this chat."
        )
    if expected_consent_revision is not None and (
        info["consent_revision"] != expected_consent_revision
    ):
        raise ChatError("consent_conflict", "Chat permission changed during this turn.")
    return False


def compile_graph(
    self: _module.ChatSessions,
    *,
    checkpointer: Checkpointer = None,
    stop_requested: Callable[[], bool] = lambda: False,
    on_model_start: Callable[[list[AnyMessage]], None] | None = None,
) -> ChatGraph:
    tasks = self.preparation_tasks

    def select_application(
        identifier: str, application_id: str, *, expected_binding_revision: int | None
    ) -> dict[str, bool]:
        assert tasks is not None
        return tasks.select_application(
            identifier, application_id, expected_binding_revision=expected_binding_revision
        )

    return build_chat_graph(
        model=self.model,
        preference_context=self.preference_context,
        tools=self.tools,
        checkpointer=checkpointer,
        stop_requested=stop_requested,
        on_model_start=on_model_start,
        fixture_commands=self.route == "fixture",
        fixture_reply=partial(application_reply, self.applications)
        if self.route == "fixture"
        else None,
        interrupt_after=self.interrupt_after,
        select_application=(select_application if tasks else None),
        workflow_context=(
            (lambda chat_id: tasks.context(chat_id, recovery_allowed=True)) if tasks else None
        ),
    )


def _graph(
    self: _module.ChatSessions,
    identifier: str,
    *,
    expected_configuration: tuple[str, JsonObject] | None = None,
    consent_revision: int | None = None,
    on_model_start: Callable[[list[AnyMessage]], None] | None = None,
    foreground: bool = False,
) -> Iterator[tuple[ChatGraph, RunnableConfig]]:
    identifier = session_id(identifier)
    if expected_configuration is None:
        self._session(identifier)
    else:
        info = self.store.get(identifier)
        if (info["route"], info["policy"]) != expected_configuration:
            raise ChatError("context_conflict", "Chat configuration changed; reload it.")
    with self._checkpointer() as saver:

        def stop_requested() -> bool:
            return self._stop_requested(identifier, consent_revision, foreground=foreground)

        def permission() -> None:
            if stop_requested():
                raise ChatError("session_stopped", "Work stopped before publishing.")

        graph = self.compile_graph(
            checkpointer=saver,
            stop_requested=stop_requested,
            on_model_start=on_model_start,
        )
        # Only our explicit, redacted recorder may export chat content.
        from study_abroad.application.preparation_graph import preparation_execution

        with (
            tracing_context(enabled=False),
            preparation_execution(saver, stop_requested),
            provider_execution(permission),
        ):
            yield (
                graph,
                {
                    "configurable": {
                        "thread_id": identifier,
                        "saved_preparation_permission_check": permission,
                    },
                    "recursion_limit": 24,
                },
            )


def _checkpointer(self: _module.ChatSessions) -> Iterator[SqliteSaver]:
    path = self.store.checkpoints
    try:
        private_file(path)
        private_sidecars(path)
        connection = sqlite3.connect(path, check_same_thread=False, timeout=5)
        try:
            serde = JsonPlusSerializer(pickle_fallback=False, allowed_msgpack_modules=None)
            saver = SqliteSaver(connection, serde=serde)
            saver.setup()
            private_sidecars(path)

            yield saver
        finally:
            connection.close()
            private_sidecars(path)
    except (OSError, sqlite3.Error, ValueError):
        raise ChatError(
            "session_storage_error", "Chat checkpoints could not be accessed."
        ) from None


def context_revision(
    snapshot: StateSnapshot, context: ChatContext, consent_revision: int | None
) -> str:
    messages = retained_state(snapshot).get("messages", [])
    summary = context.get("workflow_summary")
    value = [
        retained_state(snapshot).get("selected_application_id"),
        retained_state(snapshot).get("workflow_selection_required", False),
        context.get("active_workflow_id"),
        context.get("workflow_binding_revision", 0),
        summary["workflow_revision"] if summary else None,
        messages[-1].id if messages else None,
        consent_revision,
    ]
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def _check_context(
    self: _module.ChatSessions,
    identifier: str,
    snapshot: StateSnapshot,
    expected: str | None,
    *,
    consent_revision: int | None = None,
) -> ChatContext:
    context: ChatContext = (
        preparation_context(self.preparation_tasks.context(identifier))
        if self.preparation_tasks
        else {}
    )
    if expected is not None:
        if consent_revision is None:
            consent_revision = self._session(identifier)["consent_revision"]
        if expected != self.context_revision(snapshot, context, consent_revision):
            raise ChatError("context_conflict", "Chat context changed; reload before acting.")
    return context


def _accept_reservation(
    self: _module.ChatSessions,
    identifier: str,
    messages: Sequence[AnyMessage],
    work_title: str | None = None,
) -> bool:
    for message in messages:
        if isinstance(message, HumanMessage) and isinstance(message.content, str):
            label = message.content
            if message.additional_kwargs.get("file_review"):
                label = (
                    "File review"
                    if message.additional_kwargs.get("reply_language") == "en"
                    else "文件审阅"
                )
            self.store.accept_reservation(identifier, label)
            return True
    if work_title is not None:
        self.store.accept_reservation(identifier, work_title)
        return True
    return False


def _workflow_title(context: ChatContext) -> str | None:
    if context.get("active_workflow_id") is None:
        return None
    summary = context.get("workflow_summary")
    return (summary["label"] if summary else None) or "申请准备"


def _turn_progress(self: _module.ChatSessions, snapshot: StateSnapshot) -> TurnProgress | None:
    """Project retained current-turn facts, not dispatch or business-effect guarantees."""
    messages = retained_state(snapshot).get("messages", [])
    start = next(
        (
            index
            for index in range(len(messages) - 1, -1, -1)
            if isinstance(messages[index], HumanMessage)
        ),
        None,
    )
    if start is None:
        return None
    pending = tuple(snapshot.next)
    stage = {(): "none", ("model",): "model", ("tools",): "tool"}.get(pending, "unknown")
    progress: TurnProgress = {
        "current_human_message_id": messages[start].id,
        "pending_stage": stage,
        "successful_tool_results": 0,
        "failed_tool_results": 0,
        "unknown_tool_results": 0,
        "last_tool": None,
        "final_answer_retained": False,
    }
    allowed_names = {tool.name for tool in self.tools}
    for index in range(start + 1, len(messages)):
        message = messages[index]
        if isinstance(message, ToolMessage):
            try:
                result = json.loads(message.content if isinstance(message.content, str) else "null")
            except (TypeError, ValueError):
                result = None
            ok = result.get("ok") if isinstance(result, dict) else None
            outcome = "unknown"
            if ok is True:
                progress["successful_tool_results"] += 1
                outcome = "success"
            elif ok is False:
                progress["failed_tool_results"] += 1
                error = result.get("error")
                outcome = (
                    "cancelled"
                    if isinstance(error, dict) and error.get("code") == "cancelled"
                    else "failed"
                )
            else:
                progress["unknown_tool_results"] += 1
            progress["last_tool"] = {
                "name": message.name if message.name in allowed_names else None,
                "outcome": outcome,
            }
        elif isinstance(message, AIMessage) and not message.tool_calls and message.content:
            progress["final_answer_retained"] = True
    return progress


def view(self: _module.ChatSessions, identifier: str) -> ChatView:
    identifier = session_id(identifier)
    info = self._session(identifier)
    with self._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
    messages = retained_state(snapshot).get("messages", [])
    context: ChatContext = {}
    if self.preparation_tasks:
        try:
            with self.store.observe(identifier):
                context = preparation_context(
                    self.preparation_tasks.context(identifier, recovery_allowed=True)
                )
        except ChatError as error:
            if error.code != "session_busy":
                raise
            context = preparation_context(self.preparation_tasks.context(identifier))
    selected = retained_state(snapshot).get("selected_application_id")
    if info["reservation"] and self._accept_reservation(
        identifier,
        messages,
        self._workflow_title(context) or ("申请准备" if selected else None),
    ):
        info = self._session(identifier)
    status = info["status"]
    if status == "running":
        # No replay merely to inspect an interrupted chat.
        status = "pending" if snapshot.next else "idle"
    result: ChatView = {
        "context_revision": self.context_revision(snapshot, context, info["consent_revision"]),
        "cloud_consent": bool(info["cloud_consent"]),
        "consent_revision": info["consent_revision"],
        "reservation": bool(info["reservation"]),
        "session_id": identifier,
        "title": info["title"],
        "route": info["route"],
        "status": status,
        "error_code": info["error_code"],
        "pending": list(snapshot.next),
        "selected_application_id": selected,
        "workflow_selection_required": retained_state(snapshot).get(
            "workflow_selection_required", False
        ),
        "messages": TypeAdapter(list[SerializedMessage]).validate_python(
            messages_to_dict(messages)
        ),
    }
    if not snapshot.next and (pending := retained_state(snapshot).get("local_change")):
        result["local_change"] = pending
    if "active_workflow_id" in context:
        result["active_workflow_id"] = context["active_workflow_id"]
    if "workflow_binding_revision" in context:
        result["workflow_binding_revision"] = context["workflow_binding_revision"]
    if "workflow_summary" in context:
        result["workflow_summary"] = context["workflow_summary"]
    if progress := self._turn_progress(snapshot):
        result["turn_progress"] = progress
    return result
