"""Serialized chat views and explicit runtime configuration."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Literal, NotRequired, TypedDict

from langchain_core.messages import AnyMessage
from langgraph.types import StateSnapshot
from pydantic import TypeAdapter

from study_abroad.application.preparation_views import WorkflowSummary
from study_abroad.domain.chat_records import SessionSummary
from study_abroad.domain.json_data import JsonObject

if TYPE_CHECKING:
    from study_abroad.infrastructure.tracing import LangSmithTracing


class RuntimeConfiguration(TypedDict):
    workspace: Path
    provider: str
    fixtures: Path | None
    source_hosts: list[str] | None
    budget_ledger: Path | None
    search_provider: str
    tracing: LangSmithTracing | None


class SerializedMessage(TypedDict):
    type: str
    data: JsonObject


class LastTool(TypedDict):
    name: str | None
    outcome: str


class TurnProgress(TypedDict):
    current_human_message_id: str | None
    pending_stage: str
    successful_tool_results: int
    failed_tool_results: int
    unknown_tool_results: int
    last_tool: LastTool | None
    final_answer_retained: bool


class ChatView(TypedDict):
    local_change: NotRequired[JsonObject]
    context_revision: str
    cloud_consent: bool
    consent_revision: int
    reservation: bool
    session_id: str
    title: str
    route: str
    status: str
    error_code: str | None
    pending: list[str]
    selected_application_id: str | None
    workflow_selection_required: bool
    messages: list[SerializedMessage]
    active_workflow_id: NotRequired[str | None]
    workflow_binding_revision: NotRequired[int]
    workflow_summary: NotRequired[WorkflowSummary | None]
    turn_progress: NotRequired[TurnProgress]


class StoppingView(TypedDict):
    session_id: str
    status: Literal["stopping"]
    pending: Literal[True]


type StopView = ChatView | StoppingView


class BrowserSessionSummary(SessionSummary):
    selected_application_id: str | None


class StateProjection(TypedDict, total=False):
    local_change: JsonObject | None
    messages: list[AnyMessage]
    selected_application_id: str | None
    model_steps: int
    active_workflow_id: str | None
    workflow_binding_revision: int
    workflow_summary: WorkflowSummary | None
    workflow_selection_required: bool


_STATE = TypeAdapter(StateProjection)


def retained_state(snapshot: StateSnapshot) -> StateProjection:
    return _STATE.validate_python(snapshot.values)
