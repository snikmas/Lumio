"""Durable preparation task contracts; activation is independent of progress."""

from __future__ import annotations

from typing import Annotated, Literal, Self, TypedDict, Unpack
from urllib.parse import urldefrag
from uuid import UUID

from pydantic import Field, StrictBool, StrictInt, model_validator

from study_abroad.application.preparation_contracts import (
    ContractModel,
    InspectProgrammeRequest,
    PreparationClarificationData,
    PreparationError,
    PreparationPreviewData,
    intake_identity,
)
from study_abroad.domain.models import ProgrammeTarget, SourceMode


class WorkflowChanges(TypedDict, total=False):
    request: InspectProgrammeRequest
    request_revision: int
    retry_count: int
    artifact_ref: UUID | None
    pending_clarification: PendingQuestion | None
    last_error_code: str | None
    last_failure: PreparationError | None
    attempt_scope: str | None
    attempt_started: bool | None
    result_application_id: UUID | None
    expected_application_version: int | None
    label: str | None


Revision = Annotated[StrictInt, Field(ge=1)]
Phase = Literal[
    "started",
    "awaiting_clarification",
    "researching",
    "preview_ready",
    "failed",
    "interrupted",
    "completed",
]
# Initial dispatch is free; at most two additional explicit research dispatches.
MAX_RESEARCH_RETRIES = 2


def research_scope(
    request: InspectProgrammeRequest, saved_target: ProgrammeTarget | None = None
) -> tuple[str | None, str | None]:
    """Only changes affecting B1 inspection establish a new research attempt scope."""
    url = request.source_url or (saved_target.candidate_url if saved_target else None)
    intake = request.intake or (saved_target.intake if saved_target else None)
    return (
        urldefrag(str(url))[0] if url else None,
        intake_identity(intake),
    )


class StartPreparationRequest(InspectProgrammeRequest):
    # A user-facing task name, never an established programme fact.
    label: Annotated[str, Field(min_length=1, max_length=200)] | None = None


class PreparationWorkflowError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class PendingQuestion(ContractModel):
    question_revision: Revision
    clarification: PreparationClarificationData


class PreparationWorkflow(ContractModel):
    workflow_id: UUID
    chat_id: UUID
    request: InspectProgrammeRequest
    label: Annotated[str, Field(min_length=1, max_length=200)] | None = None
    source_mode: SourceMode
    workflow_revision: Revision = 1
    request_revision: Revision = 1
    expected_application_version: Revision | None = None
    artifact_ref: UUID | None = None
    pending_clarification: PendingQuestion | None = None
    phase: Phase = "started"
    retry_count: Annotated[StrictInt, Field(ge=0, le=MAX_RESEARCH_RETRIES)] = 0
    last_error_code: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    result_application_id: UUID | None = None
    # Additive JSON fields; absent in B2/B3 records. No relational schema change.
    attempt_scope: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")] | None = None
    last_failure: PreparationError | None = None
    attempt_started: StrictBool | None = None

    @model_validator(mode="after")
    def consistent(self) -> Self:
        if (self.phase == "awaiting_clarification") != (self.pending_clarification is not None):
            raise ValueError("Clarification phase must identify its pending question.")
        if self.phase in {"preview_ready", "completed"} and self.artifact_ref is None:
            raise ValueError("A preview must have a committed artifact reference.")
        if (self.phase == "completed") != (self.result_application_id is not None):
            raise ValueError("Completion requires a confirmed saved application.")
        if (self.request.application_id is None) != (self.expected_application_version is None):
            raise ValueError("Existing application scope requires its original version.")
        if self.request.intake is not None and len(self.request.intake) > 2000:
            raise ValueError("Applicant intake must be bounded.")
        if self.label is not None and len(self.label.strip()) == 0:
            raise ValueError("Task label must contain text.")
        return self


class PreparationArtifact(ContractModel):
    artifact_id: UUID
    workflow_id: UUID
    chat_id: UUID
    request: InspectProgrammeRequest
    request_revision: Revision
    workflow_revision: Revision
    preview: PreparationPreviewData


