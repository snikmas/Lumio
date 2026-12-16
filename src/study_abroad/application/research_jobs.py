"""Durable local research controls. Enqueue commits intent without dispatching work.

The workspace flock has no lease expiry: sleep never transfers ownership. Only
its exclusive holder reconciles abandoned running jobs. Unknown work requires a
bounded, explicit retry; committed stage and preview records remain authoritative.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal, TypeVar
from uuid import UUID, uuid4

from study_abroad.application import research_jobs_controls as _controls
from study_abroad.application import research_jobs_projection as _projection
from study_abroad.application import research_jobs_queue as _queue
from study_abroad.application import research_jobs_worker as _worker
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    PreparationResult,
)
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.preparation_tasks import PreparationTasks
from study_abroad.application.preparation_views import PreparationData
from study_abroad.application.preparation_workflows import (
    PreparationWorkflow,
)
from study_abroad.application.research_job_policy import (
    ACTIVE as ACTIVE,
)
from study_abroad.application.research_job_policy import (
    SHIPPED_FIXTURES as SHIPPED_FIXTURES,
)
from study_abroad.application.research_job_policy import (
    ResearchConfiguration as ResearchConfiguration,
)
from study_abroad.application.research_job_policy import (
    ResearchJob as ResearchJob,
)
from study_abroad.application.research_job_policy import (
    _fixture_policy as _fixture_policy,
)
from study_abroad.application.research_job_policy import (
    _legacy_codex_policy_matches as _legacy_codex_policy_matches,
)
from study_abroad.application.research_job_policy import (
    _live_policy_identity as _live_policy_identity,
)
from study_abroad.application.research_job_policy import (
    compose_tasks as compose_tasks,
)
from study_abroad.application.research_job_policy import (
    fingerprint as fingerprint,
)
from study_abroad.application.research_job_policy import (
    now as now,
)
from study_abroad.application.research_job_policy import (
    policy_identity as policy_identity,
)
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.application.tool_runtime import WorkspaceApplications
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.models import (
    ResearchJobRow,
)
from study_abroad.infrastructure.persistence.preparation_workflows import (
    PreparationTransaction,
    WorkspacePreparationRepository,
)
from study_abroad.infrastructure.persistence.sessions import SessionInfo

T = TypeVar("T")


class ResearchJobs:
    def __init__(
        self,
        workspace: Path,
        configuration: ResearchConfiguration | None = None,
        *,
        fixtures_dir: Path | str | None = None,
        tasks_factory: Callable[[Path, ResearchConfiguration], PreparationTasks] = compose_tasks,
        worker_configuration: ResearchConfiguration | None = None,
    ) -> None:
        self.workspace = Path(workspace).resolve()
        self.configuration = configuration
        self.worker_configuration = worker_configuration
        self.fixtures_dir = Path(fixtures_dir).resolve() if fixtures_dir else None
        self.tasks_factory = tasks_factory
        self.shutdown_requested = False
        self.applications = WorkspaceApplications(self.workspace / "applications.sqlite3")
        self.repository = WorkspacePreparationRepository(self.applications)

    @staticmethod
    def _new_id() -> UUID:
        return uuid4()

    def _prepare_programme(
        self, request: InspectProgrammeRequest, tasks: PreparationTasks
    ) -> PreparationResult:
        return prepare_programme(
            request,
            repository=self.applications,
            source_adapter=tasks.source_adapter,
            inspection_service=tasks.inspection_service,
        )

    def _effective_configuration(self, job: ResearchJob) -> ResearchConfiguration:
        return _projection._effective_configuration(self, job)

    def _check_task_policy(self, tasks: PreparationTasks, job: ResearchJob) -> None:
        return _projection._check_task_policy(self, tasks, job)

    def _tasks_for(self, job: ResearchJob) -> PreparationTasks:
        return _projection._tasks_for(self, job)

    def _load(
        self, tx: PreparationTransaction, job_id: UUID | str, chat_id: UUID | None = None
    ) -> ResearchJob:
        return _projection._load(self, tx, job_id, chat_id)

    @staticmethod
    def _put(tx: PreparationTransaction, job: ResearchJob) -> None:
        return _projection._put(tx, job)

    def _action(
        self,
        tx: PreparationTransaction,
        chat_id: UUID,
        action_id: str | None,
        payload: object,
        job: ResearchJob | None = None,
    ) -> ResearchJob | None:
        return _projection._action(self, tx, chat_id, action_id, payload, job)

    def _session(self, chat_id: UUID) -> SessionInfo | None:
        return _projection._session(self, chat_id)

    def _permission(self, job: ResearchJob) -> None:
        return _projection._permission(self, job)

    def _status(
        self, tx: PreparationTransaction, job: ResearchJob
    ) -> OperationResult[ResearchJobData]:
        return _projection._status(self, tx, job)

    def _can_retry(self, tx: PreparationTransaction, job: ResearchJob) -> bool:
        # A previously rejected intake may now pass local validation. The
        # exact workflow, source stages and current policy must still match.
        return _projection._can_retry(self, tx, job)

    def _can_save(
        self, tx: PreparationTransaction, job: ResearchJob, workflow: PreparationWorkflow
    ) -> bool:
        return _projection._can_save(self, tx, job, workflow)

    def perform(
        self,
        operation: str,
        *,
        chat_id: UUID | str | None = None,
        job_id: UUID | str | None = None,
        action_id: str | None = None,
        request: InspectProgrammeRequest | JsonObject | None = None,
        workflow_id: UUID | str | None = None,
        workflow_revision: int | None = None,
        expected_attempt: int | None = None,
        expected_binding_revision: int | None = None,
        expected_application_version: int | None = None,
        opportunity_id: UUID | str | None = None,
    ) -> OperationResult[ResearchJobData]:
        return _queue.perform(
            self,
            operation,
            chat_id=chat_id,
            job_id=job_id,
            action_id=action_id,
            request=request,
            workflow_id=workflow_id,
            workflow_revision=workflow_revision,
            expected_attempt=expected_attempt,
            expected_binding_revision=expected_binding_revision,
            expected_application_version=expected_application_version,
            opportunity_id=opportunity_id,
        )

    def _enqueue(
        self,
        tx: PreparationTransaction,
        chat: UUID,
        action_id: str | None,
        request: InspectProgrammeRequest | JsonObject | None,
        workflow_id: UUID | str | None,
        workflow_revision: int | None,
        *,
        expected_binding_revision: int | None = None,
        expected_application_version: int | None = None,
        opportunity_id: UUID | str | None = None,
    ) -> OperationResult[ResearchJobData]:
        return _queue._enqueue(
            self,
            tx,
            chat,
            action_id,
            request,
            workflow_id,
            workflow_revision,
            expected_binding_revision=expected_binding_revision,
            expected_application_version=expected_application_version,
            opportunity_id=opportunity_id,
        )

    def _interrupt(
        self,
        tx: PreparationTransaction,
        job: ResearchJob,
        state: Literal["failed", "interrupted", "cancelled"],
        code: str,
    ) -> None:
        return _queue._interrupt(self, tx, job, state, code)

    @staticmethod
    def _check_attempt(job: ResearchJob, expected: int | None) -> None:
        return _queue._check_attempt(job, expected)

    def answer(
        self,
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
        return _controls.answer(
            self,
            chat_id,
            job_id,
            action_id=action_id,
            expected_attempt=expected_attempt,
            workflow_revision=workflow_revision,
            question_revision=question_revision,
            answer=answer,
            expected_binding_revision=expected_binding_revision,
        )

    def _retry_context(
        self, tx: PreparationTransaction, job: ResearchJob
    ) -> tuple[PreparationTasks, PreparationWorkflow]:
        return _controls._retry_context(self, tx, job)

    def _retry(self, tx: PreparationTransaction, job: ResearchJob) -> None:
        return _controls._retry(self, tx, job)

    def _validate(
        self, tx: PreparationTransaction, job: ResearchJob, tasks: PreparationTasks
    ) -> PreparationWorkflow:
        return _controls._validate(self, tx, job, tasks)

    @contextmanager
    def worker_lock(self) -> Iterator[None]:
        yield from _worker.worker_lock(self)

    def _finish(self, tx: PreparationTransaction, job: ResearchJob) -> None:
        return _worker._finish(self, tx, job)

    @staticmethod
    def _quarantine(tx: PreparationTransaction, row: ResearchJobRow) -> None:
        # Preserve damaged content for local repair, but never repeatedly claim it.
        return _worker._quarantine(tx, row)

    def _recover(self) -> None:
        # Called ONLY under the process lock. Queued work is safe to claim;
        # running work belonged to a process that no longer owns this lock.
        return _worker._recover(self)

    def run_once(self) -> OperationResult[ResearchJobData]:
        return _worker.run_once(self)

    def _claim_next(self) -> ResearchJob | OperationResult[ResearchJobData] | None:
        return _worker._claim_next(self)

    def _poll_storage_operation(
        self,
        operation: Callable[[], T],
        *,
        poll_retry_wait: Callable[[float], None] | None = None,
        on_poll_retry: Callable[[int], None] | None = None,
    ) -> T | None:
        return _worker._poll_storage_operation(
            self, operation, poll_retry_wait=poll_retry_wait, on_poll_retry=on_poll_retry
        )

    def _run_once_locked(
        self,
        *,
        on_running: Callable[[], None] | None = None,
        poll_retry_wait: Callable[[float], None] | None = None,
        on_poll_retry: Callable[[int], None] | None = None,
    ) -> OperationResult[ResearchJobData]:
        return _worker._run_once_locked(
            self,
            on_running=on_running,
            poll_retry_wait=poll_retry_wait,
            on_poll_retry=on_poll_retry,
        )

    def _execute(self, job: ResearchJob) -> OperationResult[ResearchJobData]:
        return _worker._execute(self, job)

    def cancel_origin(self, chat_id: UUID, *, code: str = "stopped") -> None:
        return _controls.cancel_origin(self, chat_id, code=code)

    def save_preview(
        self,
        job_id: UUID | str,
        *,
        action_id: str | None,
        chat_id: UUID | str | None = None,
        expected_attempt: int | None = None,
        workflow_revision: int | None = None,
        result_ref: UUID | str | None = None,
        require_session: bool = False,
    ) -> OperationResult[PreparationData]:
        return _controls.save_preview(
            self,
            job_id,
            action_id=action_id,
            chat_id=chat_id,
            expected_attempt=expected_attempt,
            workflow_revision=workflow_revision,
            result_ref=result_ref,
            require_session=require_session,
        )
