"""Controls operations behind the PreparationTasks interface."""

from __future__ import annotations

import hashlib
import json
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from pydantic import TypeAdapter, ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    DraftConflict,
    WorkflowConflict,
)
from study_abroad.application.operation_result import (
    failure,
)
from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
)
from study_abroad.application.preparation_inspection import _failure
from study_abroad.application.preparation_views import (
    PreparationControlResult,
)
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationControlRequest,
    PreparationWorkflow,
    PreparationWorkflowError,
    StartPreparationRequest,
    control_arguments_error,
    transition,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application import preparation_tasks as _module


def perform(
    self: _module.PreparationTasks,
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
    """Return safe results for both terminal controls and host-executed tools."""
    try:
        if workflow_selection_required and operation not in {
            "list",
            "show",
            "start",
            "activate",
        }:
            return failure(
                "workflow_selection_required",
                "Preparation task selection is unresolved. Saved-record status and explicit "
                "document association remain available. Select an exact retained task or "
                "explicitly start a new task before changing preparation.",
            )
        if arguments is not None and not isinstance(arguments, dict):
            raise PreparationWorkflowError(
                "invalid_arguments", "Control arguments must be an object."
            )
        result = self._perform(
            UUID(str(chat_id)),
            operation,
            arguments or {},
            action_id=action_id or str(uuid4()),
            expected_binding_revision=expected_binding_revision,
            selected_application_id=UUID(str(selected_application_id))
            if selected_application_id is not None
            else None,
            job_save=job_save,
        )
        if operation in {"start", "activate"}:
            with self.repository.transaction(write=False) as tx:
                active, revision = tx.binding(UUID(str(chat_id)))
                result_task = (result.get("data") or {}).get("workflow", {})
                # Establish selection only for this committed binding change,
                # including replay before its chat checkpoint. A historical
                # start/activation receipt cannot clear a later view-only choice.
                result["activated"] = bool(
                    active
                    and str(active.workflow_id) == result_task.get("workflow_id")
                    and expected_binding_revision is not None
                    and revision == expected_binding_revision + 1
                )
        return result
    except PreparationWorkflowError as error:
        return failure(error.code, str(error))
    except (ValidationError, ValueError, TypeError, KeyError) as error:
        if isinstance(error, DraftConflict):
            return failure("draft_conflict", "This draft ID has different saved content.")
        if isinstance(error, WorkflowConflict):
            return failure(
                "application_conflict",
                "The application changed or is locked; reload and start a new recheck.",
            )
        if operation != "start":
            return {"ok": False, "error": control_arguments_error().model_dump(mode="json")}
        return failure(
            "invalid_arguments", "Arguments do not match the preparation control schema."
        )
    except ApplicationNotFound:
        return failure("application_not_found", "The saved application was not found.")
    except ApplicationStorageError:
        return failure(
            "application_storage_error",
            "Preparation storage could not be accessed; no success confirmed.",
        )


def _check_binding(
    tx: PreparationTransaction, chat_id: UUID | str, expected: int | None
) -> tuple[PreparationWorkflow | None, int]:
    active, revision = tx.binding(UUID(str(chat_id)))
    if expected is not None and expected != revision:
        raise PreparationWorkflowError(
            "active_workflow_conflict", "Active task changed; reload before acting."
        )
    return active, revision


def _resolve(
    self: _module.PreparationTasks, tx: PreparationTransaction, chat_id: UUID | str, selector: str
) -> PreparationWorkflow:
    try:
        identifier = UUID(str(selector))
    except ValueError:
        if not isinstance(selector, str) or not selector.strip():
            raise PreparationWorkflowError(
                "workflow_required", "Supply a task ID or unambiguous label."
            ) from None
        candidates = [
            w
            for w in tx.workflows(UUID(str(chat_id)), limit=None)
            if selector.casefold()
            in (self.summary(w)["label"] + " " + str(w.request.source_url or "")).casefold()
        ]
        if len(candidates) != 1:
            raise PreparationWorkflowError(
                "ambiguous_workflow" if candidates else "workflow_not_found",
                "List tasks and select an exact task ID; the label is ambiguous or missing.",
            ) from None
        return candidates[0]
    return tx.load(UUID(str(chat_id)), identifier)


def _perform(
    self: _module.PreparationTasks,
    chat_id: UUID | str,
    operation: str,
    args: JsonObject,
    *,
    action_id: str,
    expected_binding_revision: int | None,
    selected_application_id: UUID | str | None,
    job_save: bool = False,
) -> PreparationControlResult:
    if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
        raise PreparationWorkflowError("invalid_action", "A bounded stable action ID is required.")
    if operation not in {
        "list",
        "show",
        "start",
        "activate",
        "answer",
        "retry",
        "save",
        "revise",
        "continue",
        "refresh",
    }:
        raise PreparationWorkflowError("invalid_operation", "Unknown preparation control.")
    if operation == "start":
        args = StartPreparationRequest.model_validate(args).model_dump(mode="json")
    else:
        args = PreparationControlRequest.model_validate(
            {
                **args,
                "action": operation,
            }
        ).model_dump(mode="json", exclude_none=True, exclude={"action"})
    if not self.repository.exists and operation != "start":
        if operation == "list":
            return {"ok": True, "data": {"workflows": [], "limit": 50, "has_more": False}}
        raise PreparationWorkflowError(
            "workflow_required",
            (
                "Inspect a programme in this chat first; legacy pending saves require a "
                "new explicit inspection."
            ),
        )
    fingerprint = hashlib.sha256(
        json.dumps([operation, args], sort_keys=True, default=str, separators=(",", ":")).encode()
    ).hexdigest()
    with self.repository.transaction(write=operation not in {"list", "show"}) as tx:
        if operation == "list":
            active, _ = tx.binding(UUID(str(chat_id)))
            workflows = tx.workflows(UUID(str(chat_id)))
            return {
                "ok": True,
                "data": {
                    "workflows": [
                        self.summary(
                            w, active.workflow_id if active else None, tx, recovery_allowed=True
                        )
                        for w in workflows[:50]
                    ],
                    "limit": 50,
                    "has_more": len(workflows) > 50,
                },
            }
        if operation == "show":
            workflow = (
                self._resolve(tx, chat_id, TypeAdapter(str).validate_python(args["selector"]))
                if args.get("selector")
                else tx.binding(UUID(str(chat_id)))[0]
            )
            if workflow is None:
                raise PreparationWorkflowError(
                    "workflow_required", "Inspect a programme in this chat first."
                )
            return self._show(tx, workflow)
        action = tx.action(UUID(str(chat_id)), action_id, fingerprint)
        if action is not None:
            workflow = tx.load(UUID(str(chat_id)), action.workflow_id)
            if action.status == "running" and not tx.active_job(workflow.workflow_id):
                if workflow.phase == "researching":
                    updated = transition(workflow, "interrupted", last_error_code="interrupted")
                    tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
                    workflow = updated
                action.status = "done"
            return self._show(tx, workflow)
        active, binding_revision = self._check_binding(tx, chat_id, expected_binding_revision)
        if operation == "start":
            request = InspectProgrammeRequest.model_validate(
                {key: value for key, value in args.items() if key != "label"}
            )
            expected_version = None
            if request.application_id:
                application = tx.application(request.application_id)
                expected_version = application.version
            workflow = PreparationWorkflow(
                workflow_id=uuid4(),
                chat_id=UUID(str(chat_id)),
                request=request,
                label=TypeAdapter(str | None).validate_python(args.get("label")),
                source_mode=self.source_mode,
                expected_application_version=expected_version,
            )
            tx.put_workflow(workflow, expected_revision=None)
            tx.activate(UUID(str(chat_id)), workflow.workflow_id, binding_revision)
        elif operation == "activate":
            workflow = self._resolve(
                tx, chat_id, TypeAdapter(str).validate_python(args["selector"])
            )
            tx.activate(UUID(str(chat_id)), workflow.workflow_id, binding_revision)
            tx.put_action(UUID(str(chat_id)), action_id, fingerprint, workflow.workflow_id)
            return self._show(tx, workflow)
        else:
            if active is None:
                raise PreparationWorkflowError(
                    "workflow_required", "Inspect a programme in this chat first."
                )
            workflow = active
            if tx.active_job(workflow.workflow_id):
                raise PreparationWorkflowError(
                    "research_job_busy", "A research job owns this task; use job controls."
                )
            if (
                operation == "save"
                and not job_save
                or operation
                in {
                    "answer",
                    "retry",
                    "revise",
                    "continue",
                    "refresh",
                }
            ) and tx.has_research_job(workflow.workflow_id):
                raise PreparationWorkflowError(
                    "research_job_required",
                    "This retained task belongs to a research job; use its exact job controls.",
                )
            # Every delayed answer/save/retry carries the exact intended task revision.
            if str(workflow.workflow_id) != str(args.get("workflow_id")) or (
                workflow.workflow_revision != args.get("workflow_revision")
            ):
                raise PreparationWorkflowError(
                    "workflow_conflict", "Task or question changed; reload before acting."
                )
            if operation in {"retry", "refresh", "continue"}:
                progress = self.progress(tx, workflow, recovery_allowed=True)
                if operation not in progress["allowed_actions"]:
                    if (
                        progress["error_code"] == "stage_artifact_unavailable"
                        and operation != "refresh"
                    ):
                        code, message = (
                            "stage_artifact_unavailable",
                            "Preserved work failed validation; explicitly refresh if permitted.",
                        )
                    elif progress["error_code"] == "source_mode_conflict":
                        code, message = (
                            "source_mode_conflict",
                            "Restore this task's original source mode before research or saving.",
                        )
                    elif progress["stale"] or progress["error_code"] == "refresh_required":
                        code, message = (
                            "refresh_required",
                            "Explicitly refresh before reusing this source snapshot.",
                        )
                    elif (
                        workflow.retry_count >= MAX_RESEARCH_RETRIES
                        and operation in {"retry", "refresh"}
                        and workflow.phase in {"failed", "interrupted", "researching"}
                    ):
                        code, message = (
                            "retry_limit",
                            "Two additional attempts have been used; no dispatch occurred.",
                        )
                    elif operation == "continue":
                        code, message = (
                            "retry_required",
                            "Unknown or failed work cannot be repeated by continue; "
                            "inspect permitted actions.",
                        )
                    else:
                        code, message = (
                            operation + "_not_allowed",
                            "Resolve the current question or error before this action.",
                        )
                    # Showing completed/ready/waiting work remains a read-only continue.
                    if operation == "continue" and workflow.phase in {
                        "preview_ready",
                        "completed",
                        "awaiting_clarification",
                    }:
                        return self._show(tx, workflow)
                    raise PreparationWorkflowError(code, message)
            if operation == "save":
                return self._save(tx, workflow, chat_id, action_id, fingerprint)
            if operation == "answer":
                request = self._answer(tx, workflow, args)
            elif operation == "continue":
                stages = tx.stages(workflow)
                if workflow.phase in {"preview_ready", "completed", "awaiting_clarification"}:
                    return self._show(tx, workflow)
                revalidate = self._can_revalidate_intake(tx, workflow, stages)
                if (
                    not self.staged()
                    or not stages
                    or (any(a.status != "done" for a in stages.values()) and not revalidate)
                ):
                    raise PreparationWorkflowError(
                        "retry_required",
                        "An uncommitted or unknown operation needs an explicit retry.",
                    )
                if (
                    not revalidate
                    and workflow.phase != "researching"
                    and workflow.last_error_code
                    not in {
                        "interrupted",
                        "stopped",
                    }
                ):
                    raise PreparationWorkflowError(
                        "continue_not_allowed",
                        "Correct this error or explicitly refresh before continuing.",
                    )
                if revalidate:
                    validation = stages["validate_evidence"]
                    validation.status = "stopped"
                    validation.error_code = None
                    tx.put_stage(validation)
                request = workflow.request
            elif operation == "refresh":
                if workflow.phase == "completed":
                    raise PreparationWorkflowError(
                        "invalid_transition",
                        "Start a new recheck after completion.",
                    )
                request = workflow.request.model_copy(update={"refresh": True})
            elif operation == "revise":
                if workflow.phase in {"completed", "researching"}:
                    raise PreparationWorkflowError(
                        "invalid_transition",
                        "Start a new task after completion; resolve an interrupted turn first.",
                    )
                request = InspectProgrammeRequest.model_validate(args["request"])
                if self._scope(tx, request) == self._scope(tx, workflow.request):
                    raise PreparationWorkflowError(
                        "request_unchanged",
                        "Scope is unchanged; use deliberate retry for a failed attempt.",
                    )
                if request.application_id != workflow.request.application_id:
                    raise PreparationWorkflowError(
                        "scope_conflict",
                        "Start a separate task to change saved application scope.",
                    )
            else:
                if workflow.phase not in {"failed", "interrupted", "researching"}:
                    raise PreparationWorkflowError(
                        "retry_not_allowed",
                        "Only a failed or interrupted research attempt can be retried.",
                    )
                if workflow.retry_count >= MAX_RESEARCH_RETRIES:
                    raise PreparationWorkflowError(
                        "retry_limit",
                        "Two additional attempts have been used; no dispatch occurred.",
                    )
                request = workflow.request
            if workflow.phase == "researching":
                # A previous process died after committing dispatch intent.
                updated = transition(workflow, "interrupted", last_error_code="interrupted")
                tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
                workflow = updated
            if operation == "retry" and self.staged():
                for stage in tx.stages(workflow).values():
                    if stage.status in {"running", "failed"}:
                        stage.status = "stopped"
                        stage.error_code = None
                        tx.put_stage(stage)
            workflow = self._prepare_control_dispatch(tx, workflow, request, operation)
        self._check_dispatch_scope(tx, workflow)
        if workflow.phase != "researching":
            workflow = self._update_for_dispatch(
                tx,
                workflow,
                workflow.request,
                workflow.expected_application_version,
                retries=workflow.retry_count,
            )
        tx.put_action(
            UUID(str(chat_id)), action_id, fingerprint, workflow.workflow_id, status="running"
        )
        _, dispatch_binding_revision = tx.binding(UUID(str(chat_id)))
    # No DB transaction is held during a provider call. KeyboardInterrupt or a
    # process death leaves intent durable and cannot silently dispatch twice.
    try:
        if self.staged():
            from study_abroad.application.preparation_graph import PreparationGraph

            result = PreparationGraph(
                self,
                workflow,
                dispatch_binding_revision,
                UUID(str(selected_application_id)) if selected_application_id is not None else None,
            ).run()
        else:
            result = self._prepare_programme(
                workflow.request,
                selected_application_id=UUID(str(selected_application_id))
                if selected_application_id is not None
                else None,
            )
    except PreparationWorkflowError as error:
        if error.code in {"workflow_conflict", "application_conflict"}:
            raise
        result = _failure(error.code, "Preparation failed.")
    except (ApplicationStorageError, OSError):
        result = _failure("application_storage_error", "Preparation storage failed.")
    try:
        return self._publish_result(
            chat_id, workflow, result, dispatch_binding_revision, action_id, fingerprint
        )
    except (ApplicationStorageError, OSError):
        # A failed transaction never replaces accepted content. If the commit
        # actually succeeded before response loss, reconcile it before failing.
        with self.repository.transaction(write=False) as tx:
            current = tx.load(UUID(str(chat_id)), workflow.workflow_id)
            action = tx.action(UUID(str(chat_id)), action_id, fingerprint)
            if action and action.status == "done":
                return self._show(tx, current)
        return self._publish_result(
            chat_id,
            workflow,
            _failure("application_storage_error", "Preparation storage failed."),
            dispatch_binding_revision,
            action_id,
            fingerprint,
        )
