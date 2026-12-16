"""Worker operations behind the ResearchJobs interface."""

from __future__ import annotations

import fcntl
from collections.abc import Callable, Iterator
from typing import TYPE_CHECKING

from pydantic import ValidationError
from sqlalchemy import select

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageBusy,
    ApplicationStorageError,
)
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_recovery import safe_error
from study_abroad.application.preparation_tasks import failure
from study_abroad.application.preparation_workflows import PreparationWorkflowError
from study_abroad.application.research_job_policy import (
    ResearchJob,
    fingerprint,
    now,
)
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.application.research_ownership import background_owner
from study_abroad.infrastructure.persistence.models import ResearchJobRow
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.private_files import private_directory, private_file
from study_abroad.infrastructure.providers.execution import provider_execution

if TYPE_CHECKING:
    from study_abroad.application import research_jobs as _module


def worker_lock(self: _module.ResearchJobs) -> Iterator[None]:
    path = private_file(private_directory(self.workspace) / "research-worker.lock")
    with path.open("r+b") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise PreparationWorkflowError(
                "worker_busy", "Another local worker owns this workspace."
            ) from None
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _finish(self: _module.ResearchJobs, tx: PreparationTransaction, job: ResearchJob) -> None:
    workflow = tx.load(job.chat_id, job.workflow_id)
    if workflow.phase in {"preview_ready", "completed"}:
        artifact = tx.artifact(workflow)
        if (
            artifact.request_revision != job.request_revision
            or artifact.request != job.request
            or workflow.workflow_revision != job.workflow_revision + 1
            or artifact.workflow_revision != workflow.workflow_revision
        ):
            raise PreparationWorkflowError(
                "workflow_conflict", "Result belongs to another generation."
            )
        job.state, job.result_ref, job.error_code = "completed", artifact.artifact_id, None
    elif workflow.phase == "awaiting_clarification":
        job.state, job.error_code = "awaiting_clarification", "clarification_required"
        job.clarification = workflow.pending_clarification
    else:
        job.state, job.error_code = "failed", workflow.last_error_code or "inspection_failed"
    job.workflow_revision = workflow.workflow_revision
    job.owner_token, job.finished_at = None, now()
    self._put(tx, job)


def _quarantine(tx: PreparationTransaction, row: ResearchJobRow) -> None:
    # Preserve damaged content for local repair, but never repeatedly claim it.
    row.state = "failed"
    if isinstance(row.payload, dict):
        row.payload = {**row.payload, "state": "failed", "error_code": "job_corrupt"}
    tx.session.flush()


def _recover(self: _module.ResearchJobs) -> None:
    # Called ONLY under the process lock. Queued work is safe to claim;
    # running work belonged to a process that no longer owns this lock.
    with self.repository.transaction() as tx:
        rows = tx.session.scalars(
            select(ResearchJobRow).where(ResearchJobRow.state == "running")
        ).all()
        for row in rows:
            try:
                job = self._load(tx, row.job_id)
            except PreparationWorkflowError:
                self._quarantine(tx, row)
                continue
            try:
                workflow = tx.load(job.chat_id, job.workflow_id)
            except (PreparationWorkflowError, ValidationError):
                job.state, job.error_code = "failed", "workflow_corrupt"
                job.owner_token, job.finished_at = None, now()
                self._put(tx, job)
                continue
            if workflow.phase in {
                "preview_ready",
                "completed",
                "awaiting_clarification",
                "failed",
            }:
                try:
                    self._finish(tx, job)
                except PreparationWorkflowError as error:
                    job.state, job.error_code = "failed", safe_error(error.code).code
                    job.owner_token, job.finished_at = None, now()
                    self._put(tx, job)
            else:
                self._interrupt(tx, job, "interrupted", "interrupted")


def run_once(self: _module.ResearchJobs) -> OperationResult[ResearchJobData]:
    """Claim at most one job; unknown work is never automatically redispatched."""
    with self.worker_lock():
        return self._run_once_locked()


def _claim_next(
    self: _module.ResearchJobs,
) -> ResearchJob | OperationResult[ResearchJobData] | None:
    """Recover and claim before any provider work; failed transactions roll back."""
    self._recover()
    with self.repository.transaction() as tx:
        rows = tx.session.scalars(
            select(ResearchJobRow)
            .where(ResearchJobRow.state == "queued")
            .order_by(ResearchJobRow.payload["created_at"].as_string(), ResearchJobRow.job_id)
        ).all()
        for row in rows:
            try:
                job = self._load(tx, row.job_id)
            except PreparationWorkflowError:
                self._quarantine(tx, row)
                return failure(
                    "job_corrupt", "Invalid queued job was stopped; inspect its stored state."
                )
            try:
                self._effective_configuration(job)
            except PreparationWorkflowError as error:
                if error.code != "worker_mode_held":
                    raise
                if job.error_code != error.code:
                    job.error_code = error.code
                    self._put(tx, job)
                continue
            try:
                tx.load(job.chat_id, job.workflow_id)
            except (PreparationWorkflowError, ValidationError):
                job.state, job.error_code = "failed", "workflow_corrupt"
                job.owner_token, job.finished_at = None, now()
                self._put(tx, job)
                continue
            job.state, job.owner_token, job.started_at = "running", self._new_id(), now()
            job.error_code = None
            self._put(tx, job)
            return job
    return None


