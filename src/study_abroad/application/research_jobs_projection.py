"""Projection operations behind the ResearchJobs interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter, ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    SourceNotFound,
)
from study_abroad.application.manual_source_review_eligibility import (
    manual_review_available,
    manual_review_candidate,
    manual_review_edit_block,
)
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_recovery import rule_for, safe_error
from study_abroad.application.preparation_tasks import PreparationTasks
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationArtifact,
    PreparationWorkflow,
    PreparationWorkflowError,
)
from study_abroad.application.research_job_policy import (
    ACTIVE,
    SHIPPED_FIXTURES,
    ResearchConfiguration,
    ResearchJob,
    _fixture_directory,
    _fixture_policy,
    _legacy_codex_policy_matches,
    fingerprint,
    now,
    policy_identity,
)
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.infrastructure.persistence.models import (
    PreparationArtifactRow,
    ResearchJobActionRow,
    ResearchJobRow,
)
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.persistence.sessions import SessionInfo

if TYPE_CHECKING:
    from study_abroad.application import research_jobs as _module


_RESEARCH_JOB_DATA = TypeAdapter(ResearchJobData)


def _effective_configuration(self: _module.ResearchJobs, job: ResearchJob) -> ResearchConfiguration:
    configuration = job.configuration
    allowed = self.worker_configuration
    if allowed is not None and (
        configuration.provider != allowed.provider
        or configuration.source_hosts != allowed.source_hosts
        or configuration.search_provider != allowed.search_provider
        or configuration.policy != allowed.policy
    ):
        raise PreparationWorkflowError(
            "worker_mode_held",
            "Research is held until its saved mode and source policy are selected.",
        )
    if configuration.provider != "fixture":
        return configuration
    original = _fixture_directory(configuration)
    # Older jobs stored only the original absolute path. Relocate the
    # shipped layout through an explicit operator setting, never a search.
    if self.fixtures_dir is not None and original.parts[-3:] == SHIPPED_FIXTURES:
        return configuration.model_copy(update={"fixtures": str(self.fixtures_dir)})
    return configuration


def _check_task_policy(
    self: _module.ResearchJobs, tasks: PreparationTasks, job: ResearchJob
) -> None:
    configuration = self._effective_configuration(job)
    if policy_identity(tasks, configuration) != configuration.policy and not (
        _legacy_codex_policy_matches(tasks, configuration.policy)
    ):
        if configuration.provider == "fixture":
            code = "fixture_snapshot_unavailable"
            raise PreparationWorkflowError(code, safe_error(code).message)
        raise PreparationWorkflowError(
            "refresh_required", "Captured research policy changed; no dispatch occurred."
        )


def _tasks_for(self: _module.ResearchJobs, job: ResearchJob) -> PreparationTasks:
    configuration = self._effective_configuration(job)
    if configuration.provider == "fixture":
        try:
            if _fixture_policy(_fixture_directory(configuration)) == configuration.policy:
                return self.tasks_factory(self.workspace, configuration)
        except (OSError, SourceNotFound):
            pass
        code = "fixture_snapshot_unavailable"
        raise PreparationWorkflowError(code, safe_error(code).message)
    return self.tasks_factory(self.workspace, configuration)


def _load(
    self: _module.ResearchJobs,
    tx: PreparationTransaction,
    job_id: UUID | str,
    chat_id: UUID | None = None,
) -> ResearchJob:
    row = tx.session.get(ResearchJobRow, UUID(str(job_id)))
    if row is None or (chat_id is not None and row.chat_id != chat_id):
        raise PreparationWorkflowError("job_not_found", "No research job with that ID was found.")
    try:
        job = ResearchJob.model_validate(row.payload)
    except ValidationError:
        raise PreparationWorkflowError(
            "job_corrupt", "Stored job data failed validation."
        ) from None
    if (job.job_id, job.chat_id, job.workflow_id, job.state) != (
        row.job_id,
        row.chat_id,
        row.workflow_id,
        row.state,
    ):
        raise PreparationWorkflowError("job_corrupt", "Stored job identity is inconsistent.")
    return job


def _put(tx: PreparationTransaction, job: ResearchJob) -> None:
    job.updated_at = now()
    ResearchJob.model_validate(job.model_dump())
    row = tx.session.get(ResearchJobRow, job.job_id)
    if row is None:
        row = ResearchJobRow(job_id=job.job_id, chat_id=job.chat_id, workflow_id=job.workflow_id)
        tx.session.add(row)
    row.state = job.state
    row.payload = job.model_dump(mode="json")
    tx.session.flush()


def _action(
    self: _module.ResearchJobs,
    tx: PreparationTransaction,
    chat_id: UUID,
    action_id: str | None,
    payload: object,
    job: ResearchJob | None = None,
) -> ResearchJob | None:
    if not isinstance(action_id, str) or not 1 <= len(action_id.strip()) <= 128:
        raise PreparationWorkflowError(
            "invalid_action", "Supply a stable action ID of 1–128 characters."
        )
    digest = fingerprint(payload)
    row = tx.session.get(ResearchJobActionRow, (chat_id, action_id))
    if row:
        if row.fingerprint != digest:
            raise PreparationWorkflowError(
                "action_conflict", "This action ID has different arguments."
            )
        return self._load(tx, row.job_id, chat_id)
    if job:
        tx.session.add(
            ResearchJobActionRow(
                chat_id=chat_id, action_id=action_id, fingerprint=digest, job_id=job.job_id
            )
        )
        tx.session.flush()
    return None


def _session(self: _module.ResearchJobs, chat_id: UUID) -> SessionInfo | None:
    from study_abroad.agent.chat import ChatError
    from study_abroad.infrastructure.persistence.sessions import SessionStore

    store = SessionStore(self.workspace / "chats")
    if not store.database.exists():
        return None
    try:
        return store.get(str(chat_id))
    except ChatError as error:
        if error.code == "session_not_found":
            return None
        raise PreparationWorkflowError(
            error.code, "Origin chat permission could not be checked."
        ) from None


def _permission(self: _module.ResearchJobs, job: ResearchJob) -> None:
    self._effective_configuration(job)
    if job.session_route is None:
        if job.configuration.provider != "fixture":
            raise PreparationWorkflowError(
                "cloud_consent_required", "Live jobs require an authorized origin chat."
            )
        return
    info = self._session(job.chat_id)
    if info is None or info["route"] != job.session_route or info["policy"] != job.session_policy:
        raise PreparationWorkflowError("session_mode_mismatch", "Origin chat policy changed.")
    if job.configuration.provider != "fixture" and not info["cloud_consent"]:
        raise PreparationWorkflowError(
            "cloud_consent_required", "Origin chat cloud permission is inactive."
        )
    if info["stop_requested"]:
        raise PreparationWorkflowError("stopped", "Origin chat explicitly requested a stop.")


def _status(
    self: _module.ResearchJobs, tx: PreparationTransaction, job: ResearchJob
) -> OperationResult[ResearchJobData]:
    try:
        workflow = tx.load(job.chat_id, job.workflow_id)
    except (PreparationWorkflowError, ValidationError):
        data = _RESEARCH_JOB_DATA.validate_python(
            job.model_dump(mode="json", exclude={"owner_token", "session_policy"})
        )
        data.update({"allowed_actions": ["show"], "manual_review_available": False})
        data["failure"] = {
            "code": "workflow_corrupt",
            "message": "Stored workflow failed validation; retained for local repair.",
            "next_action": "Inspect the retained workflow before retrying.",
        }
        return {"ok": True, "data": data}
    active_job = tx.active_job(job.workflow_id)
    manual_available = False
    if manual_review_candidate(job, workflow, active=bool(active_job)):
        from study_abroad.application.manual_source_review import review_scope

        try:
            bound_application, _, _ = review_scope(tx, job, workflow)
        except (ApplicationNotFound, PreparationWorkflowError):
            pass
        else:
            manual_available = manual_review_available(job, workflow, bound_application) and (
                bound_application is None
                or manual_review_edit_block(tx, bound_application.application_id) is None
            )
    stages = tx.stages(workflow.model_copy(update={"request_revision": job.request_revision}))
    ordered = (
        "resolve_target",
        "gather_sources",
        "extract_requirements",
        "validate_evidence",
        "present_preview",
    )
    done = [name for name in ordered if name in stages and stages[name].status == "done"]
    unfinished = [name for name in ordered if name in stages and stages[name].status != "done"]
    data = _RESEARCH_JOB_DATA.validate_python(
        job.model_dump(mode="json", exclude={"owner_token", "session_policy"})
    )
    data.update(
        {
            "request": job.request.model_dump(mode="json"),
            "manual_review_available": manual_available,
            "current_stage": unfinished[0]
            if unfinished
            else ordered[len(done)]
            if len(done) < len(ordered) and stages
            else "present_preview"
            if done
            else "prepare_programme"
            if job.state == "running"
            else None,
            "last_committed_stage": done[-1] if done else None,
            "workflow_phase": workflow.phase,
            "result_application_id": str(workflow.result_application_id)
            if workflow.result_application_id
            else None,
            "current_workflow_revision": workflow.workflow_revision,
            "allowed_actions": ["show"]
            + (["cancel"] if job.state in ACTIVE else [])
            + (
                ["retry"]
                if job.state in {"failed", "interrupted", "cancelled"}
                and job.attempts <= MAX_RESEARCH_RETRIES
                and self._can_retry(tx, job)
                else []
            ),
            "dispatched_work_may_finish": job.state == "cancelled" and job.started_at is not None,
        }
    )
    if active_job and job.state not in ACTIVE:
        data["allowed_actions"] = ["show"]
    if job.error_code:
        data["failure"] = safe_error(job.error_code).model_dump(mode="json")
        if job.error_code == "source_intake_mismatch" and "retry" in data["allowed_actions"]:
            data["failure"].update(
                {
                    "message": "The previous intake check failed. Its source evidence is retained.",
                    "next_action": "Revalidate the saved evidence for the requested intake.",
                }
            )
    if job.state == "completed":
        row = tx.session.get(PreparationArtifactRow, job.result_ref)
        artifact = PreparationArtifact.model_validate(row.payload) if row else None
        if artifact is None or (
            artifact.artifact_id,
            artifact.workflow_id,
            artifact.chat_id,
            artifact.request_revision,
            artifact.request,
        ) != (job.result_ref, job.workflow_id, job.chat_id, job.request_revision, job.request):
            raise PreparationWorkflowError(
                "artifact_unavailable", "The job result failed validation."
            )
        data["preview"] = artifact.preview.model_dump(mode="json")
        if self._can_save(tx, job, workflow):
            data["allowed_actions"].append("save")
    if job.state == "awaiting_clarification":
        data["clarification"] = (
            job.clarification.model_dump(mode="json") if job.clarification else None
        )
        data["allowed_actions"] = ["show"]
        if workflow.workflow_revision == job.workflow_revision:
            data["allowed_actions"].append("answer")
    return {"ok": True, "data": data}


def _can_retry(self: _module.ResearchJobs, tx: PreparationTransaction, job: ResearchJob) -> bool:
    # A previously rejected intake may now pass local validation. The
    # exact workflow, source stages and current policy must still match.
    if not rule_for(job.error_code).retry and job.error_code != "source_intake_mismatch":
        return False
    try:
        self._retry_context(tx, job)
        return True
    except (
        PreparationWorkflowError,
        ApplicationNotFound,
        ApplicationStorageError,
        OSError,
        ValueError,
    ):
        return False


def _can_save(
    self: _module.ResearchJobs,
    tx: PreparationTransaction,
    job: ResearchJob,
    workflow: PreparationWorkflow,
) -> bool:
    if (
        workflow.phase != "preview_ready"
        or workflow.artifact_ref != job.result_ref
        or workflow.workflow_revision != job.workflow_revision
        or tx.active_job(workflow.workflow_id)
    ):
        return False
    try:
        tasks = self._tasks_for(job)
        self._check_task_policy(tasks, job)
        if workflow.request.application_id:
            tasks.saves._editable(
                tx, workflow.request.application_id, workflow.expected_application_version
            )
        return "save" in tasks.progress(tx, workflow)["allowed_actions"]
    except (ApplicationNotFound, ApplicationStorageError, OSError, ValueError):
        return False
