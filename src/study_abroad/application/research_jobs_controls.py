"""Controls operations behind the ResearchJobs interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import ValidationError
from sqlalchemy import select

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    WorkflowConflict,
)
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_tasks import PreparationTasks, failure
from study_abroad.application.preparation_views import PreparationData
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationWorkflow,
    PreparationWorkflowError,
)
from study_abroad.application.research_job_policy import (
    ACTIVE,
    ResearchJob,
    fingerprint,
)
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.infrastructure.persistence.models import ResearchJobRow
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application import research_jobs as _module


def answer(
    self: _module.ResearchJobs,
    chat_id: UUID,
    job_id: UUID | str,
    *,
    action_id: str | None,
    expected_attempt: int | None,
    workflow_revision: int | None,
    question_revision: int,
    answer: str,
    expected_binding_revision: int | None = None,
) -> OperationResult[ResearchJobData]:
    """Validate clarification and commit queued continuation; never dispatch here."""
    try:
        chat = UUID(str(chat_id))
        payload = [
            "answer",
            str(job_id),
            expected_attempt,
            workflow_revision,
            question_revision,
            answer,
        ]
        with self.repository.transaction() as tx:
            replay = self._action(tx, chat, action_id, payload)
            if replay:
                return self._status(tx, replay)
            job = self._load(tx, job_id, chat)
            self._check_attempt(job, expected_attempt)
            self._permission(job)
            workflow = tx.load(chat, job.workflow_id)
            active, binding = tx.binding(chat)
            if (
                active is None
                or active.workflow_id != job.workflow_id
                or (expected_binding_revision is not None and binding != expected_binding_revision)
            ):
                raise PreparationWorkflowError(
                    "active_workflow_conflict", "Select this exact task before answering."
                )
            if (
                job.state != "awaiting_clarification"
                or workflow.phase != "awaiting_clarification"
                or workflow.workflow_revision != workflow_revision
                or workflow.workflow_revision != job.workflow_revision
                or workflow.request_revision != job.request_revision
                or tx.active_job(job.workflow_id)
            ):
                raise PreparationWorkflowError(
                    "question_conflict", "The retained question changed; reload it."
                )
            tasks = self._tasks_for(job)
            self._check_task_policy(tasks, job)
            request = tasks._answer(
                tx, workflow, {"question_revision": question_revision, "answer": answer}
            )
            prepared = tasks._prepare_control_dispatch(tx, workflow, request, "answer")
            tasks._check_dispatch_scope(tx, prepared)
            if prepared.request.application_id:
                tasks.saves._editable(
                    tx, prepared.request.application_id, prepared.expected_application_version
                )
            assert action_id is not None
            continuation = ResearchJob(
                job_id=self._new_id(),
                chat_id=chat,
                workflow_id=prepared.workflow_id,
                workflow_revision=prepared.workflow_revision,
                request_revision=prepared.request_revision,
                request=prepared.request,
                configuration=job.configuration,
                session_route=job.session_route,
                session_policy=job.session_policy,
                action_key=action_id,
                dispatch_prepared=True,
                opportunity_id=job.opportunity_id,
            )
            self._permission(continuation)
            self._put(tx, continuation)
            self._action(tx, chat, action_id, payload, continuation)
            return self._status(tx, continuation)
    except PreparationWorkflowError as error:
        return failure(error.code, str(error))
    except ApplicationNotFound:
        return failure("application_not_found", "The saved application was not found.")
    except WorkflowConflict:
        return failure("application_conflict", "The saved application changed or is locked.")
    except (ValidationError, ValueError, TypeError, KeyError):
        return failure("invalid_arguments", "Clarification arguments failed validation.")
    except (ApplicationStorageError, OSError):
        return failure("job_storage_error", "Job storage could not be accessed.")


def _retry_context(
    self: _module.ResearchJobs, tx: PreparationTransaction, job: ResearchJob
) -> tuple[PreparationTasks, PreparationWorkflow]:
    if tx.active_job(job.workflow_id):
        raise PreparationWorkflowError("research_job_busy", "Another job owns this workflow.")
    if job.state not in {"failed", "interrupted", "cancelled"}:
        raise PreparationWorkflowError(
            "retry_not_allowed", "Only failed, interrupted or cancelled jobs can retry."
        )
    if job.attempts > MAX_RESEARCH_RETRIES:
        raise PreparationWorkflowError(
            "retry_limit", "Two additional research attempts have been used."
        )
    tasks = self._tasks_for(job)
    workflow = self._validate(tx, job, tasks)
    if workflow.phase != "started":
        progress = tasks.progress(tx, workflow, recovery_allowed=True)
        if progress["stale"] or progress["error_code"] == "refresh_required":
            raise PreparationWorkflowError(
                "refresh_required", "Start an explicit fresh task; preserved sources are stale."
            )
        if (
            "retry" not in progress["allowed_actions"]
            and "continue" not in progress["allowed_actions"]
        ):
            raise PreparationWorkflowError(
                "retry_not_allowed", "Correct the task's reported blocker before retrying."
            )
    return tasks, workflow


def _retry(self: _module.ResearchJobs, tx: PreparationTransaction, job: ResearchJob) -> None:
    _, workflow = self._retry_context(tx, job)
    for stage in tx.stages(workflow).values():
        if stage.status in {"running", "failed"}:
            stage.status, stage.error_code = "stopped", None
            tx.put_stage(stage)
    job.attempts += 1
    job.dispatch_prepared = False
    job.state, job.error_code, job.finished_at, job.owner_token = "queued", None, None, None
    self._put(tx, job)


def _validate(
    self: _module.ResearchJobs,
    tx: PreparationTransaction,
    job: ResearchJob,
    tasks: PreparationTasks,
) -> PreparationWorkflow:
    self._permission(job)
    self._check_task_policy(tasks, job)
    workflow = tx.load(job.chat_id, job.workflow_id)
    if (
        workflow.workflow_revision != job.workflow_revision
        or workflow.request_revision != job.request_revision
        or workflow.source_mode != tasks.source_mode
        or workflow.request != job.request
    ):
        raise PreparationWorkflowError(
            "workflow_conflict", "Captured workflow changed; no dispatch occurred."
        )
    if workflow.request.application_id:
        from study_abroad.application.errors import WorkflowConflict

        try:
            application, _ = tasks.saves._editable(
                tx, workflow.request.application_id, workflow.expected_application_version
            )
        except WorkflowConflict:
            raise PreparationWorkflowError(
                "application_conflict", "Saved application is changed, paused or locked."
            ) from None
        if application.version != workflow.expected_application_version:
            raise PreparationWorkflowError(
                "application_conflict", "Saved application changed; start a new recheck."
            )
    return workflow


def cancel_origin(self: _module.ResearchJobs, chat_id: UUID, *, code: str = "stopped") -> None:
    """Persist revocation/stop independently of transient chat stop flags."""
    if not self.repository.exists:
        return
    with self.repository.transaction() as tx:
        rows = tx.session.scalars(
            select(ResearchJobRow).where(
                ResearchJobRow.chat_id == UUID(str(chat_id)), ResearchJobRow.state.in_(ACTIVE)
            )
        ).all()
        for row in rows:
            self._interrupt(tx, self._load(tx, row.job_id), "cancelled", code)


def save_preview(
    self: _module.ResearchJobs,
    job_id: UUID | str,
    *,
    action_id: str | None,
    chat_id: UUID | str | None = None,
    expected_attempt: int | None = None,
    workflow_revision: int | None = None,
    result_ref: UUID | str | None = None,
    require_session: bool = False,
) -> OperationResult[PreparationData]:
    """Explicit save delegates to existing preparation controls and version policy."""
    try:
        with self.repository.transaction(write=False) as tx:
            job = self._load(tx, job_id, UUID(str(chat_id)) if chat_id is not None else None)
            self._check_attempt(job, expected_attempt)
            if require_session:
                self._permission(job)
            if workflow_revision is not None and job.workflow_revision != workflow_revision:
                raise PreparationWorkflowError("workflow_conflict", "Preview generation changed.")
            if result_ref is not None and str(job.result_ref) != str(result_ref):
                raise PreparationWorkflowError("artifact_unavailable", "Preview identity changed.")
            if job.state != "completed":
                raise PreparationWorkflowError(
                    "preview_required", "Only a completed preview can be saved."
                )
            workflow = tx.load(job.chat_id, job.workflow_id)
            if workflow.artifact_ref != job.result_ref:
                raise PreparationWorkflowError(
                    "workflow_conflict", "Task now refers to a different preview."
                )
            if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
                raise PreparationWorkflowError("invalid_action", "Supply a stable save action ID.")
            revision = job.workflow_revision
            already_saved = workflow.phase == "completed"
            if not already_saved and not self._can_save(tx, job, workflow):
                raise PreparationWorkflowError(
                    "save_not_allowed", "Inspect the current task blocker before saving."
                )
        tasks = self._tasks_for(job)
        if require_session:
            tasks.save_permission_check = lambda: self._permission(job)
        if already_saved:
            return tasks.perform(job.chat_id, "show", {"selector": str(job.workflow_id)})
        activated = tasks.perform(
            job.chat_id,
            "activate",
            {"selector": str(job.workflow_id)},
            action_id="job-activate:" + fingerprint([str(job.job_id), action_id]),
        )
        if not activated["ok"]:
            return activated
        return tasks.perform(
            job.chat_id,
            "save",
            {"workflow_id": str(job.workflow_id), "workflow_revision": revision},
            action_id="job-save:" + fingerprint([str(job.job_id), action_id]),
            job_save=True,
        )
    except PreparationWorkflowError as error:
        return failure(error.code, str(error))
    except (ValidationError, ValueError, TypeError):
        return failure("invalid_arguments", "Job save arguments failed validation.")
    except (ApplicationStorageError, OSError):
        return failure("job_storage_error", "Job storage could not be accessed.")