def _poll_storage_operation[T](
    self: _module.ResearchJobs,
    operation: Callable[[], T],
    *,
    poll_retry_wait: Callable[[float], None] | None = None,
    on_poll_retry: Callable[[int], None] | None = None,
) -> T | None:
    """Bound contention recovery to operations that precede provider dispatch."""
    for attempt in range(3):
        try:
            return operation()
        except ApplicationStorageBusy:
            if poll_retry_wait is None or attempt == 2:
                raise
            if on_poll_retry is not None:
                on_poll_retry(attempt + 1)
            poll_retry_wait(1 + attempt)
            if self.shutdown_requested:
                return None

    return None


def _run_once_locked(
    self: _module.ResearchJobs,
    *,
    on_running: Callable[[], None] | None = None,
    poll_retry_wait: Callable[[float], None] | None = None,
    on_poll_retry: Callable[[int], None] | None = None,
) -> OperationResult[ResearchJobData]:
    """Retry only pre-dispatch contention, never in-flight provider work."""
    job = self._poll_storage_operation(
        self._claim_next, poll_retry_wait=poll_retry_wait, on_poll_retry=on_poll_retry
    )
    if job is None:
        return {"ok": True, "data": {"idle": True}}
    if isinstance(job, dict):
        return job
    if on_running is not None:
        on_running()
    return self._execute(job)


def _execute(self: _module.ResearchJobs, job: ResearchJob) -> OperationResult[ResearchJobData]:
    token = job.owner_token
    try:
        tasks = self._tasks_for(job)
        with self.repository.transaction() as tx:
            current = self._load(tx, job.job_id)
            if current.state != "running" or current.owner_token != token:
                return self._status(tx, current)
            workflow = self._validate(tx, current, tasks)
            if not current.dispatch_prepared:
                workflow = tasks._update_for_dispatch(
                    tx,
                    workflow,
                    workflow.request,
                    workflow.expected_application_version,
                    retries=workflow.retry_count + int(workflow.phase != "started"),
                )
            elif workflow.phase != "researching":
                raise PreparationWorkflowError("workflow_conflict", "Prepared dispatch changed.")
            current.dispatch_prepared = False
            current.workflow_revision = workflow.workflow_revision
            job = current
            self._put(tx, job)
            action_id = f"job:{job.job_id}:{job.attempts}"
            digest = fingerprint([action_id])
            tx.put_action(job.chat_id, action_id, digest, job.workflow_id, status="running")
            _, binding_revision = tx.binding(job.chat_id)

        def check(tx: PreparationTransaction) -> None:
            if self.shutdown_requested:
                raise PreparationWorkflowError(
                    "stopped", "Worker shutdown requested before the next boundary."
                )
            current = self._load(tx, job.job_id)
            if current.state != "running" or current.owner_token != token:
                raise PreparationWorkflowError(
                    "job_cancelled", "Job no longer owns this execution."
                )
            self._validate(tx, current, tasks)

        def poll_permission() -> None:
            with self.repository.transaction(write=False) as tx:
                check(tx)

        with background_owner(job.workflow_id, check), provider_execution(poll_permission):
            if tasks.staged():
                from study_abroad.application.preparation_graph import PreparationGraph

                result = PreparationGraph(tasks, workflow, binding_revision, None).run()
            else:
                with self.repository.transaction(write=False) as tx:
                    check(tx)
                result = self._prepare_programme(workflow.request, tasks)
            tasks._publish_result(
                job.chat_id, workflow, result, binding_revision, action_id, digest
            )
        with self.repository.transaction() as tx:
            current = self._load(tx, job.job_id)
            if current.state == "running" and current.owner_token == token:
                self._finish(tx, current)
            return self._status(tx, current)
    except (
        PreparationWorkflowError,
        ApplicationNotFound,
        ApplicationStorageError,
        ValidationError,
        OSError,
        ValueError,
    ) as error:
        code = safe_error(
            error.code if isinstance(error, PreparationWorkflowError) else "inspection_failed"
        ).code
        # Never expose arbitrary exception/provider text in persisted job data.
        with self.repository.transaction() as tx:
            current = self._load(tx, job.job_id)
            if current.state == "running" and current.owner_token == token:
                self._interrupt(tx, current, "failed", code)
            return self._status(tx, current)
