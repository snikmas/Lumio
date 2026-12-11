"""Typed serialized projections of durable preparation controls."""

from typing import Literal, NotRequired, TypedDict

from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_stages import StageName
from study_abroad.application.preparation_workflows import Phase
from study_abroad.domain.json_data import JsonObject

type ProgressViewExecution = Literal[
    "legacy", "queued", "running", "preserved", "failed", "interrupted", "stopped", "preview_ready"
]


class ProgressView(TypedDict):
    workflow_id: str
    generation: int
    research_job_id: str | None
    current_stage: StageName | None
    last_committed_stage: StageName | None
    execution_state: Literal[
        "legacy",
        "queued",
        "running",
        "preserved",
        "failed",
        "interrupted",
        "stopped",
        "preview_ready",
    ]
    artifact_refs: dict[StageName, str]
    error_code: str | None
    allowed_actions: list[str]
    source_pages: int
    checked_at: str | None
    stale: bool
    search_integration: str
    search_attempted: bool
    search_outcome: str
    search_candidates: int
    search_fetched_pages: int


class WorkflowSummary(TypedDict):
    workflow_id: str
    chat_id: str
    request: JsonObject
    source_mode: str
    workflow_revision: int
    request_revision: int
    phase: Phase
    retry_count: int
    expected_application_version: int | None
    artifact_ref: str | None
    result_application_id: str | None
    pending_clarification: JsonObject | None
    last_error_code: str | None
    attempt_scope: str | None
    last_failure: JsonObject | None
    attempt_started: bool | None
    active: bool
    saved: bool
    label: str
    retry_limit: int
    retries_remaining: int
    failure: JsonObject | None
    progress: NotRequired[ProgressView]
    artifact_is_historical: bool


class PreparationContextView(TypedDict):
    active_workflow_id: str | None
    workflow_binding_revision: int
    workflow_summary: WorkflowSummary | None


class PreparationData(TypedDict, total=False):
    workflow: WorkflowSummary
    workflow_binding_revision: int
    workflows: list[WorkflowSummary]
    limit: int
    has_more: bool
    status: JsonObject
    application: JsonObject
    application_id: str | None
    saved: bool
    unsaved_recheck: JsonObject
    historical_artifact_unavailable: bool
    historical_preview: JsonObject
    draft: JsonObject
    provenance: JsonObject
    context: JsonObject
    reason: str
    fields: list[str]
    question: str
    selected_application_id: str | None


type PreparationControlResult = OperationResult[PreparationData]