TRANSITIONS = {
    "started": {"researching"},
    "researching": {"preview_ready", "awaiting_clarification", "failed", "interrupted"},
    "preview_ready": {"researching", "completed", "failed"},
    "awaiting_clarification": {"researching"},
    "failed": {"researching"},
    "interrupted": {"researching"},
    "completed": set(),
}


def transition(
    workflow: PreparationWorkflow, phase: Phase, **changes: Unpack[WorkflowChanges]
) -> PreparationWorkflow:
    if phase not in TRANSITIONS[workflow.phase]:
        raise PreparationWorkflowError(
            "invalid_transition", "This task cannot make that transition."
        )
    return PreparationWorkflow.model_validate(
        {
            **workflow.model_dump(),
            **changes,
            "phase": phase,
            "workflow_revision": workflow.workflow_revision + 1,
        }
    )


class PreparationControlRequest(ContractModel):
    action: Literal[
        "list", "show", "activate", "answer", "retry", "save", "revise", "continue", "refresh"
    ]
    selector: str | None = Field(
        default=None,
        min_length=1,
        max_length=2000,
        description="Required for activate; optional for show. Exact retained task ID or "
        "unambiguous label. Do not pass workflow_id/revisions for these actions.",
    )
    workflow_id: UUID | None = Field(
        default=None,
        description="Only answer/retry/save/revise/continue/refresh: exact active "
        "task ID. For activate, put the intended task ID in selector.",
    )
    workflow_revision: Revision | None = Field(
        default=None,
        description="Required with workflow_id for versioned task actions only. "
        "Never pass it for list, show or activate.",
    )
    question_revision: Revision | None = Field(
        default=None,
        description="Required only for answer: current pending question revision.",
    )
    answer: Annotated[str, Field(min_length=1, max_length=2000)] | None = None
    request: InspectProgrammeRequest | None = None

    @model_validator(mode="after")
    def action_fields(self) -> Self:
        allowed, required = {
            "list": (set(), set()),
            "show": ({"selector"}, set()),
            "activate": ({"selector"}, {"selector"}),
            "answer": (
                {"workflow_id", "workflow_revision", "question_revision", "answer"},
                {"workflow_id", "workflow_revision", "question_revision", "answer"},
            ),
            "retry": ({"workflow_id", "workflow_revision"}, {"workflow_id", "workflow_revision"}),
            "continue": (
                {"workflow_id", "workflow_revision"},
                {"workflow_id", "workflow_revision"},
            ),
            "refresh": ({"workflow_id", "workflow_revision"}, {"workflow_id", "workflow_revision"}),
            "save": ({"workflow_id", "workflow_revision"}, {"workflow_id", "workflow_revision"}),
            "revise": (
                {"workflow_id", "workflow_revision", "request"},
                {"workflow_id", "workflow_revision", "request"},
            ),
        }[self.action]
        present = {
            key for key, value in self.model_dump().items() if key != "action" and value is not None
        }
        if not required <= present or not present <= allowed:
            raise ValueError("Supply exactly the fields required for this control.")
        return self


def control_arguments_error() -> PreparationError:
    return PreparationError(
        code="invalid_arguments",
        message="Preparation task control arguments do not match the selected action.",
        next_action=(
            'List tasks with {"action":"list"}. To select one use '
            '{"action":"activate","selector":"EXACT_TASK_ID_OR_UNAMBIGUOUS_LABEL"}; '
            "do not pass workflow_id or revisions for list/show/activate. "
            "Answer/retry/revise/continue/refresh require the active workflow_id and "
            "workflow_revision; answer also requires question_revision and answer, "
            "and only revise accepts request. Refresh accepts no request and cannot "
            "change a completed task. For an unsaved fresh recheck of a saved application, "
            "use inspect_programme with its explicit application_id and refresh=true; "
            "Use the direct Save control to apply a reviewed preview to that record. "
            "List/show/activate never research or save."
        ),
    )
