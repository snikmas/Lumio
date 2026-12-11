"""Results operations behind the PreparationTasks interface."""

from __future__ import annotations

from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from study_abroad.application.preparation_contracts import PreparationResult
from study_abroad.application.preparation_recovery import safe_error
from study_abroad.application.preparation_views import (
    PreparationControlResult,
)
from study_abroad.application.preparation_workflows import (
    PendingQuestion,
    PreparationArtifact,
    PreparationWorkflow,
    PreparationWorkflowError,
    transition,
)
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application import preparation_tasks as _module


def _publish_result(
    self: _module.PreparationTasks,
    chat_id: UUID | str,
    workflow: PreparationWorkflow,
    result: PreparationResult,
    dispatch_binding_revision: int,
    action_id: str,
    fingerprint: str,
) -> PreparationControlResult:
    with self.repository.transaction() as tx:
        current = tx.load(UUID(str(chat_id)), workflow.workflow_id)
        from study_abroad.application.research_ownership import background_owned

        owned = background_owned(tx, workflow.workflow_id)
        active, revision = tx.binding(UUID(str(chat_id)))
        if current.workflow_revision != workflow.workflow_revision or (
            not owned
            and (
                revision != dispatch_binding_revision
                or active is None
                or active.workflow_id != workflow.workflow_id
            )
        ):
            raise PreparationWorkflowError(
                "workflow_conflict",
                "The task changed during research; no current preview was replaced.",
            )
        if (
            workflow.request.application_id
            and tx.application(workflow.request.application_id).version
            != workflow.expected_application_version
        ):
            raise PreparationWorkflowError(
                "application_conflict",
                "The saved application changed during research; no preview was published.",
            )
        if result.kind == "preview":
            if result.data.provenance.mode != workflow.source_mode:
                raise PreparationWorkflowError(
                    "source_mode_conflict", "Research used an unexpected source mode."
                )
            artifact = PreparationArtifact(
                artifact_id=uuid4(),
                workflow_id=workflow.workflow_id,
                chat_id=UUID(str(chat_id)),
                request=workflow.request,
                request_revision=workflow.request_revision,
                workflow_revision=workflow.workflow_revision + 1,
                preview=result.data,
            )
            tx.put_artifact(artifact)
            updated = transition(
                workflow,
                "preview_ready",
                artifact_ref=artifact.artifact_id,
                label=workflow.label
                or " / ".join(
                    filter(
                        None,
                        (
                            result.data.draft.target.institution,
                            result.data.draft.target.programme,
                        ),
                    )
                )[:200]
                or None,
                pending_clarification=None,
                last_error_code=None,
                last_failure=None,
            )
        elif result.kind == "clarification":
            updated = transition(
                workflow,
                "awaiting_clarification",
                pending_clarification=PendingQuestion(
                    question_revision=workflow.workflow_revision + 1,
                    clarification=result.data,
                ),
                last_error_code=None,
                last_failure=workflow.last_failure,
            )
        else:
            updated = transition(
                workflow,
                "failed",
                last_error_code=safe_error(result.error.code).code,
                last_failure=safe_error(
                    result.error.code,
                    previous_evidence_available=result.error.previous_evidence_available,
                    cached_evidence_stale=result.error.cached_evidence_stale,
                ),
                pending_clarification=None,
            )
        tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
        action = tx.action(UUID(str(chat_id)), action_id, fingerprint)
        assert action is not None
        action.status = "done"
        return self._show(tx, updated)


def _save(
    self: _module.PreparationTasks,
    tx: PreparationTransaction,
    workflow: PreparationWorkflow,
    chat_id: UUID | str,
    action_id: str,
    fingerprint: str,
) -> PreparationControlResult:
    if workflow.phase == "completed":
        return self._show(tx, workflow)
    if workflow.phase != "preview_ready":
        raise PreparationWorkflowError(
            "preview_required",
            "Inspect a programme and resolve its current question or error before saving.",
        )
    progress = self.progress(tx, workflow)
    if "save" not in progress["allowed_actions"]:
        raise PreparationWorkflowError(
            progress["error_code"] or "refresh_required",
            "The current source snapshot is stale or incompatible; resolve it before saving.",
        )
    artifact = tx.artifact(workflow)
    # Recheck the origin at the write boundary, after any activation/read gap.
    if self.save_permission_check is not None:
        self.save_permission_check()
    if workflow.request.application_id:
        application, state = self.saves._editable(
            tx,
            workflow.request.application_id,
            workflow.expected_application_version,
        )
        draft = artifact.preview.draft.model_copy(deep=True)
        draft.draft_id = application.draft.draft_id
        draft.created_at = application.draft.created_at
        state.history.append(
            {
                "kind": "explicit_preparation_save",
                "previous_draft": application.draft.model_dump(mode="json"),
                "workflow_id": str(workflow.workflow_id),
            }
        )
        # New evidence requires fresh fulfilment confirmations; applicant facts
        # remain confirmed and existing immutable packages fail version checks.
        state.confirmations = {}
        if state.deadline_evidence_id:
            state.deadline_needs_review = True
        tx.save_preparation(state, application.version, draft)
        application_id = application.application_id
    else:
        saved = self.saves.save_application_in_transaction(tx, artifact.preview.draft)
        if not isinstance(saved, UUID):
            if saved.state != "resolved":
                return {
                    "ok": False,
                    "error": {
                        "code": "target_choice_required",
                        "message": saved.question,
                        "resolution_id": str(saved.resolution_id),
                        "matches": [match.model_dump(mode="json") for match in saved.matches],
                    },
                }
            assert saved.application_id is not None
            application_id = saved.application_id
        else:
            application_id = saved
    updated = transition(workflow, "completed", result_application_id=application_id)
    tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
    tx.put_action(UUID(str(chat_id)), action_id, fingerprint, workflow.workflow_id)
    return self._show(tx, updated)
