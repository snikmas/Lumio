"""Durable local research controls. Enqueue commits intent without dispatching work.

The workspace flock has no lease expiry: sleep never transfers ownership. Only
its exclusive holder reconciles abandoned running jobs. Unknown work requires a
bounded, explicit retry; committed stage and preview records remain authoritative.
"""

import fcntl
import hashlib
import json
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from pydantic import Field, ValidationError, model_validator
from sqlalchemy import select

from study_abroad.application.errors import (
    ApplicationNotFound,
    ApplicationStorageBusy,
    ApplicationStorageError,
    SourceNotFound,
    WorkflowConflict,
)
from study_abroad.application.manual_source_review_eligibility import (
    manual_review_available,
    manual_review_candidate,
    manual_review_edit_block,
)
from study_abroad.application.preparation_contracts import ContractModel, InspectProgrammeRequest
from study_abroad.application.preparation_inspection import prepare_programme
from study_abroad.application.preparation_recovery import rule_for, safe_error
from study_abroad.application.preparation_tasks import PreparationTasks, failure
from study_abroad.application.preparation_workflows import (
    MAX_RESEARCH_RETRIES,
    PendingQuestion,
    PreparationArtifact,
    PreparationWorkflow,
    PreparationWorkflowError,
    transition,
)
from study_abroad.application.research_ownership import background_owner
from study_abroad.application.tool_runtime import WorkspaceApplications, live_inspection_service
from study_abroad.infrastructure.persistence.models import (
    PreparationArtifactRow,
    ResearchJobActionRow,
    ResearchJobRow,
)
from study_abroad.infrastructure.persistence.preparation_workflows import (
    WorkspacePreparationRepository,
)
from study_abroad.infrastructure.private_files import private_directory, private_file
from study_abroad.infrastructure.providers.execution import provider_execution

ACTIVE = {"queued", "running"}
SHIPPED_FIXTURES = ("tests", "fixtures", "programmes")


def now():
    return datetime.now(UTC)


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


class ResearchConfiguration(ContractModel):
    provider: Literal["fixture", "codex-subscription", "codex-subscription-sol", "deepseek"]
    fixtures: str | None = None
    source_hosts: list[Annotated[str, Field(min_length=1, max_length=253)]] = Field(
        default_factory=list
    )
    search_provider: Literal["none", "deepseek"] = "none"
    # Non-secret policy identity includes model/reasoning, prompts, schema and limits.
    policy: Annotated[str, Field(min_length=1, max_length=700)]
    runtime_version: Literal[1] = 1

    @model_validator(mode="after")
    def source_policy(self):
        if self.provider == "fixture":
            if not self.fixtures or self.source_hosts or self.search_provider != "none":
                raise ValueError("Fixture jobs require only a fixture directory.")
        elif self.fixtures or not self.source_hosts:
            raise ValueError("Live jobs require explicit source hosts without fixtures.")
        if len(self.source_hosts) > 30 or any(
            any(c in host for c in "/:@?# ") for host in self.source_hosts
        ):
            raise ValueError("Supply bounded exact public source host names.")
        return self

    @classmethod
    def capture(
        cls,
        workspace,
        *,
        provider="fixture",
        fixtures=None,
        source_hosts=None,
        search_provider="none",
    ):
        # Construction does not dispatch and does not open provider credentials.
        provisional = cls(
            provider=provider,
            fixtures=str(Path(fixtures).resolve()) if fixtures else None,
            source_hosts=sorted(set(h.lower() for h in (source_hosts or []))),
            search_provider=search_provider,
            policy="pending",
        )
        tasks = compose_tasks(Path(workspace), provisional)
        if (
            tasks.staged()
            and len(
                tasks.inspection_service.cache_namespace
                + ":"
                + tasks.inspection_service.backend.policy_identity()
            )
            > 500
        ):
            raise ValueError(
                "Source policy exceeds the preserved-stage limit; use fewer source hosts."
            )
        return cls.model_validate(
            {**provisional.model_dump(), "policy": policy_identity(tasks, provisional)}
        )


