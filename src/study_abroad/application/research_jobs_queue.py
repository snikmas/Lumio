"""Queue operations behind the ResearchJobs interface."""

from __future__ import annotations

from typing import TYPE_CHECKING, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import JsonValue, TypeAdapter, ValidationError
from sqlalchemy import select

from study_abroad.application.errors import ApplicationNotFound, ApplicationStorageError
from study_abroad.application.operation_result import OperationResult
from study_abroad.application.preparation_contracts import InspectProgrammeRequest
from study_abroad.application.preparation_recovery import safe_error
from study_abroad.application.preparation_tasks import failure
from study_abroad.application.preparation_workflows import (
    PreparationWorkflow,
    PreparationWorkflowError,
    transition,
)
from study_abroad.application.research_job_policy import (
    ACTIVE,
    ResearchConfiguration,
    ResearchJob,
    now,
)
from study_abroad.application.research_job_views import ResearchJobData
from study_abroad.domain.json_data import JsonObject
from study_abroad.domain.models import SourceMode
from study_abroad.infrastructure.persistence.models import ResearchJobRow
from study_abroad.infrastructure.persistence.preparation_workflows import PreparationTransaction
from study_abroad.infrastructure.providers.routes import SUBSCRIPTION_ROUTES

if TYPE_CHECKING:
    from study_abroad.application import research_jobs as _module


