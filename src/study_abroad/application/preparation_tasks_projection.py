"""Projection operations behind the PreparationTasks interface."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from uuid import UUID

from pydantic import TypeAdapter, ValidationError

from study_abroad.application import preparation
from study_abroad.application.preparation_contracts import (
    PreparationProvenance,
    intake_evidence_relation,
)
from study_abroad.application.preparation_inspection import (
    ResolvedPreparation,
    assemble_preparation_preview,
    resolve_preparation,
)
from study_abroad.application.preparation_recovery import allowed_actions, next_action, safe_error
from study_abroad.application.preparation_stages import (
    PreparationProgress,
    StageArtifact,
    StageName,
    stage_payload,
)
from study_abroad.application.preparation_views import (
    PreparationContextView,
    PreparationControlResult,
    PreparationData,
    ProgressView,
    ProgressViewExecution,
    WorkflowSummary,
)
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationWorkflow,
    PreparationWorkflowError,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import Application
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application import preparation_tasks as _module


class _TransactionApplicationReader:
    def __init__(self, transaction: PreparationTransaction) -> None:
        self.transaction = transaction

    def get(self, application_id: UUID) -> Application:
        return self.transaction.application(application_id)


_WORKFLOW_SUMMARY = TypeAdapter(WorkflowSummary)
_PROGRESS_VIEW = TypeAdapter(ProgressView)
_PREPARATION_DATA = TypeAdapter(PreparationData)


def _progress_view(progress: PreparationProgress) -> ProgressView:
    return _PROGRESS_VIEW.validate_python(progress.model_dump(mode="json"))


def summary(
    self: _module.PreparationTasks,
    workflow: PreparationWorkflow,
    active_id: UUID | None = None,
    tx: PreparationTransaction | None = None,
    *,
    recovery_allowed: bool = False,
) -> WorkflowSummary:
    progress = self.progress(tx, workflow, recovery_allowed=recovery_allowed) if tx else None
    historical = workflow.artifact_ref is not None and (
        workflow.phase not in {"preview_ready", "completed"}
        or (
            workflow.phase == "preview_ready"
            and progress
            and "save" not in progress["allowed_actions"]
        )
    )
    if progress and workflow.workflow_id != active_id:
        progress["allowed_actions"] = ["show", "activate"]
    result = _WORKFLOW_SUMMARY.validate_python(
        {
            **workflow.model_dump(mode="json"),
            "active": workflow.workflow_id == active_id,
            "saved": workflow.result_application_id is not None,
            "label": workflow.label
            or str(workflow.request.source_url or "Programme URL undecided"),
            "retry_limit": MAX_RESEARCH_RETRIES,
            "retries_remaining": MAX_RESEARCH_RETRIES - workflow.retry_count,
            "failure": self._failure_details(workflow, progress)
            if workflow.phase in {"failed", "interrupted", "researching"} or historical
            else None,
            **({"progress": progress} if progress else {}),
            "artifact_is_historical": bool(historical),
        }
    )
    return result


def progress(
    self: _module.PreparationTasks,
    tx: PreparationTransaction,
    workflow: PreparationWorkflow,
    *,
    recovery_allowed: bool = False,
) -> ProgressView:
    from study_abroad.application.preparation_stages import STAGES, PreparationProgress

    job = tx.active_job(workflow.workflow_id)

    def damaged_progress() -> ProgressView:
        return _progress_view(
            PreparationProgress(
                workflow_id=workflow.workflow_id,
                generation=workflow.request_revision,
                execution_state="failed",
                error_code="stage_artifact_unavailable",
                allowed_actions=allowed_actions(
                    workflow,
                    code="stage_artifact_unavailable",
                    busy=bool(job) or (workflow.phase == "researching" and not recovery_allowed),
                ),
            )
        )

    try:
        stages = tx.stages(workflow)
    except PreparationWorkflowError:
        return damaged_progress()
    committed = [name for name in STAGES if name in stages and stages[name].status == "done"]
    unfinished = [name for name in STAGES if name in stages and stages[name].status != "done"]
    current = (
        unfinished[0]
        if unfinished
        else (STAGES[len(committed)] if len(committed) < len(STAGES) else STAGES[-1])
    )
    state: ProgressViewExecution = (
        "legacy"
        if not stages
        else "preview_ready"
        if workflow.phase in {"preview_ready", "completed"}
        else "interrupted"
        if workflow.phase == "interrupted"
        else "failed"
        if workflow.phase == "failed"
        else "running"
        if unfinished
        else "preserved"
    )
    recovery_allowed = recovery_allowed and not job
    if job:
        state = "queued" if job.state == "queued" else "running"
    abandoned = workflow.phase == "researching" and recovery_allowed
    if abandoned:
        state = "interrupted"
    manifest = None
    stale = False
    clock = getattr(self.inspection_service, "clock", lambda: datetime.now(UTC))
    now = clock()
    max_age = getattr(self.inspection_service, "max_age", timedelta(hours=24))
    if "gather_sources" in committed:
        from study_abroad.infrastructure.sources.live_programme import SourceManifest

        try:
            manifest = SourceManifest.model_validate(
                stage_payload(stages["gather_sources"])["manifest"]
            )
        except (ValidationError, KeyError, TypeError):
            return damaged_progress()
        stale = any(not timedelta(0) <= now - p.checked_at <= max_age for p in manifest.pages)
    if not stages and workflow.phase == "preview_ready" and workflow.source_mode == "live":
        artifact = tx.artifact(workflow)
        dates = [e.checked_at for e in artifact.preview.draft.evidence]
        if artifact.preview.provenance.checked_at:
            dates.append(artifact.preview.provenance.checked_at)
        stale = not dates or any(not timedelta(0) <= now - date <= max_age for date in dates)
    code = "interrupted" if abandoned else workflow.last_error_code
    # Validate the route/lineage before advertising actions that reuse artifacts.
    previous = None
    for name in STAGES:
        stage = stages.get(name)
        if stage is None:
            if any(n in stages for n in STAGES[STAGES.index(name) + 1 :]):
                code = "stage_artifact_unavailable"
            break
        if (
            self.staged()
            and stage.policy
            != self.staged_service().cache_namespace + ":" + self.staged_backend().policy_identity()
        ):
            code = "refresh_required"
            break
        if stage.input_ref != previous:
            code = "stage_artifact_unavailable"
            break
        if stage.status == "done":
            previous = stage.artifact_id
        else:
            break
    if stale and workflow.phase == "preview_ready":
        code = "refresh_required"
    if stages and not self.staged():
        code = "refresh_required"
    if workflow.source_mode != self.source_mode:
        code = "source_mode_conflict"
    if job:
        code = "research_job_busy"
    can_continue = bool(stages and not unfinished and code in {"interrupted", "stopped"})
    if code == "source_intake_mismatch" and not stale and not job:
        can_continue = self._can_revalidate_intake(tx, workflow, stages)
    actions = allowed_actions(
        workflow,
        code=code,
        stale=stale,
        can_continue=can_continue,
        busy=bool(job) or (workflow.phase == "researching" and not recovery_allowed),
    )
    return _progress_view(
        PreparationProgress(
            workflow_id=workflow.workflow_id,
            research_job_id=job.job_id if job else None,
            generation=workflow.request_revision,
            current_stage=current if stages else None,
            last_committed_stage=committed[-1] if committed else None,
            execution_state=state,
            error_code=code,
            artifact_refs={name: stages[name].artifact_id for name in committed},
            allowed_actions=actions,
            source_pages=len(manifest.pages) if manifest else 0,
            search_integration=manifest.discovery.integration if manifest else "none",
            search_attempted=manifest.discovery.attempted if manifest else False,
            search_outcome=manifest.discovery.outcome if manifest else "disabled",
            search_candidates=manifest.discovery.candidate_count if manifest else 0,
            search_fetched_pages=manifest.discovery.fetched_count if manifest else 0,
            checked_at=min(p.checked_at for p in manifest.pages).isoformat() if manifest else None,
            stale=stale,
        )
    )


def _can_revalidate_intake(
    self: _module.PreparationTasks,
    tx: PreparationTransaction,
    workflow: PreparationWorkflow,
    stages: dict[StageName, StageArtifact],
) -> bool:
    """Allow explicit local revalidation of this narrowly misclassified failure."""
    from study_abroad.application.preparation_stages import STAGES
    from study_abroad.application.programme_inspection import ResearchFailure
    from study_abroad.infrastructure.sources.live_programme import (
        ExtractedCandidate,
        SourceManifest,
    )

    if not (
        self.staged()
        and workflow.phase == "failed"
        and workflow.last_error_code == "source_intake_mismatch"
        and set(stages) == set(STAGES[:4])
    ):
        return False
    previous = None
    policy = self.staged_service().cache_namespace + ":" + self.staged_backend().policy_identity()
    for name in STAGES[:4]:
        stage = stages[name]
        if (
            stage.policy != policy
            or stage.input_ref != previous
            or stage.status != ("failed" if name == "validate_evidence" else "done")
        ):
            return False
        previous = stage.artifact_id
    if stages["validate_evidence"].error_code != "source_intake_mismatch":
        return False
    try:
        resolved = ResolvedPreparation.model_validate(
            stage_payload(stages["resolve_target"])["resolved"]
        )
        manifest = SourceManifest.model_validate(
            stage_payload(stages["gather_sources"])["manifest"]
        )
        candidate = ExtractedCandidate.model_validate(
            stage_payload(stages["extract_requirements"])["candidate"]
        )
        current = resolve_preparation(
            workflow.request, repository=_TransactionApplicationReader(tx)
        )
        if not isinstance(current, ResolvedPreparation):
            return False
        if any(
            getattr(resolved, field) != getattr(current, field)
            for field in ("request", "source_url", "intake", "saved_target")
        ):
            return False
        if manifest.source_url != str(current.source_url) or manifest.intake != current.intake:
            return False
        if candidate.result.pages[: len(manifest.pages)] != manifest.pages:
            return False
        if (
            candidate.result.draft.target.intake is None
            or resolved.intake is None
            or intake_evidence_relation(candidate.result.draft.target.intake, resolved.intake)
            not in {"unestablished", "established"}
        ):
            return False
        if workflow.request.application_id and (
            tx.application(workflow.request.application_id).version
            != workflow.expected_application_version
        ):
            return False
        self.staged_service()._validate(
            candidate.result,
            str(resolved.source_url),
            resolved.intake,
            self.staged_service().clock(),
            require_fresh=True,
        )
        result = self.staged_service()._result(candidate.result, resolved.intake, reused=False)
        preview = assemble_preparation_preview(
            resolved, result.draft, PreparationProvenance.model_validate(result.provenance)
        )
        return preview.kind == "preview"
    except (ValidationError, ResearchFailure, ValueError, KeyError, TypeError):
        return False


def _failure_details(
    workflow: PreparationWorkflow, progress: ProgressView | None = None
) -> JsonObject:
    stored = workflow.last_failure
    code = (
        (progress.get("error_code") if progress else None)
        or workflow.last_error_code
        or "interrupted"
    )
    error = safe_error(
        code,
        previous_evidence_available=stored.previous_evidence_available if stored else None,
        cached_evidence_stale=stored.cached_evidence_stale if stored else None,
    ).model_dump(mode="json")
    error["failed_stage"] = progress.get("current_stage") if progress else None
    error["next_action"] = next_action(
        code,
        (progress.get("allowed_actions", []) if progress else []),
        retry_count=workflow.retry_count,
        historical=workflow.artifact_ref is not None,
    )
    return error


def context(
    self: _module.PreparationTasks, chat_id: UUID | str, *, recovery_allowed: bool = False
) -> PreparationContextView:
    if not self.repository.exists:
        return {
            "active_workflow_id": None,
            "workflow_binding_revision": 0,
            "workflow_summary": None,
        }
    with self.repository.transaction(write=False) as tx:
        workflow, revision = tx.binding(UUID(str(chat_id)))
        return {
            "active_workflow_id": str(workflow.workflow_id) if workflow else None,
            "workflow_binding_revision": revision,
            "workflow_summary": self.summary(
                workflow, workflow.workflow_id, tx, recovery_allowed=recovery_allowed
            )
            if workflow
            else None,
        }


def _show(
    self: _module.PreparationTasks, tx: PreparationTransaction, workflow: PreparationWorkflow
) -> PreparationControlResult:
    active, binding_revision = tx.binding(workflow.chat_id)
    data: PreparationData = {
        "workflow": self.summary(
            workflow, active.workflow_id if active else None, tx, recovery_allowed=True
        ),
        "workflow_binding_revision": binding_revision,
    }
    if workflow.phase == "completed":
        assert workflow.result_application_id is not None
        application = tx.application(workflow.result_application_id)
        data["status"] = preparation.application_status_view(
            self.saves.application_status(tx, application)
        )
        data["application"] = application.model_dump(mode="json")
        data["application_id"] = str(workflow.result_application_id)
        data["saved"] = True
        data["unsaved_recheck"] = {
            "tool": "inspect_programme",
            "arguments": {
                "application_id": str(workflow.result_application_id),
                "refresh": True,
            },
            "effect": (
                "On an explicit fresh-research request, start a separate unsaved research "
                "task for this application, not a new application. The saved record and "
                "documents stay unchanged until the applicant reviews the preview and "
                "uses the direct Save control. Completed tasks cannot "
                "refresh or revise."
            ),
        }
    elif workflow.artifact_ref:
        try:
            artifact = tx.artifact(workflow)
        except PreparationWorkflowError:
            # A failed task may still point to damaged historical work. Do not
            # conceal its failure or block an explicit retry by loading history.
            if workflow.phase == "preview_ready":
                raise
            data["historical_artifact_unavailable"] = True
        else:
            if workflow.phase == "preview_ready" and not data["workflow"]["artifact_is_historical"]:
                data.update(
                    _PREPARATION_DATA.validate_python(artifact.preview.model_dump(mode="json"))
                )
            else:
                data["historical_preview"] = artifact.preview.model_dump(mode="json")
    if workflow.pending_clarification:
        data.update(
            _PREPARATION_DATA.validate_python(
                workflow.pending_clarification.clarification.model_dump(mode="json")
            )
        )
    result: PreparationControlResult = {"ok": True, "data": data}
    if workflow.phase == "awaiting_clarification":
        assert workflow.pending_clarification is not None
        result.update(
            {
                "kind": "clarification",
                "ok": False,
                "error": {
                    "code": "clarification_required",
                    "message": workflow.pending_clarification.clarification.question,
                },
            }
        )
    elif workflow.phase in {"failed", "interrupted", "researching"}:
        result.update(
            {
                "kind": "failure",
                "ok": False,
                "error": self._failure_details(workflow, data["workflow"].get("progress")),
            }
        )
    elif workflow.phase == "preview_ready":
        if data["workflow"]["artifact_is_historical"]:
            progress = data["workflow"]["progress"]
            progress["error_code"] = progress["error_code"] or "refresh_required"
            result.update(
                {"kind": "failure", "ok": False, "error": self._failure_details(workflow, progress)}
            )
        else:
            result["kind"] = "preview"
    return result
