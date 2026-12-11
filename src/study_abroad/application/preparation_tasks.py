"""Shared preparation controls. Callers serialize actions with the chat session lock.

Research intent commits before dispatch. Unknown attempts never replay research;
only an explicit retry spends another persisted attempt. Domain commits are
independent of LangGraph checkpoints. No task operation implies consent to save.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal
from uuid import UUID

from study_abroad.application import preparation_tasks_controls as _controls
from study_abroad.application import preparation_tasks_dispatch as _dispatch
from study_abroad.application import preparation_tasks_projection as _projection
from study_abroad.application import preparation_tasks_results as _results
from study_abroad.application.operation_result import failure as failure
from study_abroad.application.ports import PreparationRepository, ProgrammeSource
from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    PreparationResult,
)
from study_abroad.application.preparation_inspection import prepare_programme as prepare_programme
from study_abroad.application.preparation_stages import StageArtifact, StageName
from study_abroad.application.preparation_views import (
    PreparationContextView,
    PreparationControlResult,
    ProgressView,
    WorkflowSummary,
)
from study_abroad.application.preparation_workflows import (
    PreparationWorkflow,
    PreparationWorkflowError,
    transition,
)
from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
from study_abroad.application.tool_runtime import WorkspaceApplications
from study_abroad.application.workflow import WorkflowService
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import SourceMode
from study_abroad.infrastructure.documents import LocalDocumentStore
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch


class PreparationTasks:
    def __init__(
        self,
        *,
        repository: PreparationRepository,
        applications: WorkspaceApplications,
        source_mode: SourceMode | Literal["fixture", "live", "manual", "historical"],
        source_adapter: ProgrammeSource | None = None,
        inspection_service: LiveProgrammeInspectionService | None = None,
        save_permission_check: Callable[[], None] | None = None,
    ) -> None:
        self.repository = repository
        self.applications = applications
        self.source_mode = SourceMode(source_mode)
        self.source_adapter = source_adapter
        self.inspection_service = inspection_service
        self.save_permission_check = save_permission_check
        self.saves = WorkflowService(
            applications=applications,
            workflow_repository=repository,
            catalogue=None,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
            document_store=LocalDocumentStore(applications.path.parent),
            submission_adapter=None,
        )

    def _prepare_programme(
        self, request: InspectProgrammeRequest, *, selected_application_id: UUID | None
    ) -> PreparationResult:
        return prepare_programme(
            request,
            repository=self.applications,
            source_adapter=self.source_adapter,
            inspection_service=self.inspection_service,
            selected_application_id=selected_application_id,
        )

    def recover_interrupted(self, chat_id: UUID | str, *, recover_running: bool = True) -> None:
        """Only call while holding the chat lock, before dispatch or explicit controls."""
        if not self.repository.exists:
            return
        with self.repository.transaction() as tx:
            # Recovery covers every task, including one made inactive by a committed switch.
            for workflow in tx.workflows(UUID(str(chat_id)), limit=None):
                if tx.active_job(workflow.workflow_id):
                    continue
                if workflow.phase == "researching" and recover_running:
                    updated = transition(workflow, "interrupted", last_error_code="interrupted")
                    tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
                elif workflow.phase == "preview_ready":
                    try:
                        tx.artifact(workflow)
                    except PreparationWorkflowError:
                        updated = transition(
                            workflow, "failed", last_error_code="artifact_unavailable"
                        )
                        tx.put_workflow(updated, expected_revision=workflow.workflow_revision)

    def summary(
        self,
        workflow: PreparationWorkflow,
        active_id: UUID | None = None,
        tx: PreparationTransaction | None = None,
        *,
        recovery_allowed: bool = False,
    ) -> WorkflowSummary:
        return _projection.summary(self, workflow, active_id, tx, recovery_allowed=recovery_allowed)

    def staged(self) -> bool:
        return isinstance(self.inspection_service, LiveProgrammeInspectionService) and isinstance(
            self.inspection_service.backend, LiveProgrammeResearch
        )

    def staged_service(self) -> LiveProgrammeInspectionService:
        assert self.inspection_service is not None
        return self.inspection_service

    def staged_backend(self) -> LiveProgrammeResearch:
        backend = self.staged_service().backend
        assert isinstance(backend, LiveProgrammeResearch)
        return backend

    def progress(
        self,
        tx: PreparationTransaction,
        workflow: PreparationWorkflow,
        *,
        recovery_allowed: bool = False,
    ) -> ProgressView:
        return _projection.progress(self, tx, workflow, recovery_allowed=recovery_allowed)

    def _can_revalidate_intake(
        self,
        tx: PreparationTransaction,
        workflow: PreparationWorkflow,
        stages: dict[StageName, StageArtifact],
    ) -> bool:
        return _projection._can_revalidate_intake(self, tx, workflow, stages)

    @staticmethod
    def _failure_details(
        workflow: PreparationWorkflow, progress: ProgressView | None = None
    ) -> JsonObject:
        return _projection._failure_details(workflow, progress)

    def context(
        self, chat_id: UUID | str, *, recovery_allowed: bool = False
    ) -> PreparationContextView:
        return _projection.context(self, chat_id, recovery_allowed=recovery_allowed)

    def select_application(
        self,
        chat_id: UUID | str,
        application_id: UUID | str,
        *,
        expected_binding_revision: int | None = None,
    ) -> dict[str, bool]:
        """Keep an observed matching selection, or align a unique retained task.

        Multiple rechecks do not invalidate an explicitly active matching task.
        Preserving that choice requires the current binding revision; otherwise
        ambiguity still requires an explicit task selection. Never choose by age.
        """
        if not self.repository.exists:
            return {"workflow_selection_required": True}
        chat_id, application_id = UUID(str(chat_id)), UUID(str(application_id))
        with self.repository.transaction() as tx:
            active, revision = tx.binding(chat_id)
            matches = [
                task
                for task in tx.workflows(chat_id, limit=None)
                if application_id in {task.request.application_id, task.result_application_id}
            ]
            if len(matches) != 1:
                if (
                    active is not None
                    and expected_binding_revision == revision
                    and any(task.workflow_id == active.workflow_id for task in matches)
                ):
                    return {"workflow_selection_required": False}
                return {"workflow_selection_required": True}
            task = matches[0]
            if active is None or active.workflow_id != task.workflow_id:
                self._check_binding(tx, chat_id, expected_binding_revision)
                tx.activate(chat_id, task.workflow_id, revision)
        return {"workflow_selection_required": False}

    def perform(
        self,
        chat_id: UUID | str,
        operation: str,
        arguments: JsonObject | None = None,
        *,
        action_id: str | None = None,
        expected_binding_revision: int | None = None,
        selected_application_id: UUID | str | None = None,
        workflow_selection_required: bool = False,
        job_save: bool = False,
    ) -> PreparationControlResult:
        return _controls.perform(
            self,
            chat_id,
            operation,
            arguments,
            action_id=action_id,
            expected_binding_revision=expected_binding_revision,
            selected_application_id=selected_application_id,
            workflow_selection_required=workflow_selection_required,
            job_save=job_save,
        )

    def _show(
        self, tx: PreparationTransaction, workflow: PreparationWorkflow
    ) -> PreparationControlResult:
        return _projection._show(self, tx, workflow)

    @staticmethod
    def _check_binding(
        tx: PreparationTransaction, chat_id: UUID | str, expected: int | None
    ) -> tuple[PreparationWorkflow | None, int]:
        return _controls._check_binding(tx, chat_id, expected)

    def _resolve(
        self, tx: PreparationTransaction, chat_id: UUID | str, selector: str
    ) -> PreparationWorkflow:
        return _controls._resolve(self, tx, chat_id, selector)

    def _perform(
        self,
        chat_id: UUID | str,
        operation: str,
        args: JsonObject,
        *,
        action_id: str,
        expected_binding_revision: int | None,
        selected_application_id: UUID | str | None,
        job_save: bool = False,
    ) -> PreparationControlResult:
        return _controls._perform(
            self,
            chat_id,
            operation,
            args,
            action_id=action_id,
            expected_binding_revision=expected_binding_revision,
            selected_application_id=selected_application_id,
            job_save=job_save,
        )

    def _prepare_control_dispatch(
        self,
        tx: PreparationTransaction,
        workflow: PreparationWorkflow,
        request: InspectProgrammeRequest,
        operation: str,
    ) -> PreparationWorkflow:
        return _dispatch._prepare_control_dispatch(self, tx, workflow, request, operation)

    def _check_dispatch_scope(
        self, tx: PreparationTransaction, workflow: PreparationWorkflow
    ) -> None:
        return _dispatch._check_dispatch_scope(self, tx, workflow)

    def _publish_result(
        self,
        chat_id: UUID | str,
        workflow: PreparationWorkflow,
        result: PreparationResult,
        dispatch_binding_revision: int,
        action_id: str,
        fingerprint: str,
    ) -> PreparationControlResult:
        return _results._publish_result(
            self, chat_id, workflow, result, dispatch_binding_revision, action_id, fingerprint
        )

    @staticmethod
    def _scope(
        tx: PreparationTransaction, request: InspectProgrammeRequest
    ) -> tuple[str | None, str | None]:
        return _dispatch._scope(tx, request)

    @classmethod
    def _scope_key(cls, tx: PreparationTransaction, request: InspectProgrammeRequest) -> str:
        return _dispatch._scope_key(cls, tx, request)

    def _update_for_dispatch(
        self,
        tx: PreparationTransaction,
        workflow: PreparationWorkflow,
        request: InspectProgrammeRequest,
        version: int | None,
        *,
        retries: int,
        refresh: bool = False,
        consume_equivalent: bool = False,
    ) -> PreparationWorkflow:
        return _dispatch._update_for_dispatch(
            self,
            tx,
            workflow,
            request,
            version,
            retries=retries,
            refresh=refresh,
            consume_equivalent=consume_equivalent,
        )

    @staticmethod
    def _answer(
        tx: PreparationTransaction, workflow: PreparationWorkflow, args: JsonObject
    ) -> InspectProgrammeRequest:
        return _dispatch._answer(tx, workflow, args)

    def _save(
        self,
        tx: PreparationTransaction,
        workflow: PreparationWorkflow,
        chat_id: UUID | str,
        action_id: str,
        fingerprint: str,
    ) -> PreparationControlResult:
        return _results._save(self, tx, workflow, chat_id, action_id, fingerprint)