def perform(
    self: _module.ResearchJobs,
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
    """Validated reusable controls. No operation here dispatches external research."""
    try:
        if operation not in {"enqueue", "list", "show", "cancel", "retry"}:
            raise PreparationWorkflowError("invalid_operation", "Unknown research job control.")
        if (
            (
                operation != "enqueue"
                and any(value is not None for value in (request, workflow_id, workflow_revision))
            )
            or (operation == "enqueue" and job_id is not None)
            or (operation in {"list", "show"} and action_id is not None)
            or (operation == "list" and job_id is not None)
        ):
            raise ValueError("Unexpected control arguments")
        chat = UUID(str(chat_id)) if chat_id is not None else None
        if operation == "enqueue" and chat is None:
            raise ValueError("Origin chat ID required")
        if not self.repository.exists and operation == "list":
            return {"ok": True, "data": {"jobs": [], "limit": 50, "has_more": False}}
        if operation == "enqueue":
            if self.configuration is None:
                raise PreparationWorkflowError(
                    "configuration_required", "Supply an explicit research configuration."
                )
            ResearchConfiguration.model_validate(
                self.configuration.model_dump()
                if isinstance(self.configuration, ResearchConfiguration)
                else self.configuration
            )
            if request is not None:
                request = InspectProgrammeRequest.model_validate(request).model_dump(mode="json")
            if workflow_id is not None:
                if (
                    request is not None
                    or type(workflow_revision) is not int
                    or workflow_revision < 1
                ):
                    raise ValueError("Exact workflow identity required")
            elif request is None or workflow_revision is not None:
                raise ValueError("Inspection request required")
        with self.repository.transaction(write=operation not in {"list", "show"}) as tx:
            if operation == "list":
                query = select(ResearchJobRow).order_by(
                    ResearchJobRow.payload["created_at"].as_string().desc(),
                    ResearchJobRow.job_id.desc(),
                )
                if chat:
                    query = query.where(ResearchJobRow.chat_id == chat)
                rows = tx.session.scalars(query.limit(51)).all()
                return {
                    "ok": True,
                    "data": {
                        "jobs": [
                            self._status(tx, self._load(tx, r.job_id))["data"] for r in rows[:50]
                        ],
                        "limit": 50,
                        "has_more": len(rows) > 50,
                    },
                }
            if operation == "enqueue":
                assert chat is not None
                return self._enqueue(
                    tx,
                    chat,
                    action_id,
                    request,
                    workflow_id,
                    workflow_revision,
                    expected_binding_revision=expected_binding_revision,
                    expected_application_version=expected_application_version,
                    opportunity_id=UUID(str(opportunity_id))
                    if opportunity_id is not None
                    else None,
                )
            if job_id is None:
                raise ValueError("Job ID required")
            job = self._load(tx, job_id, chat)
            if operation == "show":
                return self._status(tx, job)
            payload: list[JsonValue] = [operation, str(job.job_id)]
            if expected_attempt is not None:
                payload.append(expected_attempt)
            replay = self._action(tx, job.chat_id, action_id, payload)
            if replay:
                return self._status(tx, replay)
            self._check_attempt(job, expected_attempt)
            if operation == "cancel":
                if job.state in ACTIVE:
                    self._interrupt(tx, job, "cancelled", "stopped")
            else:
                self._retry(tx, job)
            self._action(tx, job.chat_id, action_id, payload, job)
            return self._status(tx, job)
    except PreparationWorkflowError as error:
        return failure(error.code, str(error))
    except (ValidationError, ValueError, TypeError, KeyError):
        return failure("invalid_arguments", "Arguments or stored job data failed validation.")
    except ApplicationNotFound:
        return failure("application_not_found", "The saved application was not found.")
    except (ApplicationStorageError, OSError):
        return failure(
            "job_storage_error", "Job storage could not be accessed; no success confirmed."
        )


def _enqueue(
    self: _module.ResearchJobs,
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
    if self.configuration is None:
        raise PreparationWorkflowError(
            "configuration_required", "Supply an explicit research configuration."
        )
    configuration = ResearchConfiguration.model_validate(
        self.configuration.model_dump()
        if isinstance(self.configuration, ResearchConfiguration)
        else self.configuration
    )
    parsed = InspectProgrammeRequest.model_validate(request) if request is not None else None
    if parsed and parsed.source_url:
        url = urlsplit(str(parsed.source_url))
        if url.username or url.password:
            raise PreparationWorkflowError(
                "invalid_arguments", "Source URLs cannot contain credentials."
            )
    payload: list[JsonValue] = [
        "enqueue",
        parsed.model_dump(mode="json") if parsed else None,
        str(workflow_id) if workflow_id else None,
        workflow_revision,
        configuration.model_dump(mode="json"),
    ]
    if any(
        value is not None
        for value in (expected_binding_revision, expected_application_version, opportunity_id)
    ):
        payload.append(
            [
                expected_binding_revision,
                expected_application_version,
                str(opportunity_id) if opportunity_id else None,
            ]
        )
    opportunity = UUID(str(opportunity_id)) if opportunity_id is not None else None
    replay = self._action(tx, chat, action_id, payload)
    if replay:
        return self._status(tx, replay)
    if expected_binding_revision is not None:
        _, binding = tx.binding(chat)
        if binding != expected_binding_revision:
            raise PreparationWorkflowError(
                "active_workflow_conflict", "Active task changed; reload before enqueueing."
            )
    if workflow_id:
        workflow = tx.load(chat, UUID(str(workflow_id)))
        active = tx.active_job(workflow.workflow_id)
        if active:
            job = self._load(tx, active.job_id)
            if job.configuration != configuration or (parsed and parsed != workflow.request):
                raise PreparationWorkflowError(
                    "job_conflict", "A different job already owns this task."
                )
            self._action(tx, chat, action_id, payload, job)
            return self._status(tx, job)
        if parsed is not None or workflow.workflow_revision != workflow_revision:
            raise PreparationWorkflowError(
                "workflow_conflict", "Reload the exact task revision before enqueueing."
            )
        if workflow.phase != "started":
            raise PreparationWorkflowError(
                "retry_required", "Use explicit job retry or a new task after research."
            )
    else:
        if parsed is None:
            raise ValueError("Request required")
        version = tx.application(parsed.application_id).version if parsed.application_id else None
        if expected_application_version is not None and version != expected_application_version:
            raise PreparationWorkflowError(
                "application_conflict", "Saved application changed before enqueueing."
            )
        if parsed.source_url and parsed.application_id is None:
            # Distinct browser actions can arrive before the first queued job is displayed.
            active_ids = select(ResearchJobRow.job_id).where(
                ResearchJobRow.chat_id == chat,
                ResearchJobRow.state.in_(("queued", "running")),
            )
            for pending_id in tx.session.scalars(active_ids):
                pending = self._load(tx, pending_id, chat)
                if (
                    pending.request == parsed
                    and pending.configuration == configuration
                    and pending.opportunity_id == opportunity
                ):
                    self._permission(pending)
                    self._action(tx, chat, action_id, payload, pending)
                    return self._status(tx, pending)
        workflow = PreparationWorkflow(
            workflow_id=self._new_id(),
            chat_id=chat,
            request=parsed,
            source_mode=SourceMode.FIXTURE
            if configuration.provider == "fixture"
            else SourceMode.LIVE,
            expected_application_version=version,
        )
        tx.put_workflow(workflow, expected_revision=None)
        _, revision = tx.binding(chat)
        tx.activate(chat, workflow.workflow_id, revision)
    assert action_id is not None
    job = ResearchJob(
        job_id=self._new_id(),
        chat_id=chat,
        workflow_id=workflow.workflow_id,
        workflow_revision=workflow.workflow_revision,
        request_revision=workflow.request_revision,
        request=workflow.request,
        configuration=configuration,
        action_key=action_id,
        opportunity_id=opportunity,
    )
    info = self._session(chat)
    if info:
        job.session_route, job.session_policy = info["route"], info["policy"]
        expected_route = {
            "fixture": "fixture",
            "deepseek": "deepseek:deepseek-flash:high",
            **{provider: route for route, provider in SUBSCRIPTION_ROUTES.items()},
        }[configuration.provider]
        if info["route"] != expected_route:
            raise PreparationWorkflowError(
                "session_mode_mismatch", "Job provider must match its origin chat."
            )
        if configuration.provider == "fixture" and (
            info["policy"].get("source_fingerprint")
            != configuration.policy.removeprefix("fixture:")
        ):
            raise PreparationWorkflowError(
                "session_mode_mismatch", "Job fixtures must match the origin chat."
            )
        if configuration.provider != "fixture" and (
            sorted(TypeAdapter(list[str]).validate_python(info["policy"].get("source_hosts", [])))
            != configuration.source_hosts
            or info["policy"].get("search_provider", "none") != configuration.search_provider
        ):
            raise PreparationWorkflowError(
                "session_mode_mismatch", "Job source policy must match its origin chat."
            )
    self._permission(job)
    self._put(tx, job)
    self._action(tx, chat, action_id, payload, job)
    return self._status(tx, job)


def _interrupt(
    self: _module.ResearchJobs,
    tx: PreparationTransaction,
    job: ResearchJob,
    state: Literal["failed", "interrupted", "cancelled"],
    code: str,
) -> None:
    workflow = tx.load(job.chat_id, job.workflow_id)
    if (
        workflow.phase in {"preview_ready", "awaiting_clarification"}
        and workflow.workflow_revision == job.workflow_revision + 1
    ):
        # A committed result wins over a cancellation received after publication.
        try:
            self._finish(tx, job)
            return
        except PreparationWorkflowError as error:
            state, code = "failed", safe_error(error.code).code
    if workflow.phase == "researching" and workflow.workflow_revision == job.workflow_revision:
        updated = transition(workflow, "interrupted", last_error_code=code)
        tx.put_workflow(updated, expected_revision=workflow.workflow_revision)
        job.workflow_revision = updated.workflow_revision
    job.state, job.error_code = state, code
    job.dispatch_prepared = False
    job.owner_token, job.finished_at = None, now()
    self._put(tx, job)


def _check_attempt(job: ResearchJob, expected: int | None) -> None:
    if expected is not None and (type(expected) is not int or expected != job.attempts):
        raise PreparationWorkflowError(
            "job_attempt_conflict", "This job has a newer attempt; reload before acting."
        )