class ResearchJob(ContractModel):
    job_id: UUID
    chat_id: UUID
    workflow_id: UUID
    workflow_revision: int
    request_revision: int
    request: InspectProgrammeRequest
    configuration: ResearchConfiguration
    session_policy: dict | None = None
    dispatch_prepared: bool = False
    opportunity_id: UUID | None = None
    session_route: str | None = None
    state: Literal[
        "queued",
        "running",
        "completed",
        "awaiting_clarification",
        "failed",
        "interrupted",
        "cancelled",
    ] = "queued"
    action_key: Annotated[str, Field(min_length=1, max_length=128)]
    attempts: Annotated[int, Field(ge=1, le=3)] = 1
    owner_token: UUID | None = None
    result_ref: UUID | None = None
    clarification: PendingQuestion | None = None
    error_code: str | None = None
    created_at: datetime = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)
    started_at: datetime | None = None
    finished_at: datetime | None = None


def compose_tasks(workspace, configuration):
    applications = WorkspaceApplications(workspace / "applications.sqlite3")
    source = None
    service = None
    if configuration.provider == "fixture":
        from study_abroad.infrastructure.sources.fixtures import FixtureProgrammeSource

        source = FixtureProgrammeSource(Path(configuration.fixtures))
    else:
        service = live_inspection_service(
            provider=configuration.provider,
            cache=workspace / "programme-evidence",
            source_hosts=configuration.source_hosts,
            search_provider=configuration.search_provider,
        )
    return PreparationTasks(
        repository=WorkspacePreparationRepository(applications),
        applications=applications,
        source_mode="fixture" if configuration.provider == "fixture" else "live",
        source_adapter=source,
        inspection_service=service,
    )


def policy_identity(tasks, configuration):
    if tasks.staged():
        client = tasks.inspection_service.backend.client
        return _live_policy_identity(tasks, getattr(client, "timeout_seconds", None))
    return _fixture_policy(Path(configuration.fixtures))


def _live_policy_identity(tasks, timeout_seconds):
    """Fingerprint every current policy field, with one explicit model deadline."""
    client = tasks.inspection_service.backend.client
    from study_abroad.infrastructure.providers import codex_subscription, deepseek

    return "live:" + fingerprint(
        [
            tasks.inspection_service.cache_namespace,
            tasks.inspection_service.backend.policy_identity(),
            [
                timeout_seconds,
                getattr(client, "login_timeout_seconds", None),
                getattr(client, "context_scope", None),
            ],
            [
                getattr(client, "model", codex_subscription.MODEL),
                codex_subscription.REASONING_EFFORT,
                codex_subscription.MAX_INPUT_BYTES,
                codex_subscription.MAX_OUTPUT_BYTES,
            ],
            [deepseek.MODEL, deepseek.MAX_TOKENS, deepseek.DAILY_LIMIT_MICROCNY],
        ]
    )


def _legacy_codex_policy_matches(tasks, policy):
    from study_abroad.infrastructure.providers.codex_subscription import CodexSubscriptionClient

    if not tasks.staged():
        return False
    client = tasks.inspection_service.backend.client
    # Only the intentional 120 -> None default change is compatible. Model,
    # source/search/privacy policy, login timeout and limits still match exactly.
    return (
        isinstance(client, CodexSubscriptionClient)
        and client.timeout_seconds is None
        and _live_policy_identity(tasks, 120) == policy
    )


def _fixture_policy(directory):
    # Retain the existing fingerprint format so saved jobs still verify.
    files = [
        [path.name, hashlib.sha256(path.read_bytes()).hexdigest()]
        for path in sorted(directory.glob("*.json"))
    ]
    return "fixture:" + hashlib.sha256(json.dumps(files).encode()).hexdigest()


