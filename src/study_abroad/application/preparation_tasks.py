"""Shared preparation controls. Callers serialize actions with the chat session lock.

Research intent commits before dispatch. Unknown attempts never replay research;
only an explicit retry spends another persisted attempt. Domain commits are
independent of LangGraph checkpoints. No task operation implies consent to save.
"""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

from pydantic import ValidationError

from study_abroad.application import preparation
from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageError,
    DraftConflict,
    WorkflowConflict,
)
from study_abroad.application.ports import PreparationRepository
from study_abroad.application.preparation_contracts import (
    InspectProgrammeRequest,
    PreparationProvenance,
    intake_evidence_relation,
)
from study_abroad.application.preparation_inspection import (
    ResolvedPreparation,
    _failure,
    assemble_preparation_preview,
    prepare_programme,
    resolve_preparation,
)
from study_abroad.application.preparation_recovery import (
    allowed_actions,
    next_action,
    rule_for,
    safe_error,
)
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PendingQuestion,
    PreparationArtifact,
    PreparationControlRequest,
    PreparationWorkflow,
    PreparationWorkflowError,
    StartPreparationRequest,
    control_arguments_error,
    research_scope,
    transition,
)
from study_abroad.application.workflow import WorkflowService
from study_abroad.infrastructure.documents import LocalDocumentStore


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
        save_permission_check=None,
    ):
        self.repository = repository
        self.applications = applications
        self.source_mode = source_mode
        self.source_adapter = source_adapter
        self.inspection_service = inspection_service
        self.save_permission_check = save_permission_check
        self.saves = WorkflowService(
            applications=applications,
            workflow_repository=None,
            catalogue=None,
            source_adapter=source_adapter,
            inspection_service=inspection_service,
            document_store=LocalDocumentStore(applications.path.parent),
            submission_adapter=None,
        )

    def recover_interrupted(self, chat_id, *, recover_running=True):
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

    def summary(self, workflow, active_id=None, tx=None, *, recovery_allowed=False):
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
        return {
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

    def staged(self):
        from study_abroad.application.programme_inspection import LiveProgrammeInspectionService
        from study_abroad.infrastructure.sources.live_programme import LiveProgrammeResearch

        return isinstance(self.inspection_service, LiveProgrammeInspectionService) and isinstance(
            self.inspection_service.backend, LiveProgrammeResearch
        )

    def progress(self, tx, workflow, *, recovery_allowed=False):
        from study_abroad.application.preparation_stages import STAGES, PreparationProgress

        job = tx.active_job(workflow.workflow_id)

        def damaged_progress():
            return PreparationProgress(
                workflow_id=workflow.workflow_id,
                generation=workflow.request_revision,
                execution_state="failed",
                error_code="stage_artifact_unavailable",
                allowed_actions=allowed_actions(
                    workflow,
                    code="stage_artifact_unavailable",
                    busy=bool(job) or (workflow.phase == "researching" and not recovery_allowed),
                ),
            ).model_dump(mode="json")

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
                    stages["gather_sources"].payload["manifest"]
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
                != self.inspection_service.cache_namespace
                + ":"
                + self.inspection_service.backend.policy_identity()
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
        return PreparationProgress(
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
        ).model_dump(mode="json")

    def _can_revalidate_intake(self, tx, workflow, stages):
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
        policy = (
            self.inspection_service.cache_namespace
            + ":"
            + self.inspection_service.backend.policy_identity()
        )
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
                stages["resolve_target"].payload["resolved"]
            )
            manifest = SourceManifest.model_validate(stages["gather_sources"].payload["manifest"])
            candidate = ExtractedCandidate.model_validate(
                stages["extract_requirements"].payload["candidate"]
            )
            current = resolve_preparation(
                workflow.request, repository=SimpleNamespace(get=tx.application)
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
            self.inspection_service._validate(
                candidate.result,
                str(resolved.source_url),
                resolved.intake,
                self.inspection_service.clock(),
                require_fresh=True,
            )
            result = self.inspection_service._result(
                candidate.result, resolved.intake, reused=False
            )
            preview = assemble_preparation_preview(
                resolved, result.draft, PreparationProvenance.model_validate(result.provenance)
            )
            return preview.kind == "preview"
        except (ValidationError, ResearchFailure, ValueError, KeyError, TypeError):
            return False

    @staticmethod
    def _failure_details(workflow, progress=None):
        progress = progress or {}
        stored = workflow.last_failure
        code = progress.get("error_code") or workflow.last_error_code or "interrupted"
        error = safe_error(
            code,
            previous_evidence_available=stored.previous_evidence_available if stored else None,
            cached_evidence_stale=stored.cached_evidence_stale if stored else None,
        ).model_dump(mode="json")
        error["failed_stage"] = progress.get("current_stage")
        error["next_action"] = next_action(
            code,
            progress.get("allowed_actions", []),
            retry_count=workflow.retry_count,
            historical=workflow.artifact_ref is not None,
        )
        return error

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

    def select_application(self, chat_id, application_id, *, expected_binding_revision=None):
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
        chat_id,
        operation,
        arguments=None,
        *,
        action_id=None,
        expected_binding_revision=None,
        selected_application_id=None,
        workflow_selection_required=False,
        job_save=False,
    ):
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
                selected_application_id=selected_application_id,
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

    def _show(self, tx, workflow):
        active, binding_revision = tx.binding(workflow.chat_id)
        data = {
            "workflow": self.summary(
                workflow, active.workflow_id if active else None, tx, recovery_allowed=True
            ),
            "workflow_binding_revision": binding_revision,
        }
        if workflow.phase == "completed":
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
                if (
                    workflow.phase == "preview_ready"
                    and not data["workflow"]["artifact_is_historical"]
                ):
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
                error=self._failure_details(workflow, data["workflow"].get("progress")),
            )
        elif workflow.phase == "preview_ready":
            if data["workflow"]["artifact_is_historical"]:
                progress = data["workflow"]["progress"]
                progress["error_code"] = progress["error_code"] or "refresh_required"
                result.update(
                    kind="failure", ok=False, error=self._failure_details(workflow, progress)
                )
            else:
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
        job_save=False,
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
                                "Preserved work failed validation; "
                                "explicitly refresh if permitted.",
                            )
                        elif progress["error_code"] == "source_mode_conflict":
                            code, message = (
                                "source_mode_conflict",
                                "Restore this task's original source mode "
                                "before research or saving.",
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
            tx.put_action(chat_id, action_id, fingerprint, workflow.workflow_id, status="running")
            _, dispatch_binding_revision = tx.binding(chat_id)
        # No DB transaction is held during a provider call. KeyboardInterrupt or a
        # process death leaves intent durable and cannot silently dispatch twice.
        try:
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
                current = tx.load(chat_id, workflow.workflow_id)
                action = tx.action(chat_id, action_id, fingerprint)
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

    def _prepare_control_dispatch(self, tx, workflow, request, operation):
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

    def _check_dispatch_scope(self, tx, workflow):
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

    def _publish_result(
        self, chat_id, workflow, result, dispatch_binding_revision, action_id, fingerprint
    ):
        with self.repository.transaction() as tx:
            current = tx.load(chat_id, workflow.workflow_id)
            from study_abroad.application.research_ownership import background_owned

            owned = background_owned(tx, workflow.workflow_id)
            active, revision = tx.binding(chat_id)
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
            tx.action(chat_id, action_id, fingerprint).status = "done"
            return self._show(tx, updated)

    @staticmethod
    def _scope(tx, request):
        target = (
            tx.application(request.application_id).draft.target if request.application_id else None
        )
        return research_scope(request, target)

    @classmethod
    def _scope_key(cls, tx, request):
        return hashlib.sha256(json.dumps(cls._scope(tx, request)).encode()).hexdigest()

    def _update_for_dispatch(
        self, tx, workflow, request, version, *, retries, refresh=False, consume_equivalent=False
    ):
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
            request_revision=workflow.request_revision
            + int(refresh or request != workflow.request),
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

    @staticmethod
    def _answer(tx, workflow, args):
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
                if pending.clarification.fields == ["application_id"]:
                    raise PreparationWorkflowError(
                        "scope_conflict",
                        "The source identity conflicts with the saved target. "
                        "Choose 'separate inspection' or verify/correct "
                        "the saved target explicitly.",
                    )
                # Conflicting supplied fields are removed; B1 reloads saved scope.
                request.update(source_url=None, intake=None, allow_provisional=False)
            elif answer.casefold() == "separate inspection":
                if pending.clarification.fields == ["application_id"]:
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
        try:
            return InspectProgrammeRequest.model_validate(request)
        except ValidationError:
            raise PreparationWorkflowError(
                "invalid_answer",
                "Supply a year, named intake or admissions round, or choose 'undecided'.",
            ) from None

    def _save(self, tx, workflow, chat_id, action_id, fingerprint):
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
