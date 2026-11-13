"""Shared preparation controls. Callers serialize actions with the chat session lock.

Research intent commits before dispatch. Unknown attempts never replay research;
only an explicit retry spends another persisted attempt. Domain commits are
independent of LangGraph checkpoints. No task operation implies consent to save.
"""

import hashlib
import json
from uuid import UUID, uuid4

from pydantic import ValidationError

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    DraftConflict,
    WorkflowConflict,
)
from study_abroad.application.ports import PreparationRepository
from study_abroad.application.preparation_contracts import InspectProgrammeRequest
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    RETRYABLE_ERRORS,
    PendingQuestion,
    PreparationArtifact,
    PreparationControlRequest,
    PreparationWorkflow,
    PreparationWorkflowError,
    StartPreparationRequest,
    research_scope,
    transition,
)
from study_abroad.application.workflow import WorkflowService


def failure(code, message):
    return {"ok": False, "error": {"code": code, "message": message}}


class PreparationTasks:
    def __init__(
        self,
        *,
        repository: PreparationRepository,
        applications,
        source_mode,
        source_adapter=None,
        inspection_service=None,
    ):
        self.repository = repository
        self.applications = applications
        self.source_mode = source_mode
        self.source_adapter = source_adapter
        self.inspection_service = inspection_service
        self.saves = WorkflowService(
            applications=applications,
            workflow_repository=None,
            catalogue=None,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
            document_store=None,
            submission_adapter=None,
        )

    def recover_interrupted(self, chat_id, *, recover_running=True):
        """Only call while holding the chat lock, before dispatch or explicit controls."""
        if not self.repository.exists:
            return
        with self.repository.transaction() as tx:
            # Recovery covers every task, including one made inactive by a committed switch.
            for workflow in tx.workflows(UUID(str(chat_id)), limit=None):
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

    def summary(self, workflow, active_id=None, tx=None, *, recovery_allowed=False):
        progress = self.progress(tx, workflow, recovery_allowed=recovery_allowed) if tx else None
        if progress and workflow.workflow_id != active_id:
            progress["allowed_actions"] = ["show", "activate"]
        return {
            **workflow.model_dump(mode="json"),
            "active": workflow.workflow_id == active_id,
            "saved": workflow.result_application_id is not None,
            "label": workflow.label
            or str(workflow.request.source_url or "Programme URL undecided"),
            "retry_limit": MAX_RESEARCH_RETRIES,
            **({"progress": progress} if progress else {}),
            "artifact_is_historical": workflow.artifact_ref is not None
            and workflow.phase not in {"preview_ready", "completed"},
        }

    def staged(self):
        from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
        from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

        return isinstance(self.inspection_service, LiveProgrammeInspectionService) and isinstance(
            self.inspection_service.backend, LiveProgrammeResearch
        )

    def progress(self, tx, workflow, *, recovery_allowed=False):
        from study_abroad.application.preparation_stages import STAGES, PreparationProgress

        try:
            stages = tx.stages(workflow)
        except PreparationWorkflowError:
            return PreparationProgress(
                workflow_id=workflow.workflow_id,
                generation=workflow.request_revision,
                execution_state="failed",
                error_code="stage_artifact_unavailable",
                allowed_actions=["show"] if workflow.phase == "completed" else ["show", "refresh"],
            ).model_dump(mode="json")
        committed = [name for name in STAGES if name in stages and stages[name].status == "done"]
        unfinished = [name for name in STAGES if name in stages and stages[name].status != "done"]
        current = (
            unfinished[0]
            if unfinished
            else (STAGES[len(committed)] if len(committed) < len(STAGES) else STAGES[-1])
        )
        state = (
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
        abandoned = workflow.phase == "researching" and recovery_allowed
        if abandoned:
            state = "interrupted"
        actions = ["show"]
        if workflow.phase == "preview_ready":
            actions.append("save")
        if (
            stages
            and not unfinished
            and (
                abandoned
                or (
                    workflow.phase in {"failed", "interrupted"}
                    and workflow.last_error_code in {"interrupted", "stopped"}
                )
            )
        ):
            actions.append("continue")
        if (
            (workflow.phase in {"failed", "interrupted"} or abandoned)
            and (workflow.last_error_code in RETRYABLE_ERRORS or abandoned)
            and workflow.retry_count < MAX_RESEARCH_RETRIES
        ):
            actions.append("retry")
        if workflow.phase not in {"completed", "researching"} or abandoned:
            actions.append("refresh")
        manifest = None
        stale = False
        if "gather_sources" in committed:
            from study_abroad.infrastructure.sources.live_programme import SourceManifest

            manifest = SourceManifest.model_validate(stages["gather_sources"].payload["manifest"])
            if self.inspection_service is not None:
                from datetime import timedelta

                stale = any(
                    not timedelta(0)
                    <= self.inspection_service.clock() - p.checked_at
                    <= self.inspection_service.max_age
                    for p in manifest.pages
                )
        if stale:
            actions = [a for a in actions if a not in {"continue", "retry", "save"}]
        return PreparationProgress(
            workflow_id=workflow.workflow_id,
            generation=workflow.request_revision,
            current_stage=current if stages else None,
            last_committed_stage=committed[-1] if committed else None,
            execution_state=state,
            error_code="interrupted" if abandoned else workflow.last_error_code,
            artifact_refs={name: stages[name].artifact_id for name in committed},
            allowed_actions=actions,
            source_pages=len(manifest.pages) if manifest else 0,
            checked_at=min(p.checked_at for p in manifest.pages).isoformat() if manifest else None,
            stale=stale,
        ).model_dump(mode="json")

    def context(self, chat_id, *, recovery_allowed=False):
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

    def perform(
        self,
        chat_id,
        operation,
        arguments=None,
        *,
        action_id=None,
        expected_binding_revision=None,
        selected_application_id=None,
    ):
        """Return safe results for both terminal controls and host-executed tools."""
        try:
            if arguments is not None and not isinstance(arguments, dict):
                raise PreparationWorkflowError(
                    "invalid_arguments", "Control arguments must be an object."
                )
            return self._perform(
                UUID(str(chat_id)),
                operation,
                arguments or {},
                action_id=action_id or str(uuid4()),
                expected_binding_revision=expected_binding_revision,
                selected_application_id=selected_application_id,
            )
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

    def _show(self, tx, workflow):
        active, binding_revision = tx.binding(workflow.chat_id)
        data = {
            "workflow": self.summary(
                workflow, active.workflow_id if active else None, tx, recovery_allowed=True
            ),
            "workflow_binding_revision": binding_revision,
        }
        if workflow.phase == "completed":
            data["application"] = tx.application(workflow.result_application_id).model_dump(
                mode="json"
            )
            data["application_id"] = str(workflow.result_application_id)
            data["saved"] = True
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
                if workflow.phase == "preview_ready":
                    data.update(artifact.preview.model_dump(mode="json"))
                else:
                    data["historical_preview"] = artifact.preview.model_dump(mode="json")
        if workflow.pending_clarification:
            data.update(workflow.pending_clarification.clarification.model_dump(mode="json"))
        result = {"ok": True, "data": data}
        if workflow.phase == "awaiting_clarification":
            result.update(
                kind="clarification",
                ok=False,
                error={
                    "code": "clarification_required",
                    "message": workflow.pending_clarification.clarification.question,
                },
            )
        elif workflow.phase in {"failed", "interrupted", "researching"}:
            result.update(
                kind="failure",
                ok=False,
                error={
                    "code": workflow.last_error_code or "interrupted",
                    "message": "No preview. Show the task and retry deliberately if permitted.",
                },
            )
        elif workflow.phase == "preview_ready":
            result["kind"] = "preview"
        return result

    @staticmethod
    def _check_binding(tx, chat_id, expected):
        active, revision = tx.binding(chat_id)
        if expected is not None and expected != revision:
            raise PreparationWorkflowError(
                "active_workflow_conflict", "Active task changed; reload before acting."
            )
        return active, revision

    def _resolve(self, tx, chat_id, selector):
        try:
            identifier = UUID(str(selector))
        except ValueError:
            if not isinstance(selector, str) or not selector.strip():
                raise PreparationWorkflowError(
                    "workflow_required", "Supply a task ID or unambiguous label."
                ) from None
            candidates = [
                w
                for w in tx.workflows(chat_id, limit=None)
                if selector.casefold()
                in (self.summary(w)["label"] + " " + str(w.request.source_url or "")).casefold()
            ]
            if len(candidates) != 1:
                raise PreparationWorkflowError(
                    "ambiguous_workflow" if candidates else "workflow_not_found",
                    "List tasks and select an exact task ID; the label is ambiguous or missing.",
                ) from None
            return candidates[0]
        return tx.load(chat_id, identifier)

    def _perform(
        self,
        chat_id,
        operation,
        args,
        *,
        action_id,
        expected_binding_revision,
        selected_application_id,
    ):
        if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
            raise PreparationWorkflowError(
                "invalid_action", "A bounded stable action ID is required."
            )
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
            json.dumps(
                [operation, args], sort_keys=True, default=str, separators=(",", ":")
            ).encode()
        ).hexdigest()
        with self.repository.transaction(write=operation not in {"list", "show"}) as tx:
            if operation == "list":
                active, _ = tx.binding(chat_id)
                workflows = tx.workflows(chat_id)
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
                    self._resolve(tx, chat_id, args["selector"])
                    if args.get("selector")
                    else tx.binding(chat_id)[0]
                )
                if workflow is None:
                    raise PreparationWorkflowError(
                        "workflow_required", "Inspect a programme in this chat first."
                    )
                return self._show(tx, workflow)
            action = tx.action(chat_id, action_id, fingerprint)
            if action is not None:
                workflow = tx.load(chat_id, action.workflow_id)
                if action.status == "running":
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
                    chat_id=chat_id,
                    request=request,
                    label=args.get("label"),
                    source_mode=self.source_mode,
                    expected_application_version=expected_version,
                )
                tx.put_workflow(workflow, expected_revision=None)
                tx.activate(chat_id, workflow.workflow_id, binding_revision)
            elif operation == "activate":
                workflow = self._resolve(tx, chat_id, args["selector"])
                tx.activate(chat_id, workflow.workflow_id, binding_revision)
                tx.put_action(chat_id, action_id, fingerprint, workflow.workflow_id)
                return self._show(tx, workflow)
            else:
                if active is None:
                    raise PreparationWorkflowError(
                        "workflow_required", "Inspect a programme in this chat first."
                    )
                workflow = active
                # Every delayed answer/save/retry carries the exact intended task revision.
                if str(workflow.workflow_id) != str(args.get("workflow_id")) or (
                    workflow.workflow_revision != args.get("workflow_revision")
                ):
                    raise PreparationWorkflowError(
                        "workflow_conflict", "Task or question changed; reload before acting."
                    )
                if operation == "save":
                    return self._save(tx, workflow, chat_id, action_id, fingerprint)
                if operation == "answer":
                    request = self._answer(workflow, args)
                elif operation == "continue":
                    stages = tx.stages(workflow)
                    if workflow.phase in {"preview_ready", "completed", "awaiting_clarification"}:
                        return self._show(tx, workflow)
                    if (
                        not self.staged()
                        or not stages
                        or any(a.status != "done" for a in stages.values())
                    ):
                        raise PreparationWorkflowError(
                            "retry_required",
                            "An uncommitted or unknown operation needs an explicit retry.",
                        )
                    if workflow.phase != "researching" and workflow.last_error_code not in {
                        "interrupted",
                        "stopped",
                    }:
                        raise PreparationWorkflowError(
                            "continue_not_allowed",
                            "Correct this error or explicitly refresh before continuing.",
                        )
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
                    if (
                        workflow.phase != "researching"
                        and workflow.last_error_code not in RETRYABLE_ERRORS
                    ):
                        raise PreparationWorkflowError(
                            "retry_not_allowed",
                            "Resolve this error explicitly; it is not retryable.",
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
                request_changed = self._scope(tx, request) != self._scope(tx, workflow.request)
                version = workflow.expected_application_version if request.application_id else None
                workflow = self._update_for_dispatch(
                    tx,
                    workflow,
                    request,
                    version,
                    refresh=operation == "refresh",
                    retries=(
                        workflow.retry_count + 1
                        if operation == "retry"
                        else 0
                        if request_changed
                        else workflow.retry_count
                    ),
                )
            if workflow.request.application_id:
                current = tx.application(workflow.request.application_id)
                if current.version != workflow.expected_application_version:
                    raise PreparationWorkflowError(
                        "application_conflict",
                        (
                            "The saved application changed; start an explicit recheck against the "
                            "current record."
                        ),
                    )
            if workflow.phase != "researching":
                workflow = self._update_for_dispatch(
                    tx,
                    workflow,
                    workflow.request,
                    workflow.expected_application_version,
                    retries=workflow.retry_count,
                )
            tx.put_action(chat_id, action_id, fingerprint, workflow.workflow_id, status="running")
            _, dispatch_binding_revision = tx.binding(chat_id)
        # No DB transaction is held during a provider call. KeyboardInterrupt or a
        # process death leaves intent durable and cannot silently dispatch twice.
        if self.staged():
            from study_abroad.application.preparation_graph import PreparationGraph

            result = PreparationGraph(
                self, workflow, dispatch_binding_revision, selected_application_id
            ).run()
        else:
            result = prepare_programme(
                workflow.request,
                repository=self.applications,
                source_adapter=self.source_adapter,
                inspection_service=self.inspection_service,
                selected_application_id=selected_application_id,
            )
        with self.repository.transaction() as tx:
            current = tx.load(chat_id, workflow.workflow_id)
            active, revision = tx.binding(chat_id)
            if (
                current.workflow_revision != workflow.workflow_revision
                or revision != dispatch_binding_revision
                or active.workflow_id != workflow.workflow_id
            ):
                raise PreparationWorkflowError(
                    "workflow_conflict",
                    "The task changed during research; no current preview was replaced.",
                )
            if result.kind == "preview":
                if result.data.provenance.mode != workflow.source_mode:
                    raise PreparationWorkflowError(
                        "source_mode_conflict", "Research used an unexpected source mode."
                    )
                artifact = PreparationArtifact(
                    artifact_id=uuid4(),
                    workflow_id=workflow.workflow_id,
                    chat_id=chat_id,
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
                )
            else:
                updated = transition(
                    workflow,
                    "failed",
                    last_error_code=result.error.code,
                    pending_clarification=None,
                )
            tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
            tx.action(chat_id, action_id, fingerprint).status = "done"
            return self._show(tx, updated)

    @staticmethod
    def _scope(tx, request):
        target = (
            tx.application(request.application_id).draft.target if request.application_id else None
        )
        return research_scope(request, target)

    def _update_for_dispatch(self, tx, workflow, request, version, *, retries, refresh=False):
        updated = transition(
            workflow,
            "researching",
            request=request,
            request_revision=workflow.request_revision
            + int(refresh or self._scope(tx, request) != self._scope(tx, workflow.request)),
            expected_application_version=version,
            pending_clarification=None,
            retry_count=retries,
            last_error_code=None,
        )
        tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
        return updated

    @staticmethod
    def _answer(workflow, args):
        pending = workflow.pending_clarification
        if pending is None or args.get("question_revision") != pending.question_revision:
            raise PreparationWorkflowError(
                "question_conflict", "The question changed; show the active task before answering."
            )
        answer = args["answer"].strip()
        if not 1 <= len(answer) <= 2000:
            raise PreparationWorkflowError(
                "invalid_answer", "Supply a bounded clarification answer."
            )
        request = workflow.request.model_dump(mode="json")
        if pending.clarification.reason == "scope_conflict":
            if answer.casefold() == "recheck saved scope":
                # Conflicting supplied fields are removed; B1 reloads saved scope.
                request.update(source_url=None, intake=None, allow_provisional=False)
            elif answer.casefold() == "separate inspection":
                request["application_id"] = None
            else:
                raise PreparationWorkflowError(
                    "clarification_required",
                    "Choose 'recheck saved scope' or 'separate inspection'.",
                )
        elif pending.clarification.fields == ["intake"]:
            if answer.casefold() in {"not sure", "unsure", "i don't know"}:
                request.update(intake=None, allow_provisional=True)
            else:
                request.update(intake=answer, allow_provisional=False)
        elif "source_url" in pending.clarification.fields and answer.startswith(
            ("https://", "http://")
        ):
            request["source_url"] = answer
        else:
            raise PreparationWorkflowError(
                "clarification_required",
                "Use revise with the explicit URL and intake to answer multiple missing fields.",
            )
        return InspectProgrammeRequest.model_validate(request)

    def _save(self, tx, workflow, chat_id, action_id, fingerprint):
        if workflow.phase == "completed":
            return self._show(tx, workflow)
        if workflow.phase != "preview_ready":
            raise PreparationWorkflowError(
                "preview_required",
                "Inspect a programme and resolve its current question or error before saving.",
            )
        if tx.stages(workflow) and self.progress(tx, workflow)["stale"]:
            raise PreparationWorkflowError(
                "refresh_required", "The source snapshot is old; explicitly refresh before saving."
            )
        artifact = tx.artifact(workflow)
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
            tx.save_preparation(state, workflow.expected_application_version, draft)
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
                application_id = saved.application_id
            else:
                application_id = saved
        updated = transition(workflow, "completed", result_application_id=application_id)
        tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
        tx.put_action(chat_id, action_id, fingerprint, workflow.workflow_id)
        return self._show(tx, updated)