class ResearchJobs:
    def __init__(
        self, workspace: Path, configuration=None, *, fixtures_dir=None, tasks_factory=compose_tasks
    ):
        self.workspace = Path(workspace).resolve()
        self.configuration = configuration
        self.fixtures_dir = Path(fixtures_dir).resolve() if fixtures_dir else None
        self.tasks_factory = tasks_factory
        self.shutdown_requested = False
        self.applications = WorkspaceApplications(self.workspace / "applications.sqlite3")
        self.repository = WorkspacePreparationRepository(self.applications)

    def _effective_configuration(self, job):
        configuration = job.configuration
        if configuration.provider != "fixture":
            return configuration
        original = Path(configuration.fixtures)
        # Older jobs stored only the original absolute path. Relocate the
        # shipped layout through an explicit operator setting, never a search.
        if self.fixtures_dir is not None and original.parts[-3:] == SHIPPED_FIXTURES:
            return configuration.model_copy(update={"fixtures": str(self.fixtures_dir)})
        return configuration

    def _check_task_policy(self, tasks, job):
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

    def _tasks_for(self, job):
        configuration = self._effective_configuration(job)
        if configuration.provider == "fixture":
            try:
                if _fixture_policy(Path(configuration.fixtures)) == configuration.policy:
                    return self.tasks_factory(self.workspace, configuration)
            except (OSError, SourceNotFound):
                pass
            code = "fixture_snapshot_unavailable"
            raise PreparationWorkflowError(code, safe_error(code).message)
        return self.tasks_factory(self.workspace, configuration)

    def _load(self, tx, job_id, chat_id=None):
        row = tx.session.get(ResearchJobRow, UUID(str(job_id)))
        if row is None or (chat_id is not None and row.chat_id != chat_id):
            raise PreparationWorkflowError(
                "job_not_found", "No research job with that ID was found."
            )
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

    @staticmethod
    def _put(tx, job):
        job.updated_at = now()
        ResearchJob.model_validate(job.model_dump())
        row = tx.session.get(ResearchJobRow, job.job_id)
        if row is None:
            row = ResearchJobRow(
                job_id=job.job_id, chat_id=job.chat_id, workflow_id=job.workflow_id
            )
            tx.session.add(row)
        row.state = job.state
        row.payload = job.model_dump(mode="json")
        tx.session.flush()

    def _action(self, tx, chat_id, action_id, payload, job=None):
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

    def _session(self, chat_id):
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

    def _permission(self, job):
        if job.session_route is None:
            if job.configuration.provider != "fixture":
                raise PreparationWorkflowError(
                    "cloud_consent_required", "Live jobs require an authorized origin chat."
                )
            return
        info = self._session(job.chat_id)
        if (
            info is None
            or info["route"] != job.session_route
            or info["policy"] != job.session_policy
        ):
            raise PreparationWorkflowError("session_mode_mismatch", "Origin chat policy changed.")
        if job.configuration.provider != "fixture" and not info["cloud_consent"]:
            raise PreparationWorkflowError(
                "cloud_consent_required", "Origin chat cloud permission is inactive."
            )
        if info["stop_requested"]:
            raise PreparationWorkflowError("stopped", "Origin chat explicitly requested a stop.")

    def _status(self, tx, job):
        workflow = tx.load(job.chat_id, job.workflow_id)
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
        data = job.model_dump(mode="json", exclude={"owner_token", "session_policy"})
        data.update(
            request=job.request.model_dump(mode="json"),
            manual_review_available=manual_available,
            current_stage=(
                unfinished[0]
                if unfinished
                else ordered[len(done)]
                if len(done) < len(ordered) and stages
                else "present_preview"
                if done
                else "prepare_programme"
                if job.state == "running"
                else None
            ),
            last_committed_stage=done[-1] if done else None,
            workflow_phase=workflow.phase,
            result_application_id=str(workflow.result_application_id)
            if workflow.result_application_id
            else None,
            current_workflow_revision=workflow.workflow_revision,
            allowed_actions=["show"]
            + (["cancel"] if job.state in ACTIVE else [])
            + (
                ["retry"]
                if job.state in {"failed", "interrupted", "cancelled"}
                and job.attempts <= MAX_RESEARCH_RETRIES
                and self._can_retry(tx, job)
                else []
            ),
            dispatched_work_may_finish=job.state == "cancelled" and job.started_at is not None,
        )
        if active_job and job.state not in ACTIVE:
            data["allowed_actions"] = ["show"]
        if job.error_code:
            data["failure"] = safe_error(job.error_code).model_dump(mode="json")
            if job.error_code == "source_intake_mismatch" and "retry" in data["allowed_actions"]:
                data["failure"].update(
                    message="The previous intake check failed. Its source evidence is retained.",
                    next_action="Revalidate the saved evidence for the requested intake.",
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

    def _can_retry(self, tx, job):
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

    def _can_save(self, tx, job, workflow):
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

    def perform(
        self,
        operation,
        *,
        chat_id=None,
        job_id=None,
        action_id=None,
        request=None,
        workflow_id=None,
        workflow_revision=None,
        expected_attempt=None,
        expected_binding_revision=None,
        expected_application_version=None,
        opportunity_id=None,
    ):
        """Validated reusable controls. No operation here dispatches external research."""
        try:
            if operation not in {"enqueue", "list", "show", "cancel", "retry"}:
                raise PreparationWorkflowError("invalid_operation", "Unknown research job control.")
            if (
                (
                    operation != "enqueue"
                    and any(
                        value is not None for value in (request, workflow_id, workflow_revision)
                    )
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
                    request = InspectProgrammeRequest.model_validate(request).model_dump(
                        mode="json"
                    )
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
                                self._status(tx, self._load(tx, r.job_id))["data"]
                                for r in rows[:50]
                            ],
                            "limit": 50,
                            "has_more": len(rows) > 50,
                        },
                    }
                if operation == "enqueue":
                    return self._enqueue(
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
                job = self._load(tx, job_id, chat)
                if operation == "show":
                    return self._status(tx, job)
                payload = [operation, str(job.job_id)]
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
        self,
        tx,
        chat,
        action_id,
        request,
        workflow_id,
        workflow_revision,
        *,
        expected_binding_revision=None,
        expected_application_version=None,
        opportunity_id=None,
    ):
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
        payload = [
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
            version = (
                tx.application(parsed.application_id).version if parsed.application_id else None
            )
            if expected_application_version is not None and version != expected_application_version:
                raise PreparationWorkflowError(
                    "application_conflict", "Saved application changed before enqueueing."
                )
            workflow = PreparationWorkflow(
                workflow_id=uuid4(),
                chat_id=chat,
                request=parsed,
                source_mode="fixture" if configuration.provider == "fixture" else "live",
                expected_application_version=version,
            )
            tx.put_workflow(workflow, expected_revision=None)
            _, revision = tx.binding(chat)
            tx.activate(chat, workflow.workflow_id, revision)
        job = ResearchJob(
            job_id=uuid4(),
            chat_id=chat,
            workflow_id=workflow.workflow_id,
            workflow_revision=workflow.workflow_revision,
            request_revision=workflow.request_revision,
            request=workflow.request,
            configuration=configuration,
            action_key=action_id,
            opportunity_id=opportunity_id,
        )
        info = self._session(chat)
        if info:
            job.session_route, job.session_policy = info["route"], info["policy"]
            expected_route = {
                "fixture": "fixture",
                "deepseek": "deepseek:deepseek-flash:high",
                "codex-subscription": "codex-subscription:gpt-6-luna:high",
                "codex-subscription-sol": "codex-subscription:gpt-6.1-sol:high",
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
                sorted(info["policy"].get("source_hosts", [])) != configuration.source_hosts
                or info["policy"].get("search_provider", "none") != configuration.search_provider
            ):
                raise PreparationWorkflowError(
                    "session_mode_mismatch", "Job source policy must match its origin chat."
                )
        self._permission(job)
        self._put(tx, job)
        self._action(tx, chat, action_id, payload, job)
        return self._status(tx, job)

    def _interrupt(self, tx, job, state, code):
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

    @staticmethod
    def _check_attempt(job, expected):
        if expected is not None and (type(expected) is not int or expected != job.attempts):
            raise PreparationWorkflowError(
                "job_attempt_conflict", "This job has a newer attempt; reload before acting."
            )

    def answer(
        self,
        chat_id,
        job_id,
        *,
        action_id,
        expected_attempt,
        workflow_revision,
        question_revision,
        answer,
        expected_binding_revision=None,
    ):
        """Validate clarification and commit queued continuation; never dispatch here."""
        try:
            chat = UUID(str(chat_id))
            payload = [
                "answer",
                str(job_id),
                expected_attempt,
                workflow_revision,
                question_revision,
                answer,
            ]
            with self.repository.transaction() as tx:
                replay = self._action(tx, chat, action_id, payload)
                if replay:
                    return self._status(tx, replay)
                job = self._load(tx, job_id, chat)
                self._check_attempt(job, expected_attempt)
                self._permission(job)
                workflow = tx.load(chat, job.workflow_id)
                active, binding = tx.binding(chat)
                if (
                    active is None
                    or active.workflow_id != job.workflow_id
                    or (
                        expected_binding_revision is not None
                        and binding != expected_binding_revision
                    )
                ):
                    raise PreparationWorkflowError(
                        "active_workflow_conflict", "Select this exact task before answering."
                    )
                if (
                    job.state != "awaiting_clarification"
                    or workflow.phase != "awaiting_clarification"
                    or workflow.workflow_revision != workflow_revision
                    or workflow.workflow_revision != job.workflow_revision
                    or workflow.request_revision != job.request_revision
                    or tx.active_job(job.workflow_id)
                ):
                    raise PreparationWorkflowError(
                        "question_conflict", "The retained question changed; reload it."
                    )
                tasks = self._tasks_for(job)
                self._check_task_policy(tasks, job)
                request = tasks._answer(
                    tx, workflow, {"question_revision": question_revision, "answer": answer}
                )
                prepared = tasks._prepare_control_dispatch(tx, workflow, request, "answer")
                tasks._check_dispatch_scope(tx, prepared)
                if prepared.request.application_id:
                    tasks.saves._editable(
                        tx, prepared.request.application_id, prepared.expected_application_version
                    )
                continuation = ResearchJob(
                    job_id=uuid4(),
                    chat_id=chat,
                    workflow_id=prepared.workflow_id,
                    workflow_revision=prepared.workflow_revision,
                    request_revision=prepared.request_revision,
                    request=prepared.request,
                    configuration=job.configuration,
                    session_route=job.session_route,
                    session_policy=job.session_policy,
                    action_key=action_id,
                    dispatch_prepared=True,
                    opportunity_id=job.opportunity_id,
                )
                self._permission(continuation)
                self._put(tx, continuation)
                self._action(tx, chat, action_id, payload, continuation)
                return self._status(tx, continuation)
        except PreparationWorkflowError as error:
            return failure(error.code, str(error))
        except ApplicationNotFound:
            return failure("application_not_found", "The saved application was not found.")
        except WorkflowConflict:
            return failure("application_conflict", "The saved application changed or is locked.")
        except (ValidationError, ValueError, TypeError, KeyError):
            return failure("invalid_arguments", "Clarification arguments failed validation.")
        except (ApplicationStorageError, OSError):
            return failure("job_storage_error", "Job storage could not be accessed.")

    def _retry_context(self, tx, job):
        if tx.active_job(job.workflow_id):
            raise PreparationWorkflowError("research_job_busy", "Another job owns this workflow.")
        if job.state not in {"failed", "interrupted", "cancelled"}:
            raise PreparationWorkflowError(
                "retry_not_allowed", "Only failed, interrupted or cancelled jobs can retry."
            )
        if job.attempts > MAX_RESEARCH_RETRIES:
            raise PreparationWorkflowError(
                "retry_limit", "Two additional research attempts have been used."
            )
        tasks = self._tasks_for(job)
        workflow = self._validate(tx, job, tasks)
        if workflow.phase != "started":
            progress = tasks.progress(tx, workflow, recovery_allowed=True)
            if progress["stale"] or progress["error_code"] == "refresh_required":
                raise PreparationWorkflowError(
                    "refresh_required", "Start an explicit fresh task; preserved sources are stale."
                )
            if (
                "retry" not in progress["allowed_actions"]
                and "continue" not in progress["allowed_actions"]
            ):
                raise PreparationWorkflowError(
                    "retry_not_allowed", "Correct the task's reported blocker before retrying."
                )
        return tasks, workflow

    def _retry(self, tx, job):
        _, workflow = self._retry_context(tx, job)
        for stage in tx.stages(workflow).values():
            if stage.status in {"running", "failed"}:
                stage.status, stage.error_code = "stopped", None
                tx.put_stage(stage)
        job.attempts += 1
        job.dispatch_prepared = False
        job.state, job.error_code, job.finished_at, job.owner_token = "queued", None, None, None
        self._put(tx, job)

    def _validate(self, tx, job, tasks):
        self._permission(job)
        self._check_task_policy(tasks, job)
        workflow = tx.load(job.chat_id, job.workflow_id)
        if (
            workflow.workflow_revision != job.workflow_revision
            or workflow.request_revision != job.request_revision
            or workflow.source_mode != tasks.source_mode
            or workflow.request != job.request
        ):
            raise PreparationWorkflowError(
                "workflow_conflict", "Captured workflow changed; no dispatch occurred."
            )
        if workflow.request.application_id:
            from study_abroad.application.errors import WorkflowConflict

            try:
                application, _ = tasks.saves._editable(
                    tx, workflow.request.application_id, workflow.expected_application_version
                )
            except WorkflowConflict:
                raise PreparationWorkflowError(
                    "application_conflict", "Saved application is changed, paused or locked."
                ) from None
            if application.version != workflow.expected_application_version:
                raise PreparationWorkflowError(
                    "application_conflict", "Saved application changed; start a new recheck."
                )
        return workflow

    @contextmanager
    def worker_lock(self):
        path = private_file(private_directory(self.workspace) / "research-worker.lock")
        with path.open("r+b") as handle:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise PreparationWorkflowError(
                    "worker_busy", "Another local worker owns this workspace."
                ) from None
            try:
                yield
            finally:
                fcntl.flock(handle, fcntl.LOCK_UN)

    def _finish(self, tx, job):
        workflow = tx.load(job.chat_id, job.workflow_id)
        if workflow.phase in {"preview_ready", "completed"}:
            artifact = tx.artifact(workflow)
            if (
                artifact.request_revision != job.request_revision
                or artifact.request != job.request
                or workflow.workflow_revision != job.workflow_revision + 1
                or artifact.workflow_revision != workflow.workflow_revision
            ):
                raise PreparationWorkflowError(
                    "workflow_conflict", "Result belongs to another generation."
                )
            job.state, job.result_ref, job.error_code = "completed", artifact.artifact_id, None
        elif workflow.phase == "awaiting_clarification":
            job.state, job.error_code = "awaiting_clarification", "clarification_required"
            job.clarification = workflow.pending_clarification
        else:
            job.state, job.error_code = "failed", workflow.last_error_code or "inspection_failed"
        job.workflow_revision = workflow.workflow_revision
        job.owner_token, job.finished_at = None, now()
        self._put(tx, job)

    @staticmethod
    def _quarantine(tx, row):
        # Preserve damaged content for local repair, but never repeatedly claim it.
        row.state = "failed"
        if isinstance(row.payload, dict):
            row.payload = {**row.payload, "state": "failed", "error_code": "job_corrupt"}
        tx.session.flush()

    def _recover(self):
        # Called ONLY under the process lock. Queued work is safe to claim;
        # running work belonged to a process that no longer owns this lock.
        with self.repository.transaction() as tx:
            rows = tx.session.scalars(
                select(ResearchJobRow).where(ResearchJobRow.state == "running")
            ).all()
            for row in rows:
                try:
                    job = self._load(tx, row.job_id)
                except PreparationWorkflowError:
                    self._quarantine(tx, row)
                    continue
                workflow = tx.load(job.chat_id, job.workflow_id)
                if workflow.phase in {
                    "preview_ready",
                    "completed",
                    "awaiting_clarification",
                    "failed",
                }:
                    try:
                        self._finish(tx, job)
                    except PreparationWorkflowError as error:
                        job.state, job.error_code = "failed", safe_error(error.code).code
                        job.owner_token, job.finished_at = None, now()
                        self._put(tx, job)
                else:
                    self._interrupt(tx, job, "interrupted", "interrupted")

    def run_once(self):
        """Claim at most one job; unknown work is never automatically redispatched."""
        with self.worker_lock():
            return self._run_once_locked()

    def _claim_next(self):
        """Recover and claim before any provider work; failed transactions roll back."""
        self._recover()
        with self.repository.transaction() as tx:
            row = tx.session.scalar(
                select(ResearchJobRow)
                .where(ResearchJobRow.state == "queued")
                .order_by(ResearchJobRow.payload["created_at"].as_string(), ResearchJobRow.job_id)
                .limit(1)
            )
            if row is None:
                return None
            try:
                job = self._load(tx, row.job_id)
            except PreparationWorkflowError:
                self._quarantine(tx, row)
                return failure(
                    "job_corrupt", "Invalid queued job was stopped; inspect its stored state."
                )
            job.state, job.owner_token, job.started_at = "running", uuid4(), now()
            self._put(tx, job)
        return job

    def _poll_storage_operation(self, operation, *, poll_retry_wait=None, on_poll_retry=None):
        """Bound contention recovery to operations that precede provider dispatch."""
        for attempt in range(3):
            try:
                return operation()
            except ApplicationStorageBusy:
                if poll_retry_wait is None or attempt == 2:
                    raise
                if on_poll_retry is not None:
                    on_poll_retry(attempt + 1)
                poll_retry_wait(1 + attempt)
                if self.shutdown_requested:
                    return None

    def _run_once_locked(self, *, on_running=None, poll_retry_wait=None, on_poll_retry=None):
        """Retry only pre-dispatch contention, never in-flight provider work."""
        job = self._poll_storage_operation(
            self._claim_next, poll_retry_wait=poll_retry_wait, on_poll_retry=on_poll_retry
        )
        if job is None:
            return {"ok": True, "data": {"idle": True}}
        if isinstance(job, dict):
            return job
        if on_running is not None:
            on_running()
        return self._execute(job)

    def _execute(self, job):
        token = job.owner_token
        try:
            tasks = self._tasks_for(job)
            with self.repository.transaction() as tx:
                current = self._load(tx, job.job_id)
                if current.state != "running" or current.owner_token != token:
                    return self._status(tx, current)
                workflow = self._validate(tx, current, tasks)
                if not current.dispatch_prepared:
                    workflow = tasks._update_for_dispatch(
                        tx,
                        workflow,
                        workflow.request,
                        workflow.expected_application_version,
                        retries=workflow.retry_count + int(workflow.phase != "started"),
                    )
                elif workflow.phase != "researching":
                    raise PreparationWorkflowError(
                        "workflow_conflict", "Prepared dispatch changed."
                    )
                current.dispatch_prepared = False
                current.workflow_revision = workflow.workflow_revision
                job = current
                self._put(tx, job)
                action_id = f"job:{job.job_id}:{job.attempts}"
                digest = fingerprint([action_id])
                tx.put_action(job.chat_id, action_id, digest, job.workflow_id, status="running")
                _, binding_revision = tx.binding(job.chat_id)

            def check(tx):
                if self.shutdown_requested:
                    raise PreparationWorkflowError(
                        "stopped", "Worker shutdown requested before the next boundary."
                    )
                current = self._load(tx, job.job_id)
                if current.state != "running" or current.owner_token != token:
                    raise PreparationWorkflowError(
                        "job_cancelled", "Job no longer owns this execution."
                    )
                self._validate(tx, current, tasks)

            def poll_permission():
                with self.repository.transaction(write=False) as tx:
                    check(tx)

            with background_owner(job.workflow_id, check), provider_execution(poll_permission):
                if tasks.staged():
                    from study_abroad.application.preparation_graph import PreparationGraph

                    result = PreparationGraph(tasks, workflow, binding_revision, None).run()
                else:
                    with self.repository.transaction(write=False) as tx:
                        check(tx)
                    result = prepare_programme(
                        workflow.request,
                        repository=self.applications,
                        source_adapter=tasks.source_adapter,
                        inspection_service=tasks.inspection_service,
                    )
                tasks._publish_result(
                    job.chat_id, workflow, result, binding_revision, action_id, digest
                )
            with self.repository.transaction() as tx:
                current = self._load(tx, job.job_id)
                if current.state == "running" and current.owner_token == token:
                    self._finish(tx, current)
                return self._status(tx, current)
        except (
            PreparationWorkflowError,
            ApplicationNotFound,
            ApplicationStorageError,
            ValidationError,
            OSError,
            ValueError,
        ) as error:
            code = safe_error(
                error.code if isinstance(error, PreparationWorkflowError) else "inspection_failed"
            ).code
            # Never expose arbitrary exception/provider text in persisted job data.
            with self.repository.transaction() as tx:
                current = self._load(tx, job.job_id)
                if current.state == "running" and current.owner_token == token:
                    self._interrupt(tx, current, "failed", code)
                return self._status(tx, current)

    def cancel_origin(self, chat_id, *, code="stopped"):
        """Persist revocation/stop independently of transient chat stop flags."""
        if not self.repository.exists:
            return
        with self.repository.transaction() as tx:
            rows = tx.session.scalars(
                select(ResearchJobRow).where(
                    ResearchJobRow.chat_id == UUID(str(chat_id)), ResearchJobRow.state.in_(ACTIVE)
                )
            ).all()
            for row in rows:
                self._interrupt(tx, self._load(tx, row.job_id), "cancelled", code)

    def save_preview(
        self,
        job_id,
        *,
        action_id,
        chat_id=None,
        expected_attempt=None,
        workflow_revision=None,
        result_ref=None,
        require_session=False,
    ):
        """Explicit save delegates to existing preparation controls and version policy."""
        try:
            with self.repository.transaction(write=False) as tx:
                job = self._load(tx, job_id, UUID(str(chat_id)) if chat_id is not None else None)
                self._check_attempt(job, expected_attempt)
                if require_session:
                    self._permission(job)
                if workflow_revision is not None and job.workflow_revision != workflow_revision:
                    raise PreparationWorkflowError(
                        "workflow_conflict", "Preview generation changed."
                    )
                if result_ref is not None and str(job.result_ref) != str(result_ref):
                    raise PreparationWorkflowError(
                        "artifact_unavailable", "Preview identity changed."
                    )
                if job.state != "completed":
                    raise PreparationWorkflowError(
                        "preview_required", "Only a completed preview can be saved."
                    )
                workflow = tx.load(job.chat_id, job.workflow_id)
                if workflow.artifact_ref != job.result_ref:
                    raise PreparationWorkflowError(
                        "workflow_conflict", "Task now refers to a different preview."
                    )
                if not isinstance(action_id, str) or not 1 <= len(action_id) <= 128:
                    raise PreparationWorkflowError(
                        "invalid_action", "Supply a stable save action ID."
                    )
                revision = job.workflow_revision
                already_saved = workflow.phase == "completed"
                if not already_saved and not self._can_save(tx, job, workflow):
                    raise PreparationWorkflowError(
                        "save_not_allowed", "Inspect the current task blocker before saving."
                    )
            tasks = self._tasks_for(job)
            if require_session:
                tasks.save_permission_check = lambda: self._permission(job)
            if already_saved:
                return tasks.perform(job.chat_id, "show", {"selector": str(job.workflow_id)})
            activated = tasks.perform(
                job.chat_id,
                "activate",
                {"selector": str(job.workflow_id)},
                action_id="job-activate:" + fingerprint([str(job.job_id), action_id]),
            )
            if not activated["ok"]:
                return activated
            return tasks.perform(
                job.chat_id,
                "save",
                {"workflow_id": str(job.workflow_id), "workflow_revision": revision},
                action_id="job-save:" + fingerprint([str(job.job_id), action_id]),
                job_save=True,
            )
        except PreparationWorkflowError as error:
            return failure(error.code, str(error))
        except (ValidationError, ValueError, TypeError):
            return failure("invalid_arguments", "Job save arguments failed validation.")
        except (ApplicationStorageError, OSError):
            return failure("job_storage_error", "Job storage could not be accessed.")
