"""Controls operations behind the ChatSessions interface."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.graph.state import CompiledStateGraph

from study_abroad.agent.chat import ChatContext, ChatError, ChatState
from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_views import PreparationControlResult
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.application.session_views import (
    ChatView,
    StopView,
    retained_state,
)
from study_abroad.application.sessions_context import preparation_context
from study_abroad.domain.json_data import JsonObject, json_object
from study_abroad.infrastructure.persistence.sessions import session_id

type ChatGraph = CompiledStateGraph[ChatState, None, ChatState, ChatState]


if TYPE_CHECKING:
    from study_abroad.application import sessions as _module


def preparation_control(
    self: _module.ChatSessions,
    identifier: str,
    operation: str,
    arguments: JsonObject | None = None,
    *,
    action_id: str | None = None,
    expected_context: str | None = None,
) -> PreparationControlResult:
    """Explicit local controls use the same lock and operations as chat tools."""
    if self.preparation_tasks is None:
        raise ChatError("workflow_unavailable", "This runtime has no preparation task controls.")
    identifier = session_id(identifier)
    initial = self._session(identifier)
    with self.store.claim(identifier), self._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
        self._check_context(identifier, snapshot, expected_context)
        if snapshot.next and operation not in {"list", "show"}:
            raise ChatError(
                "pending_turn", "Continue or stop the pending turn before changing tasks."
            )
        if operation in {"start", "answer", "retry", "revise", "continue", "refresh"}:
            if self._stop_requested(identifier):
                # A later explicit action can clear an existing stop, but a
                # stop arriving while this action waits must cancel it.
                if not initial["stop_requested"] or not self.store.clear_stop(
                    identifier, expected_updated_at=initial["updated_at"]
                ):
                    raise ChatError("session_stopped", "Preparation stopped before dispatch.")
        self.preparation_tasks.recover_interrupted(
            identifier,
            recover_running=operation not in {"list", "show", "continue", "retry", "refresh"},
        )
        context = preparation_context(self.preparation_tasks.context(identifier))
        result = self.preparation_tasks.perform(
            identifier,
            operation,
            arguments,
            action_id=action_id,
            expected_binding_revision=context["workflow_binding_revision"],
            selected_application_id=retained_state(snapshot).get("selected_application_id"),
            workflow_selection_required=retained_state(snapshot).get(
                "workflow_selection_required", False
            ),
        )
        if operation not in {"list", "show"}:
            assert self.preparation_tasks is not None
            update: ChatContext = preparation_context(self.preparation_tasks.context(identifier))
            if result.get("activated"):
                update["workflow_selection_required"] = False
            if operation == "save" and result.get("ok"):
                update["selected_application_id"] = result["data"]["application_id"]
            graph.update_state(config, update, as_node="model")
            if initial["reservation"] and (title := self._workflow_title(update)):
                self.store.accept_reservation(identifier, title)
        return result


def review_preference(
    self: _module.ChatSessions,
    identifier: str,
    *,
    token: str,
    proposal_message_id: str,
    confirmed: bool,
    expected_context: str | None,
    action_id: str | None,
) -> JsonObject:
    """Resolve and consume the retained proposal using local profile operations only."""
    from study_abroad.agent.preference_tools import active_preference_proposal
    from study_abroad.application.browser import BrowserWorkspace

    identifier = session_id(identifier)
    with self.store.claim(identifier), self._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
        self._check_context(identifier, snapshot, expected_context)
        if snapshot.next:
            raise ChatError("pending_turn", "Resolve the pending chat turn before reviewing.")
        message_id, proposal = active_preference_proposal(
            identifier, retained_state(snapshot).get("messages", [])
        )
        if not proposal or message_id != proposal_message_id or proposal["token"] != token:
            raise ChatError(
                "preference_confirmation_expired",
                "This preference proposal is no longer active. Review a new proposal.",
            )
        committed = (
            BrowserWorkspace(self).profile.patch_preferences(
                proposal["patch"], proposal["expected_version"]
            )
            if confirmed
            else {}
        )
        status = "confirmed" if confirmed else "dismissed"
        receipt = {
            **committed,
            "receipt_id": action_id,
            "proposal_message_id": message_id,
            "operation": proposal["operation"],
            "status": status,
            "saved": confirmed,
        }
        text = "偏好已更新。" if confirmed else "未保存这项偏好变更。"
        graph.update_state(
            config,
            {
                "messages": [
                    AIMessage(
                        content=text,
                        additional_kwargs={
                            "created_at": datetime.now(UTC).isoformat(),
                            "preference_review": {
                                "proposal_message_id": message_id,
                                "status": status,
                            },
                        },
                    )
                ]
            },
            as_node="model",
        )
        return receipt


def research_job_control(
    self: _module.ChatSessions,
    identifier: str,
    arguments: JsonObject,
    *,
    action_id: str | None = None,
    expected_context: str | None = None,
) -> OperationResult[ResearchJobData]:
    """Short queue controls; worker owns execution, cancellation never waits for chat."""
    from study_abroad.application.browser_research_jobs import BrowserResearchJobs
    from study_abroad.application.research_job_contracts import ResearchJobControl

    identifier = session_id(identifier)
    control = ResearchJobControl.model_validate(arguments)
    initial = self._session(identifier)
    service = BrowserResearchJobs(self)
    if control.action in {"list", "show", "cancel"}:
        return service.perform(
            identifier, control.model_dump(exclude_none=True), action_id=action_id
        )
    committed_save = None
    try:
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            snapshot = graph.get_state(config)
            context = self._check_context(identifier, snapshot, expected_context)
            if snapshot.next:
                raise ChatError(
                    "pending_turn",
                    "Resolve the pending chat turn before starting this control.",
                )
            if control.action in {"enqueue", "answer", "retry"} and self._stop_requested(
                identifier
            ):
                if not initial["stop_requested"] or not self.store.clear_stop(
                    identifier, expected_updated_at=initial["updated_at"]
                ):
                    raise ChatError("session_stopped", "Research stopped before enqueueing.")
            result = service.perform(
                identifier,
                control.model_dump(exclude_none=True),
                action_id=action_id,
                binding_revision=context.get("workflow_binding_revision"),
            )
            if not result.get("ok"):
                return result
            data = result["data"]
            if control.action == "save" and data.get("application_id"):
                committed_save = data
            assert self.preparation_tasks is not None
            update: ChatContext = preparation_context(self.preparation_tasks.context(identifier))
            if (
                control.action == "enqueue"
                and update.get("active_workflow_id") == data["workflow_id"]
            ):
                update["workflow_selection_required"] = False
            if committed_save is not None:
                update.update(
                    {
                        "selected_application_id": committed_save["application_id"],
                        "workflow_selection_required": False,
                    }
                )
            graph.update_state(config, update, as_node="model")
            if initial["reservation"] and (title := self._workflow_title(update)):
                self.store.accept_reservation(identifier, title)
            return result
    except (ApplicationStorageError, ChatError) as error:
        if committed_save is None or (
            isinstance(error, ChatError) and error.code != "session_storage_error"
        ):
            raise
        # The application has committed. The chat projection can be read independently.
        return {
            "ok": True,
            "data": {
                "job_id": committed_save["job_id"],
                "application_id": committed_save["application_id"],
                "preparation": committed_save["preparation"],
                "job_details_refresh_required": True,
            },
        }


def saved_preparation_control(
    self: _module.ChatSessions,
    identifier: str,
    operation: str,
    arguments: JsonObject,
    *,
    action_id: str | None = None,
    expected_context: str | None = None,
) -> JsonObject:
    """Explicit controls authorize one exact validated request without a model decision."""
    from study_abroad.application.saved_preparation import MUTATIONS, REQUESTS

    if operation not in REQUESTS:
        raise ChatError("invalid_command", "Unknown saved preparation operation.")
    identifier = session_id(identifier)
    with self.store.claim(identifier), self._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
        self._check_context(identifier, snapshot, expected_context)
        if snapshot.next and operation in MUTATIONS:
            raise ChatError("pending_turn", "Resolve pending work before editing preparation.")
        tool = next(t for t in self.tools if t.name == operation)
        context: ChatContext = (
            preparation_context(self.preparation_tasks.context(identifier))
            if self.preparation_tasks
            else {}
        )
        return json_object(
            tool.invoke(
                arguments,
                config={
                    "configurable": {
                        **config["configurable"],
                        **context,
                        "selected_application_id": retained_state(snapshot).get(
                            "selected_application_id"
                        ),
                        "preparation_action_id": action_id or str(uuid4()),
                        "direct_saved_preparation_control": True,
                    }
                },
            )
        )


def select(
    self: _module.ChatSessions,
    identifier: str,
    application_id: str,
    *,
    expected_context: str | None = None,
) -> ChatView:
    identifier = session_id(identifier)
    with self.store.claim(identifier), self._graph(identifier) as (graph, config):
        snapshot = graph.get_state(config)
        context = self._check_context(identifier, snapshot, expected_context)
        if snapshot.next:
            raise ChatError("pending_turn", "Resolve pending work before changing selection.")
        try:
            application = self.applications.get(UUID(application_id))
        except (ValueError, ApplicationNotFound, ApplicationStorageError):
            raise ChatError(
                "application_unavailable", "The selected saved application could not be loaded."
            ) from None
        update: ChatContext = {
            "selected_application_id": str(application.application_id),
            "local_change": None,
        }
        if self.preparation_tasks:
            selection = self.preparation_tasks.select_application(
                identifier,
                application.application_id,
                expected_binding_revision=context["workflow_binding_revision"],
            )
            update["workflow_selection_required"] = selection["workflow_selection_required"]
            update.update(preparation_context(self.preparation_tasks.context(identifier)))
        graph.update_state(config, update, as_node="model")
        if self._session(identifier)["reservation"]:
            target = application.draft.target
            self.store.accept_reservation(
                identifier, target.programme or target.institution or "申请准备"
            )
    return self.view(identifier)


def stop(self: _module.ChatSessions, identifier: str) -> StopView:
    """Terminal/session-wide cancellation and revocation."""
    return self._stop(identifier, foreground=False)


def stop_turn(self: _module.ChatSessions, identifier: str) -> StopView:
    """Cancel the foreground turn while leaving durable research and consent intact."""
    return self._stop(identifier, foreground=True)


def _settle_stopped(
    graph: ChatGraph, config: RunnableConfig, *, foreground: bool = True, reservation: bool = True
) -> None:
    snapshot = graph.get_state(config)
    messages = retained_state(snapshot).get("messages", [])
    completed = {m.tool_call_id for m in messages if isinstance(m, ToolMessage)}
    cancelled = [
        ToolMessage(
            content='{"ok":false,"error":{"code":"cancelled"}}',
            tool_call_id=call["id"],
            name=call["name"],
            status="error",
        )
        for message in messages
        if isinstance(message, AIMessage)
        for call in message.tool_calls
        if call["id"] not in completed
    ]
    if snapshot.next or (not foreground and (messages or not reservation)):
        graph.update_state(
            config,
            {
                "messages": [
                    *cancelled,
                    AIMessage(
                        content="Pending work stopped.",
                        additional_kwargs={"created_at": datetime.now(UTC).isoformat()},
                    ),
                ],
                "model_steps": 0,
                "local_change": None,
            },
            as_node="model",
        )


def _stop(self: _module.ChatSessions, identifier: str, *, foreground: bool) -> StopView:
    identifier = session_id(identifier)
    info = self._session(identifier)
    self.store.request_stop(identifier, route=self.route, policy=self.policy, foreground=foreground)
    if not foreground:
        self._cancel_research_jobs(identifier)
    try:
        with self.store.claim(identifier), self._graph(identifier) as (graph, config):
            self._settle_stopped(
                graph,
                config,
                foreground=foreground,
                reservation=bool(info["reservation"]),
            )
            self.store.finish_turn(identifier, pending=False)
    except ChatError as error:
        if error.code != "session_busy":
            raise
        # The active owner's provider poll or next graph boundary observes the flag.
        return {"session_id": identifier, "status": "stopping", "pending": True}
    return self.view(identifier)
