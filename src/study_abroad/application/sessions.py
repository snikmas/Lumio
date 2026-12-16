"""Resumable chats with explicit continuation and separate application storage."""

from __future__ import annotations

import builtins
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import (
    AnyMessage,
)
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import BaseTool
from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Checkpointer, StateSnapshot

from study_abroad.agent.chat import ChatContext, ChatState
from study_abroad.application import sessions_consent as _consent
from study_abroad.application import sessions_context as _context
from study_abroad.application import sessions_controls as _controls
from study_abroad.application import sessions_turns as _turns
from study_abroad.application.chat_reference import CatalogueReferenceView
from study_abroad.application.file_review import FileReview
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_views import PreparationControlResult
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.application.session_views import (
    BrowserSessionSummary,
    ChatView,
    RuntimeConfiguration,
    StopView,
    TurnProgress,
)
from study_abroad.application.tool_runtime import WorkspaceApplications
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.sessions import (
    SessionInfo,
    SessionStore,
    SessionSummary,
)
from study_abroad.infrastructure.tracing import LangSmithTracing, Step

if TYPE_CHECKING:
    from study_abroad.application.preparation_tasks import PreparationTasks

type ChatGraph = CompiledStateGraph[ChatState, None, ChatState, ChatState]


class ChatSessions:
    def __init__(
        self,
        *,
        directory: Path,
        model: BaseChatModel,
        tools: builtins.list[BaseTool],
        applications: WorkspaceApplications,
        route: str,
        policy: JsonObject,
        interrupt_after: builtins.list[str] | None = None,
        tracing: LangSmithTracing | None = None,
        preparation_tasks: PreparationTasks | None = None,
        preference_context: Callable[[], JsonObject] | None = None,
        catalogue_reference_resolver: Callable[[object], CatalogueReferenceView] | None = None,
    ) -> None:
        self.runtime_configuration: RuntimeConfiguration | None = None
        self.store = SessionStore(directory)
        self.model = model
        self.tools = tools
        self.applications = applications
        self.route = route
        self.policy = policy
        self.interrupt_after = interrupt_after
        self.tracing = tracing
        self.preparation_tasks = preparation_tasks
        self.preference_context = preference_context
        self.catalogue_reference_resolver = catalogue_reference_resolver

    def create(
        self,
        title: str = "New chat",
        *,
        cloud_consent: bool = False,
        reservation_id: str | None = None,
    ) -> SessionInfo:
        return self.store.create(
            title=title,
            route=self.route,
            policy=self.policy,
            cloud_consent=cloud_consent,
            reservation_id=reservation_id,
        )

    def list(self) -> builtins.list[SessionSummary]:
        return self.store.list()

    def browser_summaries(
        self, *, application_id: str | None = None
    ) -> builtins.list[BrowserSessionSummary]:
        """Read the persisted selection without opening each chat on its model route."""
        rows: builtins.list[BrowserSessionSummary] = [
            {**row, "selected_application_id": None}
            for row in self.store.list(limit=None if application_id is not None else 50)
        ]
        if not rows:
            return []
        with self._checkpointer() as saver:
            for row in rows:
                checkpoint = saver.get_tuple({"configurable": {"thread_id": row["session_id"]}})
                row["selected_application_id"] = (
                    checkpoint.checkpoint["channel_values"].get("selected_application_id")
                    if checkpoint
                    else None
                )
        if application_id is not None:
            return [row for row in rows if row["selected_application_id"] == application_id]
        return rows

    def _session(self, identifier: str) -> SessionInfo:
        return _context._session(self, identifier)

    def _stop_requested(
        self,
        identifier: str,
        expected_consent_revision: int | None = None,
        *,
        foreground: bool = False,
    ) -> bool:
        return _context._stop_requested(
            self, identifier, expected_consent_revision, foreground=foreground
        )

    def compile_graph(
        self,
        *,
        checkpointer: Checkpointer = None,
        stop_requested: Callable[[], bool] = lambda: False,
        on_model_start: Callable[[builtins.list[AnyMessage]], None] | None = None,
    ) -> ChatGraph:
        return _context.compile_graph(
            self,
            checkpointer=checkpointer,
            stop_requested=stop_requested,
            on_model_start=on_model_start,
        )

    @contextmanager
    def _graph(
        self,
        identifier: str,
        *,
        expected_configuration: tuple[str, JsonObject] | None = None,
        consent_revision: int | None = None,
        on_model_start: Callable[[builtins.list[AnyMessage]], None] | None = None,
        foreground: bool = False,
    ) -> Iterator[tuple[ChatGraph, RunnableConfig]]:
        yield from _context._graph(
            self,
            identifier,
            expected_configuration=expected_configuration,
            consent_revision=consent_revision,
            on_model_start=on_model_start,
            foreground=foreground,
        )

    @contextmanager
    def _checkpointer(self) -> Iterator[SqliteSaver]:
        yield from _context._checkpointer(self)

    @staticmethod
    def context_revision(
        snapshot: StateSnapshot, context: ChatContext, consent_revision: int | None
    ) -> str:
        return _context.context_revision(snapshot, context, consent_revision)

    def _check_context(
        self,
        identifier: str,
        snapshot: StateSnapshot,
        expected: str | None,
        *,
        consent_revision: int | None = None,
    ) -> ChatContext:
        return _context._check_context(
            self, identifier, snapshot, expected, consent_revision=consent_revision
        )

    def _accept_reservation(
        self, identifier: str, messages: Sequence[AnyMessage], work_title: str | None = None
    ) -> bool:
        return _context._accept_reservation(self, identifier, messages, work_title)

    @staticmethod
    def _workflow_title(context: ChatContext) -> str | None:
        return _context._workflow_title(context)

    def _turn_progress(self, snapshot: StateSnapshot) -> TurnProgress | None:
        return _context._turn_progress(self, snapshot)

    def view(self, identifier: str) -> ChatView:
        return _context.view(self, identifier)

    def consent(self, identifier: str, *, granted: bool) -> None:
        return _consent.consent(self, identifier, granted=granted)

    def grant_consent(
        self,
        identifier: str,
        *,
        expected_route: str,
        expected_revision: int,
        expected_context: str | None,
    ) -> JsonObject:
        return _consent.grant_consent(
            self,
            identifier,
            expected_route=expected_route,
            expected_revision=expected_revision,
            expected_context=expected_context,
        )

    def transition_route(
        self, identifier: str, *, expected_route: str, cloud_consent: bool = False
    ) -> ChatView:
        return _consent.transition_route(
            self, identifier, expected_route=expected_route, cloud_consent=cloud_consent
        )

    def _cancel_research_jobs(self, identifier: str, *, code: str = "stopped") -> None:
        return _consent._cancel_research_jobs(self, identifier, code=code)

    def send(
        self,
        identifier: str,
        message: str,
        *,
        expected_context: str | None = None,
        catalogue_reference: object = None,
        reply_language: str | None = None,
        message_id: str | None = None,
        file_review: FileReview | JsonObject | None = None,
    ) -> ChatView:
        return _turns.send(
            self,
            identifier,
            message,
            expected_context=expected_context,
            catalogue_reference=catalogue_reference,
            reply_language=reply_language,
            message_id=message_id,
            file_review=file_review,
        )

    def continue_pending(self, identifier: str, *, expected_context: str | None = None) -> ChatView:
        return _turns.continue_pending(self, identifier, expected_context=expected_context)

    @staticmethod
    def _trace_reply(trace: Step | None, view: ChatView) -> None:
        return _turns._trace_reply(trace, view)

    def _run(
        self,
        identifier: str,
        *,
        message: str | None,
        expected_context: str | None = None,
        catalogue_reference: object = None,
        reply_language: str | None = None,
        message_id: str | None = None,
    ) -> ChatView:
        return _turns._run(
            self,
            identifier,
            message=message,
            expected_context=expected_context,
            catalogue_reference=catalogue_reference,
            reply_language=reply_language,
            message_id=message_id,
        )

    def preparation_control(
        self,
        identifier: str,
        operation: str,
        arguments: JsonObject | None = None,
        *,
        action_id: str | None = None,
        expected_context: str | None = None,
    ) -> PreparationControlResult:
        return _controls.preparation_control(
            self,
            identifier,
            operation,
            arguments,
            action_id=action_id,
            expected_context=expected_context,
        )

    def review_preference(
        self,
        identifier: str,
        *,
        token: str,
        proposal_message_id: str,
        confirmed: bool,
        expected_context: str | None,
        action_id: str | None,
    ) -> JsonObject:
        return _controls.review_preference(
            self,
            identifier,
            token=token,
            proposal_message_id=proposal_message_id,
            confirmed=confirmed,
            expected_context=expected_context,
            action_id=action_id,
        )

    def research_job_control(
        self,
        identifier: str,
        arguments: JsonObject,
        *,
        action_id: str | None = None,
        expected_context: str | None = None,
    ) -> OperationResult[ResearchJobData]:
        return _controls.research_job_control(
            self, identifier, arguments, action_id=action_id, expected_context=expected_context
        )

    def saved_preparation_control(
        self,
        identifier: str,
        operation: str,
        arguments: JsonObject,
        *,
        action_id: str | None = None,
        expected_context: str | None = None,
    ) -> JsonObject:
        return _controls.saved_preparation_control(
            self,
            identifier,
            operation,
            arguments,
            action_id=action_id,
            expected_context=expected_context,
        )

    def select(
        self, identifier: str, application_id: str, *, expected_context: str | None = None
    ) -> ChatView:
        return _controls.select(self, identifier, application_id, expected_context=expected_context)

    def stop(self, identifier: str) -> StopView:
        return _controls.stop(self, identifier)

    def stop_turn(self, identifier: str) -> StopView:
        return _controls.stop_turn(self, identifier)

    @staticmethod
    def _settle_stopped(
        graph: ChatGraph,
        config: RunnableConfig,
        *,
        foreground: bool = True,
        reservation: bool = True,
    ) -> None:
        return _controls._settle_stopped(
            graph, config, foreground=foreground, reservation=reservation
        )

    def _stop(self, identifier: str, *, foreground: bool) -> StopView:
        return _controls._stop(self, identifier, foreground=foreground)
