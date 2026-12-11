"""Dispatch operations behind the PreparationTasks interface."""

from __future__ import annotations

import hashlib
import json
from typing import TYPE_CHECKING

from pydantic import TypeAdapter, ValidationError

from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
)
from study_abroad.application.preparation_inspection import ResolvedPreparation, resolve_preparation
from study_abroad.application.preparation_recovery import rule_for
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PreparationWorkflow,
    PreparationWorkflowError,
    research_scope,
    transition,
)
from study_abroad.domain.json_data import JsonObject
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction

if TYPE_CHECKING:
    from study_abroad.application import preparation_tasks as _module


def _prepare_control_dispatch(
    self: _module.PreparationTasks,
    tx: PreparationTransaction,
    workflow: PreparationWorkflow,
    request: InspectProgrammeRequest,
    operation: str,
) -> PreparationWorkflow:
    """Prepare versioned control intent in the caller's transaction, without dispatch."""
    version = workflow.expected_application_version if request.application_id else None
    return self._update_for_dispatch(
        tx,
        workflow,
        request,
        version,
        refresh=operation == "refresh",
        consume_equivalent=operation in {"answer", "revise"},
        retries=(
            0
            if operation == "refresh" and workflow.phase == "preview_ready"
            else workflow.retry_count + int(operation in {"retry", "refresh"})
        ),
    )


def _check_dispatch_scope(
    self: _module.PreparationTasks, tx: PreparationTransaction, workflow: PreparationWorkflow
) -> None:
    if workflow.source_mode != self.source_mode:
        raise PreparationWorkflowError(
            "source_mode_conflict", "Restore this task's original source mode before research."
        )
    if workflow.request.application_id:
        current = tx.application(workflow.request.application_id)
        if current.version != workflow.expected_application_version:
            raise PreparationWorkflowError(
                "application_conflict",
                "The saved application changed; start an explicit "
                "recheck against the current record.",
            )


def _scope(
    tx: PreparationTransaction, request: InspectProgrammeRequest
) -> tuple[str | None, str | None]:
    target = tx.application(request.application_id).draft.target if request.application_id else None
    return research_scope(request, target)


def _scope_key(
    cls: type[_module.PreparationTasks],
    tx: PreparationTransaction,
    request: InspectProgrammeRequest,
) -> str:
    return hashlib.sha256(json.dumps(cls._scope(tx, request)).encode()).hexdigest()


def _update_for_dispatch(
    self: _module.PreparationTasks,
    tx: PreparationTransaction,
    workflow: PreparationWorkflow,
    request: InspectProgrammeRequest,
    version: int | None,
    *,
    retries: int,
    refresh: bool = False,
    consume_equivalent: bool = False,
) -> PreparationWorkflow:
    resolved = resolve_preparation(request, repository=self.applications)
    old_scope = workflow.attempt_scope or self._scope_key(tx, workflow.request)
    attempt_scope = old_scope
    started = workflow.attempt_started
    if started is None:
        # Legacy records have no cycle marker. Failed/running/preview work and
        # post-research identity questions may already have dispatched.
        started = (
            workflow.phase not in {"started", "awaiting_clarification"}
            or workflow.retry_count > 0
            or bool(
                workflow.pending_clarification
                and workflow.pending_clarification.clarification.fields == ["application_id"]
            )
        )
    prior_failure = workflow.last_failure
    if isinstance(resolved, ResolvedPreparation):
        attempt_scope = self._scope_key(tx, request)
        if old_scope != attempt_scope:
            retries = 0
            prior_failure = None
        elif consume_equivalent and started:
            if prior_failure and not (
                rule_for(prior_failure.code).retry or rule_for(prior_failure.code).refresh
            ):
                raise PreparationWorkflowError(
                    "retry_not_allowed",
                    "Correct the research failure before requesting this scope again.",
                )
            if workflow.retry_count >= MAX_RESEARCH_RETRIES:
                raise PreparationWorkflowError(
                    "retry_limit",
                    "Two additional attempts have been used; no dispatch occurred.",
                )
            retries = workflow.retry_count + 1
        started = True
    updated = transition(
        workflow,
        "researching",
        request=request,
        request_revision=workflow.request_revision + int(refresh or request != workflow.request),
        expected_application_version=version,
        pending_clarification=None,
        retry_count=retries,
        attempt_scope=attempt_scope,
        attempt_started=started,
        last_error_code=None,
        last_failure=prior_failure,
    )
    tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
    return updated


def _answer(
    tx: PreparationTransaction, workflow: PreparationWorkflow, args: JsonObject
) -> InspectProgrammeRequest:
    pending = workflow.pending_clarification
    if pending is None or args.get("question_revision") != pending.question_revision:
        raise PreparationWorkflowError(
            "question_conflict", "The question changed; show the active task before answering."
        )
    answer = TypeAdapter(str).validate_python(args["answer"]).strip()
    if not 1 <= len(answer) <= 2000:
        raise PreparationWorkflowError("invalid_answer", "Supply a bounded clarification answer.")
    request = workflow.request.model_dump(mode="json")
    if pending.clarification.reason == "scope_conflict":
        if answer.casefold() == "recheck saved scope":
            if pending.clarification.fields == ["application_id"]:
                raise PreparationWorkflowError(
                    "scope_conflict",
                    "The source identity conflicts with the saved target. "
                    "Choose 'separate inspection' or verify/correct "
                    "the saved target explicitly.",
                )
            # Conflicting supplied fields are removed; B1 reloads saved scope.
            request.update({"source_url": None, "intake": None, "allow_provisional": False})
        elif answer.casefold() == "separate inspection":
            if pending.clarification.fields == ["application_id"]:
                assert workflow.request.application_id is not None
                target = tx.application(workflow.request.application_id).draft.target
                request["source_url"] = request["source_url"] or str(target.candidate_url)
                request["intake"] = request["intake"] or target.intake
            request["application_id"] = None
        else:
            raise PreparationWorkflowError(
                "clarification_required",
                "Choose 'recheck saved scope' or 'separate inspection'.",
            )
    elif pending.clarification.fields == ["intake"]:
        if answer.casefold() in {
            "not sure",
            "unsure",
            "i don't know",
            "undecided",
            "not decided",
        }:
            request.update({"intake": None, "allow_provisional": True})
        else:
            request.update({"intake": answer, "allow_provisional": False})
    elif "source_url" in pending.clarification.fields and answer.startswith(
        ("https://", "http://")
    ):
        request["source_url"] = answer
    else:
        raise PreparationWorkflowError(
            "clarification_required",
            "Use revise with the explicit URL and intake to answer multiple missing fields.",
        )
    try:
        return InspectProgrammeRequest.model_validate(request)
    except ValidationError:
        raise PreparationWorkflowError(
            "invalid_answer",
            "Supply a year, named intake or admissions round, or choose 'undecided'.",
        ) from None
